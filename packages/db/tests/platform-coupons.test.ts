import {
  checkSupplyIdentity,
  DEFAULT_DELIVERY_DURATIONS_MS,
  DEFAULT_PRICING_CONFIG,
  DomainError,
  PROMO_RULES,
  parseSupplyTerms,
  price,
} from "@delulu/core";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelAdminAction, executeDueAdminActions } from "../src/admin-actions";
import { createCheckoutSession, createPaymentAttempt, pay } from "../src/checkout";
import { adminPromotions, proposeCampaign, proposeCampaignStatus } from "../src/promotions";
import { SINK_ACCOUNT_ID } from "../src/provision";
import {
  CLEAN,
  CRORE,
  checkout,
  count,
  journalPostings,
  key,
  LAKH,
  merchantCoupon,
  type ProductFixture,
  payFor,
  product,
  RUPEE,
  reconcile,
  type Seller,
  seller,
  standard,
  user,
  wallet,
} from "./checkout-fixtures";
import {
  commitError,
  createTestDatabase,
  plant,
  RAW_WRITER,
  stateOf,
  type TestDatabase,
  type TestUser,
  uuidv7,
} from "./helpers";
import { buyMembershipFor } from "./membership-fixtures";

/**
 * Platform-funded coupons and campaigns (migration 0111; PRD R6.1, R6.4, R6.6; US-42; docs/decisions.md #19): the
 * discount is posted from MINT inside the purchase journal, the seller still gets the full price, the campaign budget
 * is decremented atomically, one code per checkout, one redemption per player, and only the Super Admin's delayed
 * queue creates, pauses or ends a campaign.
 */
const MINT_ACCOUNT_ID = "00000000-0000-7000-8000-000000000001";
const REASON = "A promotion agreed after reviewing the numbers";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const STANDARD = DEFAULT_PRICING_CONFIG.deliveryFeePaise.STANDARD;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? `unexpected: ${(e as Error).message}`}`;
  }
  return "ok";
}

interface Campaign {
  id: string;
  couponId: string;
  code: string;
}

describe("platform coupons (migration 0111)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let shop: Seller;
  let seed: ProductFixture; // ₹5,000 seed lamp
  let crorePiece: ProductFixture; // ₹2 crore, stocked, sold by `shop`
  const raw = (u: TestUser) => ({ role: RAW_WRITER, userId: u.userId });

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 40 });
    pool = db.pool;
    admin = await user(pool);
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
    shop = await seller(pool);
    seed = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 5_000n * RUPEE });
    crorePiece = await product(pool, {
      seller: shop,
      mode: "STANDARD_STOCKED",
      pricePaise: 2n * CRORE,
      units: 40,
    });
  }, 120_000);
  afterEach(async () => {
    expect(await reconcile(pool)).toEqual(CLEAN);
    expect((await identity()).ok).toBe(true);
  });
  afterAll(async () => {
    await db.drop();
  });

  // ------------------------------------------------------------------ fixtures
  /** A campaign and its one coupon, written as the owner (the queue path has its own tests below). */
  async function campaign(
    o: {
      budget?: bigint;
      kind?: "PERCENT" | "FLAT";
      value?: bigint;
      minSpend?: bigint;
      maxRedemptions?: number;
      startsAt?: string;
      endsAt?: string;
      status?: "ACTIVE" | "PAUSED" | "ENDED";
      code?: string;
    } = {},
  ): Promise<Campaign> {
    const id = uuidv7();
    const couponId = uuidv7();
    const code =
      o.code ??
      `PLAT${couponId
        .replaceAll("-", "")
        .slice(-8)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "X")}`;
    const status = o.status ?? "ACTIVE";
    await pool.query(
      `INSERT INTO core.promo_campaign (id, name, budget_paise, spent_paise, status, starts_at, ends_at)
       VALUES ($1, $2, $3, 0, $4, $5, $6)`,
      [
        id,
        `Test campaign ${id.slice(-6)}`,
        (o.budget ?? 100n * CRORE).toString(),
        status,
        o.startsAt ?? new Date(Date.now() - DAY_MS).toISOString(),
        o.endsAt ?? new Date(Date.now() + 30 * DAY_MS).toISOString(),
      ],
    );
    await pool.query(
      `INSERT INTO core.coupon (id, scope, campaign_id, code_normalised, code_generated, kind, value, min_spend_paise,
                                starts_at, ends_at, max_redemptions, is_public, status)
       VALUES ($1, 'PLATFORM', $2, $3, false, $4, $5, $6, $7, $8, $9, true, $10)`,
      [
        couponId,
        id,
        code,
        o.kind ?? "FLAT",
        (o.value ?? 10n * LAKH).toString(),
        (o.minSpend ?? 0n).toString(),
        o.startsAt ?? new Date(Date.now() - DAY_MS).toISOString(),
        o.endsAt ?? new Date(Date.now() + 30 * DAY_MS).toISOString(),
        o.maxRedemptions ?? null,
        status,
      ],
    );
    return { id, couponId, code };
  }
  const spentOf = async (c: Campaign): Promise<bigint> =>
    BigInt(
      (
        await pool.query<{ s: string }>(
          "SELECT spent_paise::text AS s FROM core.promo_campaign WHERE id = $1",
          [c.id],
        )
      ).rows[0]?.s ?? "-1",
    );
  const identity = async () => {
    const { rows } = await pool.query<{ r: Record<string, unknown> }>(
      "SELECT core.reconciliation_identity() AS r",
    );
    const r = rows[0]?.r ?? {};
    return {
      ...checkSupplyIdentity(parseSupplyTerms(r)),
      raw: r,
      ok: r.ok === true && checkSupplyIdentity(parseSupplyTerms(r)).ok,
    };
  };
  const seedQuote = (
    u: TestUser,
    couponCode?: string,
    products: ProductFixture[] = [seed],
    speeds: Record<string, "STANDARD" | "EXPRESS" | "ZAP"> = standard("SEED"),
  ) =>
    createCheckoutSession(pool, {
      authSessionId: u.authSessionId,
      lines: products.map((p) => ({ productId: p.id })),
      speedBySeller: speeds,
      ...(couponCode ? { couponCode } : {}),
      idempotencyKey: key(),
    });

  // ------------------------------------------------------------------ the money (R6.6)
  it("US-42: a ₹10 lakh platform coupon posts MINT -₹10 lakh inside the purchase journal and the seller still receives proceeds on the full price (R6.6, Plus member)", async () => {
    const c = await campaign({ value: 10n * LAKH });
    const member = await user(pool);
    await buyMembershipFor(pool, member);
    const before = await wallet(pool, member.ledgerAccountId);
    const sellerBefore = await wallet(pool, shop.owner.ledgerAccountId);
    const co = await checkout(pool, member, [crorePiece], standard(shop), c.code);
    // ₹2 crore item, ₹10 lakh platform coupon, free delivery (Plus): buyer -₹1,90,00,000
    expect(co.totalPaise).toBe(2n * CRORE - 10n * LAKH);
    const receipt = await payFor(pool, member, co);
    expect(receipt.totalPaise).toBe(190n * LAKH);
    expect(receipt.couponScope).toBe("PLATFORM");
    const postings = await journalPostings(pool, receipt.orderGroupId);
    expect(postings.get(member.ledgerAccountId)).toBe(-190n * LAKH);
    expect(postings.get(MINT_ACCOUNT_ID)).toBe(-10n * LAKH);
    expect(postings.get(shop.owner.ledgerAccountId)).toBe(190n * LAKH); // ₹2 crore less the 5% fee: unchanged by the coupon
    expect(postings.get(SINK_ACCOUNT_ID)).toBe(10n * LAKH); // the fee only: delivery is free for a member
    expect([...postings.values()].reduce((a, b) => a + b, 0n)).toBe(0n);
    expect(await wallet(pool, member.ledgerAccountId)).toBe(before - 190n * LAKH);
    expect(await wallet(pool, shop.owner.ledgerAccountId)).toBe(sellerBefore + 190n * LAKH);
    expect(await spentOf(c)).toBe(10n * LAKH);
    const { rows } = await pool.query(
      "SELECT discount_paise::text AS d FROM core.coupon_redemption WHERE coupon_id = $1",
      [c.couponId],
    );
    expect(rows).toEqual([{ d: (10n * LAKH).toString() }]);
    // the sale is the full price: gross, fee and net are the seller's own
    const { rows: so } = await pool.query(
      `SELECT list_paise::text AS l, seller_discount_paise::text AS sd, platform_discount_paise::text AS pd, fee_paise::text AS f,
              net_paise::text AS n, delivery_fee_buyer_paise::text AS db
         FROM core.seller_order WHERE order_group_id = $1`,
      [receipt.orderGroupId],
    );
    expect(so[0]).toEqual({
      l: (2n * CRORE).toString(),
      sd: "0",
      pd: (10n * LAKH).toString(),
      f: (10n * LAKH).toString(),
      n: (190n * LAKH).toString(),
      db: "0",
    });
  });

  it("R6.6: the fee is on the price after SELLER discounts and unaffected by a platform coupon; a non-member still pays delivery to SINK", async () => {
    const c = await campaign({ kind: "PERCENT", value: 10n });
    const u = await user(pool);
    const co = await checkout(pool, u, [crorePiece], standard(shop), c.code);
    const receipt = await payFor(pool, u, co);
    const postings = await journalPostings(pool, receipt.orderGroupId);
    expect(postings.get(u.ledgerAccountId)).toBe(-(2n * CRORE - 20n * LAKH + STANDARD));
    expect(postings.get(MINT_ACCOUNT_ID)).toBe(-20n * LAKH);
    expect(postings.get(shop.owner.ledgerAccountId)).toBe(2n * CRORE - 10n * LAKH);
    expect(postings.get(SINK_ACCOUNT_ID)).toBe(10n * LAKH + STANDARD);
  });

  it("a platform coupon discounts every line of a cart, seed lines included; each seller's credit is unchanged", async () => {
    const c = await campaign({ kind: "PERCENT", value: 10n });
    const u = await user(pool);
    const speeds = { ...standard(shop), ...standard("SEED") };
    const sellerBefore = await wallet(pool, shop.owner.ledgerAccountId);
    const co = await checkout(pool, u, [crorePiece, seed], speeds, c.code);
    const receipt = await payFor(pool, u, co);
    const postings = await journalPostings(pool, receipt.orderGroupId);
    const discount = (2n * CRORE) / 10n + (5_000n * RUPEE) / 10n;
    expect(postings.get(MINT_ACCOUNT_ID)).toBe(-discount);
    expect(await wallet(pool, shop.owner.ledgerAccountId)).toBe(sellerBefore + (2n * CRORE * 95n) / 100n);
    expect(await spentOf(c)).toBe(discount);
  });

  it("US-42: the platform coupon adds nothing to brand-qualifying revenue (the buyer-paid item amount counts)", async () => {
    const owner = await seller(pool);
    const piece = await product(pool, {
      seller: owner,
      mode: "STANDARD_STOCKED",
      pricePaise: 2n * CRORE,
      units: 2,
    });
    const grossOf = async (): Promise<bigint> => {
      const { rows } = await pool.query<{ g: string }>(
        `SELECT COALESCE(SUM(so.list_paise - so.seller_discount_paise - so.platform_discount_paise), 0)::text AS g
           FROM core.seller_order so WHERE so.company_id = $1`,
        [owner.companyId],
      );
      return BigInt(rows[0]?.g ?? "0");
    };
    const c = await campaign({ value: 10n * LAKH });
    const buyer = await user(pool);
    await payFor(pool, buyer, await checkout(pool, buyer, [piece], standard(owner), c.code));
    // what brand progress counts (migration 0060): list - seller discount - platform discount = what the buyer paid for the item
    expect(await grossOf()).toBe(2n * CRORE - 10n * LAKH);
    const plain = await user(pool);
    const second = await product(pool, {
      seller: owner,
      mode: "STANDARD_STOCKED",
      pricePaise: 2n * CRORE,
      units: 1,
    });
    await payFor(pool, plain, await checkout(pool, plain, [second], standard(owner)));
    expect(await grossOf()).toBe(4n * CRORE - 10n * LAKH);
  });

  // ------------------------------------------------------------------ preview equals checkout
  it("property: the pricing function's total equals the checkout session and the debit, for random carts, member status and platform coupons", async () => {
    const members = [await user(pool), await user(pool)];
    await buyMembershipFor(pool, members[1] as TestUser);
    const pool1 = await product(pool, {
      seller: shop,
      mode: "STANDARD_STOCKED",
      pricePaise: 12_345n * RUPEE,
      units: 60,
    });
    const seeds = [
      await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 700n * RUPEE, zap: true, express: true }),
      await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 1_234_567n * RUPEE }),
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.subarray([pool1, ...seeds], { minLength: 1 }),
        fc.constantFrom<"none" | "percent" | "flat">("none", "percent", "flat"),
        fc.integer({ min: 1, max: 60 }),
        fc.constantFrom<"STANDARD" | "EXPRESS">("STANDARD", "EXPRESS"),
        async (isMember, items, mode, amount, speed) => {
          const buyer = await user(pool);
          if (isMember) await buyMembershipFor(pool, buyer);
          const c =
            mode === "none"
              ? null
              : await campaign({
                  kind: mode === "percent" ? "PERCENT" : "FLAT",
                  value: mode === "percent" ? BigInt(Math.min(amount, 90)) : BigInt(amount) * 100n * RUPEE,
                });
          const speeds: Record<string, "STANDARD" | "EXPRESS"> = {};
          for (const p of items)
            speeds[p === pool1 ? shop.companyId : "SEED"] =
              p === pool1 || p === seeds[0] ? speed : "STANDARD";
          // Express needs every product of the seller order to offer it: keep seed orders Standard unless all offer Express
          const seedItems = items.filter((p) => p !== pool1);
          if (speeds.SEED === "EXPRESS" && seedItems.some((p) => p !== seeds[0])) speeds.SEED = "STANDARD";
          if (speeds[shop.companyId] === "EXPRESS") speeds[shop.companyId] = "STANDARD";
          const before = await wallet(pool, buyer.ledgerAccountId);
          const session = await seedQuote(buyer, c?.code, items, speeds);
          const expected = price({
            lines: items.map((p) => ({
              productId: p.id,
              sellerId: p === pool1 ? shop.companyId : "SEED",
              listPaise: p.pricePaise,
              freeStdDelivery: false,
            })),
            ...(c
              ? {
                  coupon: {
                    scope: "PLATFORM" as const,
                    discount:
                      mode === "percent"
                        ? { kind: "PERCENT" as const, percent: Math.min(amount, 90) }
                        : { kind: "FLAT" as const, amountPaise: BigInt(amount) * 100n * RUPEE },
                  },
                }
              : {}),
            speedBySeller: new Map(Object.entries(speeds)),
            isMember,
            cfg: DEFAULT_PRICING_CONFIG,
          });
          expect(session.totalPaise).toBe(expected.buyerTotal);
          const attempt = await createPaymentAttempt(pool, {
            authSessionId: buyer.authSessionId,
            sessionId: session.sessionId,
            method: "BALANCE",
          });
          const receipt = await pay(pool, {
            authSessionId: buyer.authSessionId,
            sessionId: session.sessionId,
            attemptId: attempt.attemptId,
            idempotencyKey: key(),
          });
          expect(receipt.totalPaise).toBe(expected.buyerTotal);
          expect(before - (await wallet(pool, buyer.ledgerAccountId))).toBe(expected.buyerTotal);
          // every journal sums to zero, with the MINT posting exactly what the pricing function says
          const postings = await journalPostings(pool, receipt.orderGroupId);
          expect([...postings.values()].reduce((a, b) => a + b, 0n)).toBe(0n);
          expect(postings.get(MINT_ACCOUNT_ID) ?? 0n).toBe(-expected.mint);
        },
      ),
      { numRuns: 12 },
    );
  });

  // ------------------------------------------------------------------ one code; once per player; rules
  it("R6.1: one code per checkout: a quote carries one coupon, and a platform code wins a spelling clash with a merchant code", async () => {
    const own = await seller(pool);
    const piece = await product(pool, {
      seller: own,
      mode: "STANDARD_STOCKED",
      pricePaise: 100_000n * RUPEE,
      units: 3,
    });
    const m = await merchantCoupon(pool, own, { percent: 50, publicCode: "CLASH50" });
    const c = await campaign({ kind: "PERCENT", value: 10n, code: "CLASH50" });
    expect(m.code).toBe("CLASH50");
    const u = await user(pool);
    const q = await seedQuote(u, "CLASH50", [piece], standard(own));
    const sellerQuote = q.sellers[0];
    expect(sellerQuote?.platformDiscountPaise).toBe(10_000n * RUPEE); // the platform coupon's 10%
    expect(sellerQuote?.sellerDiscountPaise).toBe(0n); // never both
    expect(c.id).toBeTruthy();
  });

  it("one redemption per player: the same player cannot redeem the coupon twice; another player can", async () => {
    const c = await campaign({ value: 1_000n * RUPEE });
    const u = await user(pool);
    await payFor(pool, u, await checkout(pool, u, [seed], standard("SEED"), c.code));
    const another = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 6_000n * RUPEE });
    expect(await codeOf(seedQuote(u, c.code, [another]))).toBe("COUPON_NOT_APPLICABLE");
    const v = await user(pool);
    await payFor(pool, v, await checkout(pool, v, [seed], standard("SEED"), c.code));
    expect(await spentOf(c)).toBe(2_000n * RUPEE);
  });

  it("a minimum spend holds: a cart below it is COUPON_NOT_APPLICABLE; at it, the coupon applies", async () => {
    const c = await campaign({ value: 1_000n * RUPEE, minSpend: 5_000n * RUPEE });
    const u = await user(pool);
    const small = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 4_999n * RUPEE });
    expect(await codeOf(seedQuote(u, c.code, [small]))).toBe("COUPON_NOT_APPLICABLE");
    expect((await seedQuote(u, c.code, [seed])).totalPaise).toBe(5_000n * RUPEE - 1_000n * RUPEE + STANDARD);
  });

  it("a discount never takes a line below ₹100, and the redemption records what was given", async () => {
    const c = await campaign({ kind: "FLAT", value: 50_000n * RUPEE });
    const u = await user(pool);
    const cheap = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 300n * RUPEE });
    const q = await seedQuote(u, c.code, [cheap]);
    expect(q.totalPaise).toBe(100n * RUPEE + STANDARD);
    await payFor(
      pool,
      u,
      await checkout(pool, u, [cheap], standard("SEED"), c.code).catch(async () => {
        // a second quote for the same player is refused after the first redeems; use the first session instead
        const attempt = await createPaymentAttempt(pool, {
          authSessionId: u.authSessionId,
          sessionId: q.sessionId,
          method: "BALANCE",
        });
        return {
          sessionId: q.sessionId,
          attemptId: attempt.attemptId,
          totalPaise: q.totalPaise,
          sellers: q.sellers,
        };
      }),
    );
    expect(await spentOf(c)).toBe(200n * RUPEE);
  });

  it("an invalid, expired, paused, ended or exhausted code is one uniform COUPON_INVALID", async () => {
    const u = await user(pool);
    const expired = await campaign({
      startsAt: new Date(Date.now() - 3 * DAY_MS).toISOString(),
      endsAt: new Date(Date.now() - DAY_MS).toISOString(),
    });
    const notYet = await campaign({
      startsAt: new Date(Date.now() + DAY_MS).toISOString(),
      endsAt: new Date(Date.now() + 3 * DAY_MS).toISOString(),
    });
    const paused = await campaign({ status: "PAUSED" });
    const ended = await campaign({ status: "ENDED" });
    const exhausted = await campaign({ budget: 10_000n, value: 10_000n });
    await plant(pool, (c) =>
      c.query("UPDATE core.promo_campaign SET spent_paise = 10000 WHERE id = $1", [exhausted.id]),
    );
    const messages = new Set<string>();
    for (const code of ["NOSUCHCODE", expired.code, notYet.code, paused.code, ended.code, exhausted.code]) {
      try {
        await seedQuote(u, code);
        throw new Error("accepted");
      } catch (e) {
        expect((e as DomainError).code, code).toBe("COUPON_INVALID");
        messages.add((e as DomainError).message);
      }
    }
    expect(messages.size).toBe(1);
    await plant(pool, (c) =>
      c.query("UPDATE core.promo_campaign SET spent_paise = 0 WHERE id = $1", [exhausted.id]),
    );
  });

  it("failed code lookups are limited per account: after 10 an hour even a valid code is refused", async () => {
    const c = await campaign({ value: 1_000n * RUPEE });
    const u = await user(pool);
    for (let i = 0; i < 10; i++) expect(await codeOf(seedQuote(u, `WRONG${i}CODE`))).toBe("COUPON_INVALID");
    expect(await codeOf(seedQuote(u, c.code))).toBe("COUPON_INVALID");
    const v = await user(pool);
    expect(await codeOf(seedQuote(v, c.code))).toBe("ok");
  });

  it("a coupon with a redemption cap stops at the cap", async () => {
    const c = await campaign({ value: 1_000n * RUPEE, maxRedemptions: 2 });
    for (let i = 0; i < 2; i++) {
      const u = await user(pool);
      await payFor(pool, u, await checkout(pool, u, [seed], standard("SEED"), c.code));
    }
    expect(await codeOf(seedQuote(await user(pool), c.code))).toBe("COUPON_INVALID");
  });

  // ------------------------------------------------------------------ budget
  it("US-42: the campaign budget cannot be exceeded: the quote is refused when it cannot fund the discount", async () => {
    const c = await campaign({ budget: 15n * LAKH, value: 10n * LAKH });
    const u = await user(pool);
    await payFor(pool, u, await checkout(pool, u, [crorePiece], standard(shop), c.code));
    expect(await spentOf(c)).toBe(10n * LAKH);
    expect(await codeOf(seedQuote(await user(pool), c.code, [crorePiece], standard(shop)))).toBe(
      "COUPON_INVALID",
    );
    // a smaller discount still fits in the ₹5 lakh left
    const small = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 1_000n * RUPEE });
    // (the flat coupon would give ₹10 lakh but the line is capped at its room, ₹900)
    const v = await user(pool);
    const q = await seedQuote(v, c.code, [small]);
    expect(q.sellers[0]?.platformDiscountPaise).toBe(900n * RUPEE);
  });

  it("US-42: a quote made while the budget lasted is refused at pay when it has been spent since: nothing is debited", async () => {
    const c = await campaign({ budget: 10n * LAKH, value: 10n * LAKH });
    const slow = await user(pool);
    const fast = await user(pool);
    const slowQuote = await seedQuote(slow, c.code, [crorePiece], standard(shop));
    const slowAttempt = await createPaymentAttempt(pool, {
      authSessionId: slow.authSessionId,
      sessionId: slowQuote.sessionId,
      method: "BALANCE",
    });
    await payFor(pool, fast, await checkout(pool, fast, [crorePiece], standard(shop), c.code));
    const before = await wallet(pool, slow.ledgerAccountId);
    expect(
      await codeOf(
        pay(pool, {
          authSessionId: slow.authSessionId,
          sessionId: slowQuote.sessionId,
          attemptId: slowAttempt.attemptId,
          idempotencyKey: key(),
        }),
      ),
    ).toBe("COUPON_INVALID");
    expect(await wallet(pool, slow.ledgerAccountId)).toBe(before);
    expect(await spentOf(c)).toBe(10n * LAKH);
  });

  it("US-42: many parallel redemptions never exceed the budget: exactly as many succeed as the budget funds", async () => {
    const c = await campaign({ budget: 50n * LAKH, value: 10n * LAKH });
    const buyers = await Promise.all(Array.from({ length: 14 }, () => user(pool)));
    // every quote is made while the budget still has room: the race is at pay
    const prepared = await Promise.all(
      buyers.map(async (b) => {
        const q = await seedQuote(b, c.code, [crorePiece], standard(shop));
        const a = await createPaymentAttempt(pool, {
          authSessionId: b.authSessionId,
          sessionId: q.sessionId,
          method: "BALANCE",
        });
        return { b, q, a, before: await wallet(pool, b.ledgerAccountId) };
      }),
    );
    const results = await Promise.all(
      prepared.map(({ b, q, a }) =>
        codeOf(
          pay(pool, {
            authSessionId: b.authSessionId,
            sessionId: q.sessionId,
            attemptId: a.attemptId,
            idempotencyKey: key(),
          }),
        ),
      ),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(5);
    expect(results.filter((r) => r !== "ok").every((r) => r === "COUPON_INVALID" || r === "BUSY")).toBe(true);
    // a BUSY is retryable with the same key; nobody is double-charged and the budget holds
    expect(await spentOf(c)).toBeLessThanOrEqual(50n * LAKH);
    for (const [i, p] of prepared.entries()) {
      const spent = p.before - (await wallet(pool, p.b.ledgerAccountId));
      expect(spent === 0n || spent === 2n * CRORE - 10n * LAKH + STANDARD, `buyer ${i}`).toBe(true);
    }
    expect(
      await count(pool, "SELECT count(*) AS n FROM core.coupon_redemption WHERE coupon_id = $1", [
        c.couponId,
      ]),
    ).toBe(results.filter((r) => r === "ok").length);
  });

  it("property: for random budgets and discounts, parallel redemptions never exceed the budget and spent equals the redemptions", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 2, max: 9 }),
        async (fits, buyersN) => {
          const unit = 1_000n * RUPEE;
          const c = await campaign({ budget: BigInt(fits) * unit, value: unit });
          const buyers = await Promise.all(Array.from({ length: buyersN }, () => user(pool)));
          const prepared = await Promise.all(
            buyers.map(async (b) => {
              const q = await seedQuote(b, c.code);
              const a = await createPaymentAttempt(pool, {
                authSessionId: b.authSessionId,
                sessionId: q.sessionId,
                method: "BALANCE",
              });
              return { b, q, a };
            }),
          );
          const results = await Promise.all(
            prepared.map(({ b, q, a }) =>
              codeOf(
                pay(pool, {
                  authSessionId: b.authSessionId,
                  sessionId: q.sessionId,
                  attemptId: a.attemptId,
                  idempotencyKey: key(),
                }),
              ),
            ),
          );
          const ok = results.filter((r) => r === "ok").length;
          expect(ok).toBeLessThanOrEqual(fits);
          expect(await spentOf(c)).toBe(BigInt(ok) * unit);
          expect(
            await count(pool, "SELECT count(*) AS n FROM core.coupon_redemption WHERE coupon_id = $1", [
              c.couponId,
            ]),
          ).toBe(ok);
          // the budget is used up exactly when enough buyers tried
          if (buyersN >= fits) expect(ok).toBe(fits);
        },
      ),
      { numRuns: 6 },
    );
  });

  // ------------------------------------------------------------------ pausing and ending
  it("a paused or ended campaign refuses new redemptions at pay, even for a quote made before; nothing is debited", async () => {
    const c = await campaign({ value: 1_000n * RUPEE });
    const u = await user(pool);
    const q = await seedQuote(u, c.code);
    const a = await createPaymentAttempt(pool, {
      authSessionId: u.authSessionId,
      sessionId: q.sessionId,
      method: "BALANCE",
    });
    await pool.query("UPDATE core.promo_campaign SET status = 'PAUSED' WHERE id = $1", [c.id]);
    await pool.query("UPDATE core.coupon SET status = 'PAUSED' WHERE campaign_id = $1", [c.id]);
    const before = await wallet(pool, u.ledgerAccountId);
    expect(
      await codeOf(
        pay(pool, {
          authSessionId: u.authSessionId,
          sessionId: q.sessionId,
          attemptId: a.attemptId,
          idempotencyKey: key(),
        }),
      ),
    ).toBe("COUPON_INVALID");
    expect(await wallet(pool, u.ledgerAccountId)).toBe(before);
  });

  // ------------------------------------------------------------------ structure: forged journals
  describe("the journal structure check: MINT in a purchase is only a backed platform discount", () => {
    /**
     * A hand-written purchase of one seed product with a platform discount, written by a writer the grants did not stop
     * (the money-attacks technique). With no options it is a correct purchase (the control); each option tampers with
     * one part.
     */
    interface Forge {
      mint?: bigint; // the MINT debit (default: the discount)
      redemption?: boolean | "merchant";
      percent?: bigint; // what the coupon is (PERCENT value); the line's discount follows `discount`
      discount?: bigint;
      campaignStatus?: string;
      noSpent?: boolean;
    }
    async function forge(c: pg.PoolClient, who: TestUser, camp: Campaign, o: Forge = {}): Promise<void> {
      const list = 5_000n * RUPEE;
      const discount = o.discount ?? 500n * RUPEE; // a 10% coupon gives ₹500
      const mint = o.mint ?? discount;
      const db = STANDARD;
      const total = list - discount + db;
      const [session, attempt, journalId, group, so, line] = [
        uuidv7(),
        uuidv7(),
        uuidv7(),
        uuidv7(),
        uuidv7(),
        uuidv7(),
      ];
      await c.query(
        `INSERT INTO core.checkout_session (id, user_id, type, quote, total_paise, config_version, expires_at)
         VALUES ($1, $2, 'PRODUCT_PURCHASE', $3, $4, 1, now() + interval '5 minutes')`,
        [session, who.userId, JSON.stringify({ coupon: { id: camp.couponId } }), total.toString()],
      );
      await c.query(
        "INSERT INTO core.payment_attempt (id, session_id, user_id, method, reference) VALUES ($1, $2, $3, 'BALANCE', $4)",
        [attempt, session, who.userId, `F-${attempt}`],
      );
      await c.query(
        "INSERT INTO ledger.journal (id, event_type, config_version, order_group_id) VALUES ($1, 'PURCHASE', 1, $2)",
        [journalId, group],
      );
      await c.query(
        `INSERT INTO ledger.posting (journal_id, account_id, amount, seller_order_id, memo) VALUES
           ($1, $2, $3, NULL, 'Purchase'), ($1, $4, $5, NULL, 'Platform coupon'), ($1, $6, $7, NULL, 'Fees')`,
        [
          journalId,
          who.ledgerAccountId,
          (-total).toString(),
          MINT_ACCOUNT_ID,
          (-mint).toString(),
          SINK_ACCOUNT_ID,
          (total + mint).toString(),
        ],
      );
      await c.query("SELECT ledger.sync_wallets($1)", [[who.ledgerAccountId]]);
      await c.query(
        `INSERT INTO core.order_group (id, buyer_user_id, session_id, payment_attempt_id, journal_id, buyer_source, total_paise, config_version)
         VALUES ($1, $2, $3, $4, $5, 'PLAYER', $6, 1)`,
        [group, who.userId, session, attempt, journalId, total.toString()],
      );
      await c.query(
        `INSERT INTO core.seller_order (id, order_group_id, buyer_user_id, company_id, seller_type, list_paise, seller_discount_paise,
           platform_discount_paise, fee_paise, delivery_fee_buyer_paise, delivery_fee_seller_paise, net_paise, qualifies_for_progression)
         VALUES ($1, $2, $3, NULL, 'SEED', $4, 0, $5, 0, $6, 0, $4, true)`,
        [so, group, who.userId, list.toString(), discount.toString(), db.toString()],
      );
      await c.query(
        `INSERT INTO core.order_line (id, seller_order_id, product_id, product_version_id, snapshot, list_paise, seller_discount_paise,
           platform_discount_paise, fee_paise, line_no) VALUES ($1, $2, $3, $4, '{}', $5, 0, $6, 0, 0)`,
        [line, so, seed.id, seed.versionId, list.toString(), discount.toString()],
      );
      await c.query(
        "INSERT INTO core.ownership (id, user_id, product_id, order_line_id) VALUES ($1, $2, $3, $4)",
        [uuidv7(), who.userId, seed.id, line],
      );
      if (o.redemption !== false) {
        const coupon =
          o.redemption === "merchant"
            ? (await c.query<{ id: string }>("SELECT id FROM core.coupon WHERE scope = 'MERCHANT' LIMIT 1"))
                .rows[0]?.id
            : camp.couponId;
        if (coupon) {
          await c.query("UPDATE core.coupon SET redeemed = redeemed + 1 WHERE id = $1", [coupon]);
          await c.query(
            "INSERT INTO core.coupon_redemption (coupon_id, user_id, order_group_id, discount_paise) VALUES ($1, $2, $3, $4)",
            [coupon, who.userId, group, discount.toString()],
          );
        }
      }
      if (!o.noSpent)
        await c.query("UPDATE core.promo_campaign SET spent_paise = spent_paise + $2 WHERE id = $1", [
          camp.id,
          discount.toString(),
        ]);
      if (o.campaignStatus)
        await c.query("UPDATE core.promo_campaign SET status = $2 WHERE id = $1", [
          camp.id,
          o.campaignStatus,
        ]);
      const d = DEFAULT_DELIVERY_DURATIONS_MS.STANDARD;
      const at = (pct: number) => Math.floor((d * pct) / 100);
      await c.query(
        `INSERT INTO core.shipment (id, seller_order_id, speed, placed_at, packed_at, shipped_at, out_at, delivered_at)
         SELECT $1, $2, 'STANDARD', t, t + $3 * interval '1 millisecond', t + $4 * interval '1 millisecond',
                t + $5 * interval '1 millisecond', t + $6 * interval '1 millisecond'
           FROM (SELECT created_at AS t FROM ledger.journal WHERE id = $7) x`,
        [uuidv7(), so, at(10), at(30), at(70), d, journalId],
      );
      await c.query("UPDATE core.payment_attempt SET state = 'SUCCEEDED' WHERE id = $1", [attempt]);
      await c.query("UPDATE core.checkout_session SET state = 'SUCCEEDED' WHERE id = $1", [session]);
    }
    const percentCampaign = () => campaign({ kind: "PERCENT", value: 10n });

    it("control: a correct hand-written platform purchase passes every structural rule (so each refusal below is the tampering)", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp))).toBe("no error");
    });

    it("MINT larger or smaller than the platform discount is refused", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp, { mint: 600n * RUPEE }))).toMatch(
        /MINT .* must equal the platform discount|SINK credit/,
      );
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp, { mint: 400n * RUPEE }))).toMatch(
        /MINT .* must equal the platform discount|SINK credit/,
      );
    });

    it("a platform discount with no coupon redemption behind it is refused", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp, { redemption: false }))).toMatch(
        /may not post to MINT/,
      ); // an unbacked MINT debit is refused outright
    });

    it("a redemption of a MERCHANT coupon cannot back a platform discount", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      const msg = await commitError(pool, raw(u), (c) => forge(c, u, camp, { redemption: "merchant" }));
      expect(msg).not.toBe("no error");
    });

    it("a discount the coupon's own terms do not give is refused (percent applied wrongly)", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      expect(
        await commitError(pool, raw(u), (c) =>
          forge(c, u, camp, { discount: 700n * RUPEE, mint: 700n * RUPEE }),
        ),
      ).toMatch(/platform discount is not what coupon/);
    });

    it("a campaign that is not ACTIVE at commit cannot back a redemption", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp, { campaignStatus: "PAUSED" }))).toMatch(
        /not a valid platform coupon of an active campaign|coupon redemption is not a valid/,
      );
    });

    it("spent_paise must equal what was redeemed: a campaign whose spent was not moved is refused", async () => {
      const u = await user(pool);
      const camp = await percentCampaign();
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp, { noSpent: true }))).toMatch(
        /spent must equal/,
      );
    });

    it("a discount beyond the budget violates the budget CHECK, whoever writes", async () => {
      const u = await user(pool);
      const camp = await campaign({ kind: "PERCENT", value: 10n, budget: 100n * RUPEE });
      expect(await commitError(pool, raw(u), (c) => forge(c, u, camp))).toMatch(
        /campaign_spent_within_budget|violates check constraint/,
      );
    });

    it("MINT stays impossible elsewhere: a PURCHASE crediting MINT, a second MINT debit, and any other event type", async () => {
      const u = await user(pool);
      const journalOf = (type: string, postings: [string, bigint][]) => async (c: pg.PoolClient) => {
        const j = uuidv7();
        await c.query("INSERT INTO ledger.journal (id, event_type, config_version) VALUES ($1, $2, 1)", [
          j,
          type,
        ]);
        for (const [account, amount] of postings) {
          await c.query(
            "INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES ($1, $2, $3, 'x')",
            [j, account, amount.toString()],
          );
        }
      };
      expect(
        await commitError(
          pool,
          { userId: u.userId },
          journalOf("PURCHASE", [
            [u.ledgerAccountId, -5n],
            [MINT_ACCOUNT_ID, 5n],
          ]),
        ),
      ).toMatch(/may not post to MINT/);
      expect(
        await commitError(
          pool,
          { userId: u.userId },
          journalOf("PURCHASE", [
            [u.ledgerAccountId, -5n],
            [MINT_ACCOUNT_ID, -2n],
            [MINT_ACCOUNT_ID, -3n],
            [SINK_ACCOUNT_ID, 10n],
          ]),
        ),
      ).toMatch(/may not post to MINT/);
      expect(
        await commitError(
          pool,
          { userId: u.userId },
          journalOf("MEMBERSHIP", [
            [MINT_ACCOUNT_ID, -5n],
            [u.ledgerAccountId, 5n],
          ]),
        ),
      ).toMatch(/may not post to MINT/);
      // one MINT debit in a PURCHASE that no platform redemption backs is refused too
      expect(
        await commitError(
          pool,
          { userId: u.userId },
          journalOf("PURCHASE", [
            [u.ledgerAccountId, -5n],
            [MINT_ACCOUNT_ID, -5n],
            [SINK_ACCOUNT_ID, 10n],
          ]),
        ),
      ).toMatch(/may not post to MINT/);
    });
  });

  // ------------------------------------------------------------------ the queue
  describe("campaigns are created, paused and ended only through the Super Admin's delayed queue (R16.6)", () => {
    const later = () => new Date(Date.now() + 9 * DAY_MS).toISOString();
    const proposal = (over: Record<string, unknown> = {}) => ({
      name: `Winter ${uuidv7().slice(-6)}`,
      kind: "FLAT" as const,
      value: (10n * LAKH).toString(),
      minSpendPaise: "0",
      budgetPaise: (50n * LAKH).toString(),
      startsAt: new Date(Date.now() - HOUR_MS).toISOString(),
      endsAt: later(),
      maxRedemptions: null,
      isPublic: true,
      code: `Q${uuidv7()
        .slice(-9)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "X")}`,
      ...over,
    });
    const overview = () => adminPromotions(pool, { authSessionId: admin.authSessionId });
    /** The campaign cap counts running campaigns: end the owner-made fixtures (written with triggers off) before each test. */
    const endFixtures = () =>
      plant(pool, (c) =>
        c.query("UPDATE core.promo_campaign SET status = 'ENDED' WHERE status IN ('ACTIVE', 'PAUSED')"),
      );
    beforeEach(endFixtures);
    const propose = async (over: Record<string, unknown> = {}) =>
      proposeCampaign(pool, {
        authSessionId: admin.authSessionId,
        proposal: proposal(over) as never,
        reason: REASON,
        ctx: { percentMin: 1, percentMax: 90, now: new Date(), delaySeconds: 86_400 },
      });
    const makeDue = (id: string) =>
      pool.query(
        "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
        [id],
      );
    const run = async (id: string) => {
      await makeDue(id);
      return executeDueAdminActions(pool);
    };

    it("US-42/R16.6: a proposed campaign waits 24 hours; nothing exists until it runs; then its budget and code are live", async () => {
      const before = await count(pool, "SELECT count(*) AS n FROM core.promo_campaign");
      const a = await propose();
      expect(a).toMatchObject({ kind: "promo_campaign.create", state: "QUEUED" });
      expect(Date.parse(a.notBefore) - Date.now()).toBeGreaterThan(DAY_MS - 5_000);
      expect(await count(pool, "SELECT count(*) AS n FROM core.promo_campaign")).toBe(before);
      expect((await overview()).pending.map((p) => p.id)).toContain(a.id);
      expect((await run(a.id)).executed).toBe(1);
      expect(await count(pool, "SELECT count(*) AS n FROM core.promo_campaign")).toBe(before + 1);
      const o = await overview();
      const made = o.campaigns.find((c) => c.code === (a.details as { code: string }).code);
      expect(made).toMatchObject({
        status: "ACTIVE",
        budgetPaise: (50n * LAKH).toString(),
        spentPaise: "0",
        remainingPaise: (50n * LAKH).toString(),
        kind: "FLAT",
      });
      // and a player can redeem it
      const u = await user(pool);
      const code = (a.details as { code: string }).code;
      expect((await seedQuote(u, code)).sellers[0]?.platformDiscountPaise).toBe(
        5_000n * RUPEE - 100n * RUPEE,
      ); // capped at the line's room
    });

    it("a private campaign gets a generated 16-symbol code, shown to the Super Admin only", async () => {
      const a = await propose({ isPublic: false, code: null });
      await run(a.id);
      const made = (await overview()).campaigns.find((c) => c.name === (a.details as { name: string }).name);
      expect(made?.code).toMatch(/^[A-HJ-NP-Z2-9]{16}$/);
      expect(made?.isPublic).toBe(false);
    });

    it("a waiting proposal can be cancelled and then never runs", async () => {
      const before = await count(pool, "SELECT count(*) AS n FROM core.promo_campaign");
      const a = await propose();
      await cancelAdminAction(pool, { authSessionId: admin.authSessionId, actionId: a.id, reason: REASON });
      await executeDueAdminActions(pool);
      expect(await count(pool, "SELECT count(*) AS n FROM core.promo_campaign")).toBe(before);
      expect(
        (await pool.query<{ state: string }>("SELECT state FROM audit.pending_action WHERE id = $1", [a.id]))
          .rows[0]?.state,
      ).toBe("CANCELLED");
    });

    it("invariant 8: no coupon code reaches the audit log, the outbox or analytics (propose, run, redeem)", async () => {
      const a = await propose();
      const code = (a.details as { code: string }).code;
      await run(a.id);
      const u = await user(pool);
      await payFor(pool, u, await checkout(pool, u, [seed], standard("SEED"), code));
      const texts = await pool.query<{ t: string }>(
        `SELECT detail::text AS t FROM audit.audit_log
         UNION ALL SELECT payload::text FROM audit.outbox
         UNION ALL SELECT props::text FROM analytics.event`,
      );
      expect(texts.rows.some((r) => r.t.includes(code))).toBe(false);
    });

    it("pause and end are queue actions: pause stops new redemptions once it runs; end is final", async () => {
      const a = await propose();
      await run(a.id);
      const made = (await overview()).campaigns.find((c) => c.code === (a.details as { code: string }).code);
      if (!made) throw new Error("campaign missing");
      const pause = await proposeCampaignStatus(pool, {
        authSessionId: admin.authSessionId,
        kind: "pause",
        campaignId: made.id,
        reason: REASON,
      });
      expect(pause.state).toBe("QUEUED");
      const u = await user(pool);
      expect((await seedQuote(u, made.code)).totalPaise).toBeLessThan(5_000n * RUPEE + STANDARD); // still live while waiting
      await run(pause.id);
      expect(await codeOf(seedQuote(u, made.code))).toBe("COUPON_INVALID");
      expect(
        await codeOf(
          proposeCampaignStatus(pool, {
            authSessionId: admin.authSessionId,
            kind: "pause",
            campaignId: made.id,
            reason: REASON,
          }),
        ),
      ).toBe("CONFLICT");
      const end = await proposeCampaignStatus(pool, {
        authSessionId: admin.authSessionId,
        kind: "end",
        campaignId: made.id,
        reason: REASON,
      });
      await run(end.id);
      const after = (await overview()).campaigns.find((c) => c.id === made.id);
      expect(after?.status).toBe("ENDED");
      expect(
        await codeOf(
          proposeCampaignStatus(pool, {
            authSessionId: admin.authSessionId,
            kind: "end",
            campaignId: made.id,
            reason: REASON,
          }),
        ),
      ).toBe("CONFLICT");
    });

    it("the same name or code cannot wait or run twice; the campaign cap and the budget and window bounds hold", async () => {
      const p = proposal();
      const a = await propose(p);
      expect(
        await codeOf(
          propose({
            ...p,
            code: `Z${uuidv7()
              .slice(-9)
              .toUpperCase()
              .replace(/[^A-Z0-9]/g, "X")}`,
          }),
        ),
      ).toBe("CONFLICT"); // same name
      expect(await codeOf(propose({ name: `Other ${uuidv7().slice(-6)}`, code: p.code }))).toBe("CONFLICT"); // same code
      await cancelAdminAction(pool, { authSessionId: admin.authSessionId, actionId: a.id, reason: REASON });
      for (const bad of [
        { budgetPaise: (PROMO_RULES.budgetMaxPaise + 1n).toString() },
        { budgetPaise: "100" },
        { endsAt: new Date(Date.now() + 120 * DAY_MS).toISOString() },
        { endsAt: new Date(Date.now() + HOUR_MS).toISOString() },
        { value: (60n * LAKH).toString() }, // a flat discount above the budget
      ]) {
        expect(
          await codeOf(propose({ name: `Bad ${uuidv7().slice(-6)}`, code: "BADCODE1", ...bad })),
          JSON.stringify(bad),
        ).toBe("CONFIG_VALUE_INVALID");
      }
    });

    it("at most `promo_active_max` campaigns run or wait at once", async () => {
      for (let i = 0; i < PROMO_RULES.activeMax; i++) await campaign();
      expect(await codeOf(propose())).toBe("CONFLICT");
      await endFixtures();
      expect(
        await codeOf(
          propose().then((a) =>
            cancelAdminAction(pool, { authSessionId: admin.authSessionId, actionId: a.id, reason: REASON }),
          ),
        ),
      ).toBe("ok");
    });

    it("no application role writes campaigns or platform coupons, reads their budgets, or runs the campaign commands", async () => {
      const u = await user(pool);
      const camp = await campaign();
      for (const role of ["app_web", "app_pay", "app_jobs"]) {
        for (const sql of [
          "INSERT INTO core.promo_campaign (id, name, budget_paise, status) VALUES (gen_random_uuid(), 'x', 1, 'ACTIVE')",
          "UPDATE core.promo_campaign SET spent_paise = 0",
          "UPDATE core.promo_campaign SET status = 'ENDED'",
          "DELETE FROM core.promo_campaign",
          "UPDATE core.coupon SET status = 'ENDED' WHERE scope = 'PLATFORM'",
          "UPDATE core.coupon SET redeemed = 0",
        ]) {
          expect(await stateOf(pool, sql, [], { role, userId: u.userId }), `${role} ${sql}`).toBe("42501");
        }
      }
      expect(
        await stateOf(pool, "SELECT * FROM core.promo_campaign", [], { role: "app_web", userId: u.userId }),
      ).toBe("42501");
      for (const fn of [
        "core.admin_action_apply_promo_create(gen_random_uuid(), '{}'::jsonb, gen_random_uuid(), 'x')",
        "core.admin_action_apply_promo_status(gen_random_uuid(), 'promo_campaign.end', '{}'::jsonb, gen_random_uuid(), 'x')",
        "core.promo_campaign_validate('promo_campaign.create', '{}'::jsonb)",
      ]) {
        for (const role of ["app_web", "app_pay", "app_jobs"]) {
          expect(await stateOf(pool, `SELECT ${fn}`, [], { role, userId: u.userId }), `${role} ${fn}`).toBe(
            "42501",
          );
        }
      }
      // a player cannot read the console's view, or propose
      expect(
        await stateOf(pool, "SELECT core.admin_promotions()", [], { role: "app_web", userId: u.userId }),
      ).not.toBe("no error");
      expect(await codeOf(adminPromotions(pool, { authSessionId: u.authSessionId }))).toBe("FORBIDDEN");
      expect(
        await codeOf(
          proposeCampaignStatus(pool, {
            authSessionId: u.authSessionId,
            kind: "end",
            campaignId: camp.id,
            reason: REASON,
          }),
        ),
      ).toBe("FORBIDDEN");
    });

    it("rows are never changed past their terms: name, budget and window are fixed; spent never falls; no campaign is deleted", async () => {
      const u = await user(pool);
      const camp = await campaign();
      const as = raw(u);
      expect(
        await commitError(pool, as, (c) =>
          c.query("UPDATE core.promo_campaign SET budget_paise = budget_paise * 2 WHERE id = $1", [camp.id]),
        ),
      ).toMatch(/never change/);
      expect(
        await commitError(pool, as, (c) =>
          c.query("UPDATE core.promo_campaign SET spent_paise = 0, status = 'ACTIVE' WHERE id = $1", [
            camp.id,
          ]),
        ),
      ).toBe("no error");
      expect(
        await commitError(pool, as, (c) =>
          c.query("UPDATE core.promo_campaign SET status = 'ACTIVE' WHERE id = $1 AND status = 'ENDED'", [
            camp.id,
          ]),
        ),
      ).toBe("no error");
      expect(
        await commitError(pool, as, (c) =>
          c.query("DELETE FROM core.promo_campaign WHERE id = $1", [camp.id]),
        ),
      ).toMatch(/never deleted/);
      expect(
        await commitError(pool, as, (c) =>
          c
            .query("UPDATE core.promo_campaign SET status = 'ENDED' WHERE id = $1", [camp.id])
            .then(() => c.query("UPDATE core.promo_campaign SET status = 'ACTIVE' WHERE id = $1", [camp.id])),
        ),
      ).toMatch(/may move only/);
    });
  });

  // ------------------------------------------------------------------ reconciliation
  describe("reconciliation identity (§7.4 with platform mint, delivery fees and membership)", () => {
    it("after a platform purchase, a delivery fee, a membership and a seed sale, every identity holds and the terms are as accounted", async () => {
      const c = await campaign({ value: 10n * LAKH });
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await payFor(pool, u, await checkout(pool, u, [crorePiece], standard(shop), c.code));
      const id = await identity();
      expect(id).toMatchObject({ conserved: true, purchaseSinkExplained: true, platformMintExplained: true });
      const terms = parseSupplyTerms(id.raw);
      expect(terms.platformMintPaise).toBe(terms.campaignSpentPaise);
      expect(terms.mintedByEvent.PURCHASE).toBe(terms.platformDiscountOrdersPaise);
      expect((terms.sunkByEvent.MEMBERSHIP ?? 0n) > 0n).toBe(true);
    });

    it("no application role reads it directly; the jobs role reaches it only through the reconciliation step (0130)", async () => {
      const u = await user(pool);
      expect(await stateOf(pool, "SELECT core.reconciliation_begin()", [], { role: "app_jobs" })).toBe(
        "no error",
      );
      for (const role of ["app_jobs", "app_web", "app_pay"]) {
        expect(
          await stateOf(pool, "SELECT core.reconciliation_identity()", [], { role, userId: u.userId }),
        ).toBe("42501");
      }
    });

    it("a hand-made inconsistency is a finding: a campaign that records spending the orders do not show", async () => {
      const camp = await campaign();
      await plant(pool, (c) =>
        c.query("UPDATE core.promo_campaign SET spent_paise = 12345 WHERE id = $1", [camp.id]),
      );
      const id = await identity();
      expect(id.platformMintExplained).toBe(false);
      expect(id.ok).toBe(false);
      await plant(pool, (c) =>
        c.query("UPDATE core.promo_campaign SET spent_paise = 0 WHERE id = $1", [camp.id]),
      );
    });
  });

  it("the console's promotion rules are the module's: PROMO_RULES", async () => {
    const { rows } = await pool.query<{ r: Record<string, string | number> }>(
      "SELECT core.promo_rules() AS r",
    );
    const r = rows[0]?.r ?? {};
    expect(r.activeMax).toBe(PROMO_RULES.activeMax);
    expect(r.windowMaxDays).toBe(PROMO_RULES.windowMaxDays);
    expect(r.pageSize).toBe(PROMO_RULES.pageSize);
    expect(r.nameMin).toBe(PROMO_RULES.nameMin);
    expect(r.nameMax).toBe(PROMO_RULES.nameMax);
    expect(BigInt(r.budgetMinPaise as string)).toBe(PROMO_RULES.budgetMinPaise);
    expect(BigInt(r.budgetMaxPaise as string)).toBe(PROMO_RULES.budgetMaxPaise);
    expect(BigInt(r.minSpendMaxPaise as string)).toBe(PROMO_RULES.minSpendMaxPaise);
  });
});

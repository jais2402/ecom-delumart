import { checkSupplyIdentity, DomainError, PROMO_RULES, parseSupplyTerms } from "@delulu/core";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adminConfigOverview, cancelAdminAction, proposeConfigChange } from "../src/admin-actions";
import { createCheckoutSession } from "../src/checkout";
import { executeDueAdminActions } from "../src/jobs";
import { membershipQuote } from "../src/membership";
import { adminPromotions, proposeCampaign, proposeCampaignStatus } from "../src/promotions";
import {
  CLEAN,
  CRORE,
  checkout,
  count,
  key,
  LAKH,
  type ProductFixture,
  payFor,
  product,
  RUPEE,
  reconcile,
  reprice,
  standard,
  user,
} from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase, type TestUser, uuidv7 } from "./helpers";
import { buyMembershipFor } from "./membership-fixtures";

/**
 * The independent review's follow-ups to migrations 0110 and 0111, fixed in migration 0112 (docs/decisions.md #18 and #19):
 * the reconciliation identity's membership and grant terms, a platform coupon that would give nothing, reuse of an
 * open membership quote, the faucet ceiling on campaign budgets, and the Super Admin who made or changed a campaign
 * not redeeming it.
 */
const REASON = "A promotion agreed after reviewing the numbers";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CEILING = PROMO_RULES.openBudgetCeilingPaise;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? `unexpected: ${(e as Error).message}`}`;
  }
  return "ok";
}

describe("review follow-ups (migration 0112)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let seed: ProductFixture; // ₹5,000 seed lamp
  let floorLamp: ProductFixture; // ₹100: already at the price floor

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 30 });
    pool = db.pool;
    admin = await user(pool);
    // one Super Admin only (the single-owner safeguard, R13)
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
    seed = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 5_000n * RUPEE });
    floorLamp = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 100n * RUPEE });
  }, 120_000);
  afterEach(async () => {
    expect(await reconcile(pool)).toEqual(CLEAN);
    expect((await identity()).ok).toBe(true);
  });
  afterAll(async () => {
    await db.drop();
  });

  const identity = async () => {
    const { rows } = await pool.query<{ r: Record<string, unknown> }>(
      "SELECT core.reconciliation_identity() AS r",
    );
    const r = rows[0]?.r ?? {};
    return { raw: r, check: checkSupplyIdentity(parseSupplyTerms(r)), ok: r.ok === true };
  };

  /** A campaign and its one coupon written as the owner; `by` and `changedBy` are the Super Admins on record. */
  async function campaign(
    o: {
      budget?: bigint;
      value?: bigint;
      kind?: "PERCENT" | "FLAT";
      status?: "ACTIVE" | "PAUSED" | "ENDED";
      by?: string | null;
      changedBy?: string | null;
    } = {},
  ): Promise<{ id: string; code: string }> {
    const id = uuidv7();
    const couponId = uuidv7();
    const code = `REV${couponId
      .replaceAll("-", "")
      .slice(-8)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "X")}`;
    const status = o.status ?? "ACTIVE";
    const from = new Date(Date.now() - DAY_MS).toISOString();
    const to = new Date(Date.now() + 30 * DAY_MS).toISOString();
    await pool.query(
      `INSERT INTO core.promo_campaign (id, name, budget_paise, spent_paise, status, starts_at, ends_at, created_by, changed_by)
       VALUES ($1, $2, $3, 0, $4, $5, $6, $7, $8)`,
      [
        id,
        `Review campaign ${id.slice(-6)}`,
        (o.budget ?? 100n * CRORE).toString(),
        status,
        from,
        to,
        o.by ?? null,
        o.changedBy ?? null,
      ],
    );
    await pool.query(
      `INSERT INTO core.coupon (id, scope, campaign_id, code_normalised, code_generated, kind, value, min_spend_paise,
                                starts_at, ends_at, is_public, status)
       VALUES ($1, 'PLATFORM', $2, $3, false, $4, $5, 0, $6, $7, true, $8)`,
      [couponId, id, code, o.kind ?? "FLAT", (o.value ?? 10n * LAKH).toString(), from, to, status],
    );
    return { id, code };
  }
  /** Ends every campaign and cancels every waiting action, so each test starts with an empty faucet. */
  const endAll = () =>
    plant(pool, async (c) => {
      await c.query("UPDATE core.promo_campaign SET status = 'ENDED' WHERE status IN ('ACTIVE', 'PAUSED')");
      await c.query("UPDATE core.coupon SET status = 'ENDED' WHERE scope = 'PLATFORM' AND status <> 'ENDED'");
      await c.query(
        "UPDATE audit.pending_action SET state = 'CANCELLED', cancelled_at = clock_timestamp(), cancel_reason = 'test cleanup' WHERE state = 'QUEUED'",
      );
    });
  const quoteWith = (u: TestUser, code: string, p: ProductFixture = seed) =>
    createCheckoutSession(pool, {
      authSessionId: u.authSessionId,
      lines: [{ productId: p.id }],
      speedBySeller: standard("SEED"),
      couponCode: code,
      idempotencyKey: key(),
    });

  // ------------------------------------------------------------------ 1. the reconciliation identity
  describe("R6.6 / §7.4: the reconciliation identity reconciles memberships and starting and relief grants", () => {
    it("the terms are present and hold after a membership and the starting grants", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      const id = await identity();
      expect(id.ok).toBe(true);
      expect(id.check).toMatchObject({ membershipExplained: true, grantsExplained: true });
      const t = parseSupplyTerms(id.raw);
      expect(t.membershipPricesPaise > 0n).toBe(true);
      expect(t.membershipPricesPaise).toBe(t.sunkByEvent.MEMBERSHIP);
      expect(t.starterGrantsPaise).toBe(t.mintedByEvent.STARTER_GRANT);
      // the earlier terms are still there (0111's function is re-created, not replaced by something smaller)
      for (const k of [
        "mintedPaise",
        "sunkPaise",
        "walletsPaise",
        "marketplaceFeesPaise",
        "deliveryFeesPaise",
        "seedProceedsPaise",
        "platformMintPaise",
        "platformDiscountOrdersPaise",
        "platformDiscountRedemptionsPaise",
        "campaignSpentPaise",
        "conserved",
        "purchaseSinkExplained",
        "platformMintExplained",
      ])
        expect(id.raw, k).toHaveProperty(k);
    });

    it("a membership record sized differently from its journal is a finding (ok = false)", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await plant(pool, (c) =>
        c.query("UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]),
      );
      try {
        const id = await identity();
        expect(id.raw.membershipExplained).toBe(false);
        expect(id.check.membershipExplained).toBe(false);
        expect(id.ok).toBe(false);
        expect(id.check.ok).toBe(false);
      } finally {
        await plant(pool, (c) =>
          c.query("UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]),
        );
      }
      expect((await identity()).ok).toBe(true);
    });

    it("a starting-grant record sized differently from its journal is a finding", async () => {
      const u = await user(pool);
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM ledger.grant_record WHERE user_id = $1 AND type = 'STARTER'",
        [u.userId],
      );
      const gid = rows[0]?.id;
      if (!gid) throw new Error("no starter record");
      await plant(pool, (c) =>
        c.query("UPDATE ledger.grant_record SET amount = amount + 1 WHERE id = $1", [gid]),
      );
      try {
        const id = await identity();
        expect(id.raw.grantsExplained).toBe(false);
        expect(id.check.grantsExplained).toBe(false);
        expect(id.ok).toBe(false);
      } finally {
        await plant(pool, (c) =>
          c.query("UPDATE ledger.grant_record SET amount = amount - 1 WHERE id = $1", [gid]),
        );
      }
      expect((await identity()).ok).toBe(true);
    });

    it("a relief grant record that does not match the relief journal is a finding", async () => {
      const u = await user(pool);
      const { rows: base } = await pool.query<{ journal_id: string }>(
        "SELECT journal_id FROM ledger.grant_record WHERE user_id = $1 AND type = 'STARTER'",
        [u.userId],
      );
      const journal = base[0]?.journal_id;
      if (!journal) throw new Error("no starter record");
      // a RELIEF record with no RELIEF_GRANT journal behind it: the grant sums disagree with the MINT by event
      const gid = uuidv7();
      await plant(pool, (c) =>
        c.query(
          "INSERT INTO ledger.grant_record (id, user_id, journal_id, type, amount, utc_day) VALUES ($1, $2, $3, 'RELIEF', 77, current_date)",
          [gid, u.userId, journal],
        ),
      );
      try {
        const id = await identity();
        expect(id.raw.grantsExplained).toBe(false);
        expect(id.ok).toBe(false);
      } finally {
        await plant(pool, (c) => c.query("DELETE FROM ledger.grant_record WHERE id = $1", [gid]));
      }
      expect((await identity()).ok).toBe(true);
    });
  });

  // ------------------------------------------------------------------ 2. a platform coupon that gives nothing
  describe("US-42: a platform coupon that would discount nothing is refused, not redeemed", () => {
    it("at quote: a cart whose every line is at the ₹100 floor gets COUPON_NOT_APPLICABLE and nothing is spent or redeemed", async () => {
      const c = await campaign({ kind: "PERCENT", value: 10n });
      const u = await user(pool);
      expect(await codeOf(quoteWith(u, c.code, floorLamp))).toBe("COUPON_NOT_APPLICABLE");
      expect(await count(pool, "SELECT count(*) AS n FROM core.coupon_redemption")).toBe(0);
      const { rows } = await pool.query<{ s: string }>(
        "SELECT spent_paise::text AS s FROM core.promo_campaign WHERE id = $1",
        [c.id],
      );
      expect(rows[0]?.s).toBe("0");
      // the player's one redemption is not burnt: the same code works on a cart with room
      expect((await quoteWith(u, c.code, seed)).sellers[0]?.platformDiscountPaise).toBe(500n * RUPEE);
      await endAll();
    });

    it("the SQL pricing mirror refuses it too (so pay, which re-derives every amount with it, refuses it)", async () => {
      const cfg = (await pool.query<{ id: number }>("SELECT core.current_config_id() AS id")).rows[0]?.id;
      const call = (listPaise: string) =>
        pool.query("SELECT core.price_cart($1, false, $2::jsonb, $3::jsonb, $4::jsonb) AS r", [
          cfg,
          JSON.stringify({ scope: "PLATFORM", kind: "PERCENT", value: 10, minSpendPaise: "0", id: uuidv7() }),
          JSON.stringify([{ productId: uuidv7(), sellerId: "SEED", listPaise, freeStdDelivery: false }]),
          JSON.stringify({ SEED: "STANDARD" }),
        ]);
      await expect(call("10000")).rejects.toMatchObject({ message: expect.stringContaining("no discount") });
      const ok = await call("500000");
      const platformDisc = (ok.rows[0] as { r: { sellers: { platformDisc: string }[] } }).r.sellers[0]
        ?.platformDisc;
      expect(platformDisc).toBe("50000");
    });

    it("at pay: a quote made with a discount is refused once the price has fallen to the floor, and nothing is debited", async () => {
      const c = await campaign({ kind: "PERCENT", value: 10n });
      const u = await user(pool);
      const lamp = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 150n * RUPEE });
      const co = await checkout(pool, u, [lamp], standard("SEED"), c.code);
      await reprice(pool, lamp, 100n * RUPEE);
      const outcome = await codeOf(payFor(pool, u, co));
      expect(["COUPON_NOT_APPLICABLE", "CART_CHANGED"]).toContain(outcome);
      expect(await count(pool, "SELECT count(*) AS n FROM core.coupon_redemption")).toBe(0);
      await endAll();
    });

    it("the quote says which kind of coupon it carries (the analytics scope comes from it, never from the amount)", async () => {
      const c = await campaign({ kind: "PERCENT", value: 10n });
      const u = await user(pool);
      expect((await quoteWith(u, c.code)).couponScope).toBe("PLATFORM");
      const plain = await createCheckoutSession(pool, {
        authSessionId: u.authSessionId,
        lines: [{ productId: seed.id }],
        speedBySeller: standard("SEED"),
        idempotencyKey: key(),
      });
      expect(plain.couponScope).toBeNull();
      await endAll();
    });
  });

  // ------------------------------------------------------------------ 3. membership quotes are reused
  describe("R5.5: an unexpired open membership quote is reused, not stacked", () => {
    const sessions = async (u: TestUser) =>
      (
        await pool.query<{ id: string; state: string }>(
          "SELECT id, state FROM core.checkout_session WHERE user_id = $1 AND type = 'MEMBERSHIP_PURCHASE' ORDER BY created_at",
          [u.userId],
        )
      ).rows;
    const quote = (u: TestUser) => membershipQuote(pool, { authSessionId: u.authSessionId });

    it("asking again returns the same session and inserts no row; the quote's fields are those of a first quote", async () => {
      const u = await user(pool);
      const first = await quote(u);
      const again = await quote(u);
      const third = await quote(u);
      expect(again.sessionId).toBe(first.sessionId);
      expect(third.sessionId).toBe(first.sessionId);
      expect(again.expiresAt.getTime()).toBe(first.expiresAt.getTime());
      expect(again).toMatchObject({
        pricePaise: first.pricePaise,
        periodDays: first.periodDays,
        sufficient: true,
      });
      expect(await sessions(u)).toEqual([{ id: first.sessionId, state: "OPEN" }]);
    });

    it("property: any number of quotes by one player leaves one open membership session", async () => {
      const u = await user(pool);
      await fc.assert(
        fc.asyncProperty(fc.integer({ min: 1, max: 6 }), async (n) => {
          const ids = new Set<string>();
          for (let i = 0; i < n; i++) ids.add((await quote(u)).sessionId);
          expect(ids.size).toBe(1);
          expect((await sessions(u)).filter((s) => s.state === "OPEN")).toHaveLength(1);
        }),
        { numRuns: 4 },
      );
      expect(await sessions(u)).toHaveLength(1);
    });

    it("parallel quotes by one player are one session", async () => {
      const u = await user(pool);
      const qs = await Promise.all([quote(u), quote(u), quote(u), quote(u)]);
      expect(new Set(qs.map((q) => q.sessionId)).size).toBe(1);
      expect(await sessions(u)).toHaveLength(1);
    });

    it("an expired quote is replaced by a new one, and the old row is marked EXPIRED", async () => {
      const u = await user(pool);
      const first = await quote(u);
      await plant(pool, (c) =>
        c.query(
          "UPDATE core.checkout_session SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
          [first.sessionId],
        ),
      );
      const next = await quote(u);
      expect(next.sessionId).not.toBe(first.sessionId);
      expect((await sessions(u)).map((s) => s.state)).toEqual(["EXPIRED", "OPEN"]);
    });

    it("a quote made under an earlier configuration version is not reused", async () => {
      const u = await user(pool);
      const first = await quote(u);
      await plant(pool, (c) =>
        c.query(
          `INSERT INTO core.config_version (values, effective_from, created_by, note)
           SELECT values, clock_timestamp(), NULL, 'review test' FROM core.config_version ORDER BY id DESC LIMIT 1`,
        ),
      );
      const next = await quote(u);
      expect(next.sessionId).not.toBe(first.sessionId);
      expect((await sessions(u)).map((s) => s.state)).toEqual(["EXPIRED", "OPEN"]);
    });

    it("another player never gets someone else's quote", async () => {
      const a = await user(pool);
      const b = await user(pool);
      expect((await quote(a)).sessionId).not.toBe((await quote(b)).sessionId);
    });
  });

  // ------------------------------------------------------------------ 4. the faucet ceiling
  describe("decision 19: a ceiling on the budgets of running and waiting campaigns", () => {
    beforeEach(async () => {
      await endAll();
      await plant(pool, (c) =>
        c.query(
          "UPDATE audit.pending_action SET state = 'CANCELLED', cancelled_at = clock_timestamp(), cancel_reason = 'test cleanup' WHERE state = 'QUEUED'",
        ),
      );
    });
    const later = () => new Date(Date.now() + 9 * DAY_MS).toISOString();
    const proposal = (budget: bigint, over: Record<string, unknown> = {}) => ({
      name: `Ceiling ${uuidv7().slice(-8)}`,
      kind: "FLAT" as const,
      value: (10n * LAKH).toString(),
      minSpendPaise: "0",
      budgetPaise: budget.toString(),
      startsAt: new Date(Date.now() - HOUR_MS).toISOString(),
      endsAt: later(),
      maxRedemptions: null,
      isPublic: true,
      code: `C${uuidv7()
        .slice(-9)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "X")}`,
      ...over,
    });
    const propose = (budget: bigint) =>
      proposeCampaign(pool, {
        authSessionId: admin.authSessionId,
        proposal: proposal(budget) as never,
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
    const queuedTotal = async (): Promise<bigint> =>
      BigInt(
        (
          await pool.query<{ t: string }>(
            `SELECT COALESCE(SUM((payload ->> 'budgetPaise')::bigint), 0)::text AS t
               FROM audit.pending_action WHERE state = 'QUEUED' AND action = 'promo_campaign.create'`,
          )
        ).rows[0]?.t ?? "0",
      );
    const activeTotal = async (): Promise<bigint> =>
      BigInt(
        (
          await pool.query<{ t: string }>(
            "SELECT COALESCE(SUM(budget_paise), 0)::text AS t FROM core.promo_campaign WHERE status = 'ACTIVE'",
          )
        ).rows[0]?.t ?? "0",
      );
    const stateOfAction = async (id: string) =>
      (
        await pool.query<{ state: string; code: string | null }>(
          "SELECT state, outcome ->> 'code' AS code FROM audit.pending_action WHERE id = $1",
          [id],
        )
      ).rows[0];

    it("the default ceiling is ₹10 crore and is a configuration key the console lists", async () => {
      expect(CEILING).toBe(10n * CRORE);
      const overview = await adminConfigOverview(pool, { authSessionId: admin.authSessionId });
      const k = overview.keys.find((x) => x.key === "promo_open_budget_max_paise");
      expect(k).toBeDefined();
      expect(BigInt(k?.current ?? "0")).toBe(CEILING);
    });

    it("the Promotions overview shows the ceiling and what running and waiting campaigns add up to", async () => {
      await campaign({ budget: 2n * CRORE });
      await propose(3n * CRORE);
      const o = await adminPromotions(pool, { authSessionId: admin.authSessionId });
      expect(BigInt(o.openBudgetMaxPaise)).toBe(CEILING);
      expect(BigInt(o.openBudgetPaise)).toBe(5n * CRORE);
    });

    it("queued campaigns cannot add up past the ceiling: the proposal that would is refused, a smaller one is not", async () => {
      const a = await propose(6n * CRORE);
      await propose(3n * CRORE);
      expect(await codeOf(propose(2n * CRORE))).toBe("CONFIG_VALUE_INVALID");
      expect(await queuedTotal()).toBe(9n * CRORE);
      // a cancelled proposal gives its room back
      await cancelAdminAction(pool, { authSessionId: admin.authSessionId, actionId: a.id, reason: REASON });
      expect(await codeOf(propose(2n * CRORE))).toBe("ok");
      expect(await queuedTotal()).toBe(5n * CRORE);
    });

    it("running campaigns count too: a proposal that would pass the ceiling beside them is refused", async () => {
      await campaign({ budget: 7n * CRORE });
      expect(await codeOf(propose(4n * CRORE))).toBe("CONFIG_VALUE_INVALID");
      expect(await codeOf(propose(3n * CRORE))).toBe("ok");
    });

    it("an ended or paused campaign does not count; the ceiling is on ACTIVE and waiting budgets", async () => {
      await campaign({ budget: 9n * CRORE, status: "ENDED" });
      await campaign({ budget: 9n * CRORE, status: "PAUSED" });
      expect(await codeOf(propose(10n * CRORE))).toBe("ok");
    });

    it("the exact ceiling is allowed and one paisa more is not", async () => {
      expect(await codeOf(propose(CEILING + 1n))).toBe("CONFIG_VALUE_INVALID");
      expect(await codeOf(propose(CEILING))).toBe("ok");
    });

    it("at run it is judged again: a campaign that no longer fits FAILS with its code and creates nothing", async () => {
      const a = await propose(5n * CRORE);
      await campaign({ budget: 8n * CRORE }); // something else started running since the proposal
      const before = await count(pool, "SELECT count(*) AS n FROM core.promo_campaign");
      await run(a.id);
      expect(await stateOfAction(a.id)).toEqual({ state: "FAILED", code: "CONFIG_VALUE_INVALID" });
      expect(await count(pool, "SELECT count(*) AS n FROM core.promo_campaign")).toBe(before);
      expect(await activeTotal()).toBeLessThanOrEqual(CEILING);
    });

    it("property: for any budgets and any order of proposing and running, running campaigns never add up past the ceiling", async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 2, maxLength: 6 }),
          fc.infiniteStream(fc.nat()),
          async (crores, dice) => {
            await endAll();
            await plant(pool, (c) =>
              c.query(
                "UPDATE audit.pending_action SET state = 'CANCELLED', cancelled_at = clock_timestamp(), cancel_reason = 'x' WHERE state = 'QUEUED'",
              ),
            );
            const accepted: string[] = [];
            const rolls = dice[Symbol.iterator]();
            for (const n of crores) {
              try {
                accepted.push((await propose(BigInt(n) * CRORE)).id);
              } catch (e) {
                expect((e as DomainError).code).toBe("CONFIG_VALUE_INVALID");
              }
              expect(await queuedTotal()).toBeLessThanOrEqual(CEILING);
            }
            const order = [...accepted].sort(() => ((rolls.next().value as number) % 3) - 1);
            for (const id of order) {
              await run(id);
              expect(await activeTotal()).toBeLessThanOrEqual(CEILING);
            }
            expect(await activeTotal()).toBe(await sumOf(accepted));
          },
        ),
        { numRuns: 4 },
      );
    }, 120_000);
    const sumOf = async (ids: string[]): Promise<bigint> =>
      BigInt(
        (
          await pool.query<{ t: string }>(
            "SELECT COALESCE(SUM((payload ->> 'budgetPaise')::bigint), 0)::text AS t FROM audit.pending_action WHERE id = ANY($1)",
            [ids],
          )
        ).rows[0]?.t ?? "0",
      );

    it("concurrent proposals never queue more than the ceiling", async () => {
      const attempts = [0, 1, 2, 3, 4, 5].map((i) => codeOf(propose(BigInt(3 + (i % 2)) * CRORE)));
      const results = await Promise.all(attempts);
      for (const r of results) expect(["ok", "CONFIG_VALUE_INVALID", "BUSY", "CONFLICT"]).toContain(r);
      expect(results.filter((r) => r === "ok").length).toBeGreaterThanOrEqual(1);
      expect(await queuedTotal()).toBeLessThanOrEqual(CEILING);
    });

    it("the ceiling changes only through the delayed queue: raising it lets a refused campaign be proposed; no role writes it", async () => {
      expect(await codeOf(propose(20n * CRORE))).toBe("CONFIG_VALUE_INVALID");
      const change = await proposeConfigChange(pool, {
        authSessionId: admin.authSessionId,
        key: "promo_open_budget_max_paise",
        value: (30n * CRORE).toString(),
        reason: REASON,
      });
      expect(change.state).toBe("QUEUED");
      expect(await codeOf(propose(20n * CRORE))).toBe("CONFIG_VALUE_INVALID"); // nothing changed yet
      await run(change.id);
      await pool.query(
        "UPDATE core.config_version SET effective_from = clock_timestamp() WHERE effective_from > now()",
      );
      expect(await codeOf(propose(20n * CRORE))).toBe("ok");
      // bounds: below ₹100 and above ₹10,000 crore are refused
      for (const bad of ["9999", (10_000n * CRORE + 1n).toString()]) {
        expect(
          await codeOf(
            proposeConfigChange(pool, {
              authSessionId: admin.authSessionId,
              key: "promo_open_budget_max_paise",
              value: bad,
              reason: REASON,
            }),
          ),
        ).toBe("CONFIG_VALUE_INVALID");
      }
      const back = await proposeConfigChange(pool, {
        authSessionId: admin.authSessionId,
        key: "promo_open_budget_max_paise",
        value: CEILING.toString(),
        reason: REASON,
      });
      await run(back.id);
      await pool.query(
        "UPDATE core.config_version SET effective_from = clock_timestamp() WHERE effective_from > now()",
      );
      expect(await codeOf(propose(20n * CRORE))).toBe("CONFIG_VALUE_INVALID");
    });
  });

  // ------------------------------------------------------------------ 5. the Super Admin who made a campaign
  describe("decision 19: the Super Admin who created or last changed a campaign cannot redeem it", () => {
    beforeEach(endAll);

    it("a campaign created through the queue cannot be redeemed by its creator; another player can", async () => {
      const a = await proposeCampaign(pool, {
        authSessionId: admin.authSessionId,
        proposal: {
          name: `Creator ${uuidv7().slice(-8)}`,
          kind: "FLAT",
          value: (10n * LAKH).toString(),
          minSpendPaise: "0",
          budgetPaise: (50n * LAKH).toString(),
          startsAt: new Date(Date.now() - HOUR_MS).toISOString(),
          endsAt: new Date(Date.now() + 9 * DAY_MS).toISOString(),
          maxRedemptions: null,
          isPublic: true,
          code: `S${uuidv7()
            .slice(-9)
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "X")}`,
        } as never,
        reason: REASON,
        ctx: { percentMin: 1, percentMax: 90, now: new Date(), delaySeconds: 86_400 },
      });
      const code = (a.details as { code: string }).code;
      await pool.query(
        "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
        [a.id],
      );
      await executeDueAdminActions(pool);
      const { rows } = await pool.query<{ created_by: string; id: string }>(
        "SELECT id, created_by FROM core.promo_campaign WHERE action_id = $1",
        [a.id],
      );
      expect(rows[0]?.created_by).toBe(admin.userId);
      expect(await codeOf(quoteWith(admin, code))).toBe("COUPON_NOT_APPLICABLE");
      const player = await user(pool);
      expect(await codeOf(quoteWith(player, code))).toBe("ok");
      // the refusal leaves nothing behind
      expect(await count(pool, "SELECT count(*) AS n FROM core.coupon_redemption")).toBe(0);

      // pausing is recorded as the last change
      const pause = await proposeCampaignStatus(pool, {
        authSessionId: admin.authSessionId,
        kind: "pause",
        campaignId: rows[0]?.id as string,
        reason: REASON,
      });
      await pool.query(
        "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
        [pause.id],
      );
      await executeDueAdminActions(pool);
      const after = await pool.query<{ changed_by: string | null; status: string }>(
        "SELECT changed_by, status FROM core.promo_campaign WHERE id = $1",
        [rows[0]?.id],
      );
      expect(after.rows[0]).toEqual({ changed_by: admin.userId, status: "PAUSED" });
    });

    it("the last person to change a campaign is excluded as well as its creator (records on file, campaign live)", async () => {
      const former = await user(pool); // a Super Admin of the past: the role is single-owner, the record keeps the id
      const c = await campaign({ by: admin.userId, changedBy: former.userId });
      expect(await codeOf(quoteWith(admin, c.code))).toBe("COUPON_NOT_APPLICABLE");
      expect(await codeOf(quoteWith(former, c.code))).toBe("COUPON_NOT_APPLICABLE");
      const player = await user(pool);
      expect(await codeOf(quoteWith(player, c.code))).toBe("ok");
    });

    it("pay refuses it too: a quote made before the campaign was recorded against the buyer cannot be paid", async () => {
      const c = await campaign();
      const buyer = await user(pool);
      const co = await checkout(pool, buyer, [seed], standard("SEED"), c.code);
      await plant(pool, (x) =>
        x.query("UPDATE core.promo_campaign SET changed_by = $2 WHERE id = $1", [c.id, buyer.userId]),
      );
      expect(await codeOf(payFor(pool, buyer, co))).toBe("COUPON_NOT_APPLICABLE");
      expect(await count(pool, "SELECT count(*) AS n FROM core.coupon_redemption")).toBe(0);
    });

    it("an ordinary player and a campaign with no recorded admin (older rows) behave as before", async () => {
      const c = await campaign();
      const player = await user(pool);
      const co = await checkout(pool, player, [seed], standard("SEED"), c.code);
      const receipt = await payFor(pool, player, co);
      expect(receipt.couponScope).toBe("PLATFORM");
      // once only: the second redemption by the same player is still refused as before
      const other = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 4_000n * RUPEE });
      expect(await codeOf(quoteWith(player, c.code, other))).toBe("COUPON_NOT_APPLICABLE");
    });
  });
});

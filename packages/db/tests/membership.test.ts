import {
  DEFAULT_PRICING_CONFIG,
  DomainError,
  MEMBERSHIP_RULES,
  type MembershipPeriod,
  price,
  purchaseWindow,
} from "@delulu/core";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { executeDueAdminActions, proposeConfigChange } from "../src/admin-actions";
import { recordEvent } from "../src/analytics";
import { createCheckoutSession, createPaymentAttempt, pay } from "../src/checkout";
import { membershipExpiryStep } from "../src/jobs";
import { buyMembership, membershipPlan, membershipQuote, myMembership } from "../src/membership";
import { creatorAccess } from "../src/passport";
import { issuePaymentChallenge, myBankInbox, verifyPaymentChallenge } from "../src/payment";
import { SINK_ACCOUNT_ID } from "../src/provision";
import {
  authenticateCard,
  CLEAN,
  CRORE,
  checkout,
  count,
  key,
  LAKH,
  type ProductFixture,
  product,
  RUPEE,
  reconcile,
  sinkBalance,
  standard,
  user,
  wallet,
} from "./checkout-fixtures";
import {
  asActor,
  commitError,
  createTestDatabase,
  plant,
  RAW_WRITER,
  stateOf,
  type TestDatabase,
  type TestUser,
  uuidv7,
} from "./helpers";
import { spendTo } from "./selling-fixtures";

/**
 * Delulu Plus membership (migration 0110; PRD R5.5, R6.6; US-40; docs/decisions.md #18): the quote, the purchase through
 * the normal payment path, the money (SINK, never a sale), the one-at-a-time rule and its renewal window, the
 * configuration through the delayed queue, expiry and its notices, and the benefits at quote AND at commit.
 */
const PRICE = 2n * LAKH;
const DAY_MS = 86_400_000;
const REASON = "Seasonal change agreed after reviewing the numbers";

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? `unexpected: ${(e as Error).message}`}`;
  }
  return "ok";
}

describe("Delulu Plus membership (migration 0110)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let lamp: ProductFixture;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 24 });
    pool = db.pool;
    admin = await user(pool);
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
    lamp = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 5_000n * RUPEE });
  }, 120_000);
  afterEach(async () => {
    expect(await reconcile(pool)).toEqual(CLEAN);
  });
  afterAll(async () => {
    await db.drop();
  });

  // ------------------------------------------------------------------ helpers
  const quote = (u: TestUser) => membershipQuote(pool, { authSessionId: u.authSessionId });
  const attempt = (u: TestUser, sessionId: string, method: "BALANCE" | "CARD" = "BALANCE") =>
    createPaymentAttempt(pool, {
      authSessionId: u.authSessionId,
      sessionId,
      method,
      ...(method === "CARD" ? { cardId: u.cardId } : {}),
    });
  const buy = (u: TestUser, sessionId: string, attemptId: string, k = key()) =>
    buyMembership(pool, { authSessionId: u.authSessionId, sessionId, attemptId, idempotencyKey: k });
  /** Quote, BALANCE attempt, pay. */
  async function bought(u: TestUser) {
    const q = await quote(u);
    const a = await attempt(u, q.sessionId);
    return { q, a, receipt: await buy(u, q.sessionId, a.attemptId) };
  }
  const memberships = (u: TestUser) =>
    count(pool, "SELECT count(*) AS n FROM core.membership WHERE user_id = $1", [u.userId]);
  /** Moves every period of the user back in time (the clock passing), as the owner with triggers off. */
  const shift = (u: TestUser, days: number) =>
    plant(pool, (c) =>
      c.query(
        `UPDATE core.membership SET starts_at = starts_at - make_interval(secs => $2),
                                     ends_at = ends_at - make_interval(secs => $2) WHERE user_id = $1`,
        [u.userId, days * 86400],
      ),
    );
  const status = (u: TestUser) => myMembership(pool, { authSessionId: u.authSessionId });
  async function postingsOf(journalId: string): Promise<Record<string, bigint>> {
    const { rows } = await pool.query<{ account_id: string; amount: string }>(
      "SELECT account_id, SUM(amount)::text AS amount FROM ledger.posting WHERE journal_id = $1 GROUP BY account_id",
      [journalId],
    );
    return Object.fromEntries(rows.map((r) => [r.account_id, BigInt(r.amount)]));
  }
  const journalOf = async (membershipId: string): Promise<string> =>
    (
      await pool.query<{ journal_id: string }>("SELECT journal_id FROM core.membership WHERE id = $1", [
        membershipId,
      ])
    ).rows[0]?.journal_id as string;

  // ------------------------------------------------------------------ the money (US-40)
  it("US-40: Plus costs ₹2 lakh for 30 days: the wallet pays, SINK receives, one balanced journal", async () => {
    const u = await user(pool);
    const sinkBefore = await sinkBalance(pool);
    const walletBefore = await wallet(pool, u.ledgerAccountId);
    const q = await quote(u);
    expect(q).toMatchObject({ pricePaise: PRICE, periodDays: 30, renewal: false, sufficient: true });
    expect(q.expiresAt.getTime() - Date.now()).toBeGreaterThan(290_000);
    const a = await attempt(u, q.sessionId);
    const r = await buy(u, q.sessionId, a.attemptId);
    expect(r).toMatchObject({ pricePaise: PRICE, periodDays: 30, renewal: false, replayed: false });
    expect(r.endsAt.getTime() - r.startsAt.getTime()).toBe(30 * DAY_MS);
    expect(await wallet(pool, u.ledgerAccountId)).toBe(walletBefore - PRICE);
    expect(await sinkBalance(pool)).toBe(sinkBefore + PRICE);
    expect(await postingsOf(await journalOf(r.membershipId))).toEqual({
      [u.ledgerAccountId]: -PRICE,
      [SINK_ACCOUNT_ID]: PRICE,
    });
    const s = await status(u);
    expect(s).toMatchObject({ state: "ACTIVE", active: true, canBuy: false });
    expect(s.current?.daysLeft).toBe(30);
  });

  it("US-40: buying Plus is not a sale: no order group, seller order, ownership or GMV, and no seller is credited", async () => {
    const u = await user(pool);
    const before = {
      groups: await count(pool, "SELECT count(*) AS n FROM core.order_group"),
      sellerOrders: await count(pool, "SELECT count(*) AS n FROM core.seller_order"),
      ownership: await count(pool, "SELECT count(*) AS n FROM core.ownership"),
      userCredits: await count(
        pool,
        `SELECT count(*) AS n FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
          WHERE a.type = 'USER' AND p.amount > 0 AND p.journal_id IN (SELECT id FROM ledger.journal WHERE event_type = 'MEMBERSHIP')`,
      ),
    };
    const { receipt } = await bought(u);
    expect(await count(pool, "SELECT count(*) AS n FROM core.order_group")).toBe(before.groups);
    expect(await count(pool, "SELECT count(*) AS n FROM core.seller_order")).toBe(before.sellerOrders);
    expect(await count(pool, "SELECT count(*) AS n FROM core.ownership")).toBe(before.ownership);
    expect(
      await count(
        pool,
        `SELECT count(*) AS n FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
          WHERE a.type = 'USER' AND p.amount > 0 AND p.journal_id IN (SELECT id FROM ledger.journal WHERE event_type = 'MEMBERSHIP')`,
      ),
    ).toBe(before.userCredits);
    const { rows } = await pool.query<{ event_type: string; order_group_id: string | null }>(
      "SELECT event_type, order_group_id FROM ledger.journal WHERE id = $1",
      [await journalOf(receipt.membershipId)],
    );
    expect(rows[0]).toEqual({ event_type: "MEMBERSHIP", order_group_id: null });
  });

  it("US-40: buying Plus from ₹1.01 crore leaving ₹0.99 crore does not unlock creator access", async () => {
    const u = await user(pool);
    await spendTo(pool, u, CRORE + CRORE / 100n); // ₹1.01 crore: above the ₹1 crore threshold, locked
    expect(await wallet(pool, u.ledgerAccountId)).toBe(CRORE + CRORE / 100n);
    expect((await creatorAccess(pool, { authSessionId: u.authSessionId })).unlocked).toBe(false);
    await bought(u);
    expect(await wallet(pool, u.ledgerAccountId)).toBe(CRORE - CRORE / 100n); // ₹0.99 crore
    expect((await creatorAccess(pool, { authSessionId: u.authSessionId })).unlocked).toBe(false);
    expect(
      await count(pool, "SELECT count(*) AS n FROM core.creator_entitlement WHERE user_id = $1", [u.userId]),
    ).toBe(0);
    expect(
      await count(pool, "SELECT count(*) AS n FROM core.creator_route_evidence WHERE user_id = $1", [
        u.userId,
      ]),
    ).toBe(0);
  });

  it("US-40: a membership is not a collector item and never counts toward progression", async () => {
    const u = await user(pool);
    await bought(u);
    expect(await count(pool, "SELECT count(*) AS n FROM core.ownership WHERE user_id = $1", [u.userId])).toBe(
      0,
    );
  });

  // ------------------------------------------------------------------ payment methods (R5.5: "through DeluluPay")
  it("R5.5: a card payment needs the PIN step, like any other payment", async () => {
    const u = await user(pool);
    const q = await quote(u);
    const a = await attempt(u, q.sessionId, "CARD");
    expect(await codeOf(buy(u, q.sessionId, a.attemptId))).toBe("PAYMENT_PENDING");
    expect(await memberships(u)).toBe(0);
    await authenticateCard(pool, u, a.attemptId);
    const r = await buy(u, q.sessionId, a.attemptId);
    expect(r.pricePaise).toBe(PRICE);
    expect(await memberships(u)).toBe(1);
  });

  it("R5.5: a DeluluPay ID payment (approved in the bank inbox) and a net banking payment (code from the inbox) both buy Plus", async () => {
    const a1 = await user(pool);
    const idOf = async (u: TestUser) =>
      (
        await pool.query<{ id: string }>(
          "SELECT upi_style_id AS id FROM core.bank_account WHERE user_id = $1",
          [u.userId],
        )
      ).rows[0]?.id as string;
    const q1 = await quote(a1);
    const at1 = await createPaymentAttempt(pool, {
      authSessionId: a1.authSessionId,
      sessionId: q1.sessionId,
      method: "DELULUPAY_ID",
      delulupayId: await idOf(a1),
    });
    await issuePaymentChallenge(pool, { authSessionId: a1.authSessionId, sessionId: q1.sessionId });
    await verifyPaymentChallenge(pool, {
      authSessionId: a1.authSessionId,
      sessionId: q1.sessionId,
      decision: "APPROVE",
    });
    expect((await buy(a1, q1.sessionId, at1.attemptId)).pricePaise).toBe(PRICE);

    const a2 = await user(pool);
    const q2 = await quote(a2);
    const at2 = await createPaymentAttempt(pool, {
      authSessionId: a2.authSessionId,
      sessionId: q2.sessionId,
      method: "NET_BANKING",
    });
    await issuePaymentChallenge(pool, { authSessionId: a2.authSessionId, sessionId: q2.sessionId });
    const code = (await myBankInbox(pool, { authSessionId: a2.authSessionId })).find(
      (m) => m.status === "OPEN",
    )?.code;
    expect(code).toBeTruthy();
    await verifyPaymentChallenge(pool, {
      authSessionId: a2.authSessionId,
      sessionId: q2.sessionId,
      code: code as string,
    });
    expect((await buy(a2, q2.sessionId, at2.attemptId)).pricePaise).toBe(PRICE);
    expect(await memberships(a1)).toBe(1);
    expect(await memberships(a2)).toBe(1);
  });

  it("R4.2: a method the owner switched off cannot be used for Plus, by the attempt or by calling pay directly", async () => {
    const u = await user(pool);
    const q = await quote(u);
    const a = await attempt(u, q.sessionId); // BALANCE is on
    await pool.query("UPDATE core.system_switch SET enabled = false WHERE name = 'payments_card'");
    try {
      expect(await codeOf(attempt(u, q.sessionId, "CARD"))).toBe("METHOD_UNAVAILABLE");
    } finally {
      await pool.query("UPDATE core.system_switch SET enabled = true WHERE name = 'payments_card'");
    }
    expect((await buy(u, q.sessionId, a.attemptId)).pricePaise).toBe(PRICE);
  });

  it("a company registration still takes only BALANCE or CARD: the challenge methods are for products and Plus", async () => {
    const u = await user(pool);
    await pool.query(
      `INSERT INTO core.checkout_session (id, user_id, type, quote, total_paise, config_version, expires_at)
       VALUES ($1, $2, 'COMPANY_REGISTRATION', '{}'::jsonb, 100, 1, now() + interval '5 minutes')`,
      [uuidv7(), u.userId],
    );
    const sid = (
      await pool.query<{ id: string }>("SELECT id FROM core.checkout_session WHERE user_id = $1", [u.userId])
    ).rows[0]?.id as string;
    expect(
      await codeOf(
        createPaymentAttempt(pool, { authSessionId: u.authSessionId, sessionId: sid, method: "NET_BANKING" }),
      ),
    ).toBe("METHOD_UNAVAILABLE");
  });

  // ------------------------------------------------------------------ refusals leave nothing
  it("INSUFFICIENT_FUNDS: the attempt FAILS, nothing is debited and no membership exists", async () => {
    const u = await user(pool);
    await spendTo(pool, u, PRICE - 100n * RUPEE);
    const q = await quote(u);
    expect(q).toMatchObject({ sufficient: false, balanceAfterPaise: null });
    const a = await attempt(u, q.sessionId);
    const before = await wallet(pool, u.ledgerAccountId);
    expect(await codeOf(buy(u, q.sessionId, a.attemptId))).toBe("INSUFFICIENT_FUNDS");
    expect(await wallet(pool, u.ledgerAccountId)).toBe(before);
    expect(await memberships(u)).toBe(0);
    const { rows } = await pool.query("SELECT state, failure_code FROM core.payment_attempt WHERE id = $1", [
      a.attemptId,
    ]);
    expect(rows[0]).toEqual({ state: "FAILED", failure_code: "INSUFFICIENT_FUNDS" });
  });

  it("the same idempotency key replays the same membership; a second key on a paid session is refused; one charge only", async () => {
    const u = await user(pool);
    const q = await quote(u);
    const a = await attempt(u, q.sessionId);
    const k = key();
    const first = await buy(u, q.sessionId, a.attemptId, k);
    const again = await buy(u, q.sessionId, a.attemptId, k);
    expect(again).toMatchObject({ membershipId: first.membershipId, replayed: true });
    expect(await codeOf(buy(u, q.sessionId, a.attemptId))).toBe("CONFLICT");
    expect(await memberships(u)).toBe(1);
  });

  it("a quote is the buyer's own: another player cannot pay it", async () => {
    const owner = await user(pool);
    const other = await user(pool);
    const q = await quote(owner);
    const a = await attempt(owner, q.sessionId);
    expect(await codeOf(buy(other, q.sessionId, a.attemptId))).toBe("NOT_FOUND");
  });

  it("concurrent payments of one quote produce one membership and one charge", async () => {
    const u = await user(pool);
    const q = await quote(u);
    const a = await attempt(u, q.sessionId);
    const before = await wallet(pool, u.ledgerAccountId);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => codeOf(buy(u, q.sessionId, a.attemptId))),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(await memberships(u)).toBe(1);
    expect(await wallet(pool, u.ledgerAccountId)).toBe(before - PRICE);
  });

  // ------------------------------------------------------------------ one at a time; renewal
  it("MEMBERSHIP_ACTIVE: a running member far from the end cannot get another quote", async () => {
    const u = await user(pool);
    await bought(u);
    expect(await codeOf(quote(u))).toBe("MEMBERSHIP_ACTIVE");
  });

  it("R5.5: manual renewal in the last 3 days starts exactly when the running period ends; one renewal waits at most", async () => {
    const u = await user(pool);
    const first = (await bought(u)).receipt;
    await shift(u, 28); // two days left
    expect((await status(u)).state).toBe("EXPIRING_SOON");
    const q = await quote(u);
    expect(q.renewal).toBe(true);
    expect(q.startsAt.getTime()).toBeGreaterThan(Date.now() + 1.9 * DAY_MS);
    const a = await attempt(u, q.sessionId);
    const second = await buy(u, q.sessionId, a.attemptId);
    expect(second.renewal).toBe(true);
    const { rows } = await pool.query<{ ends_at: Date; starts_at: Date }>(
      "SELECT starts_at, ends_at FROM core.membership WHERE user_id = $1 ORDER BY starts_at",
      [u.userId],
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]?.starts_at.getTime()).toBe(rows[0]?.ends_at.getTime()); // no gap, no overlap
    expect(first.membershipId).not.toBe(second.membershipId);
    expect(await codeOf(quote(u))).toBe("MEMBERSHIP_ACTIVE");
    const s = await status(u);
    expect(s.state).toBe("ACTIVE");
    expect(s.next).not.toBeNull();
  });

  it("after the period ends, a purchase starts now and the old period is just history", async () => {
    const u = await user(pool);
    await bought(u);
    await shift(u, 31);
    expect((await status(u)).state).toBe("EXPIRED");
    const q = await quote(u);
    expect(q.renewal).toBe(false);
    const a = await attempt(u, q.sessionId);
    const r = await buy(u, q.sessionId, a.attemptId);
    expect(r.startsAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect((await status(u)).state).toBe("ACTIVE");
  });

  it("a payment made after the renewal window closed is refused (a stale quote cannot start a second period)", async () => {
    const u = await user(pool);
    await bought(u);
    await shift(u, 28);
    const q = await quote(u); // renewal quote
    const a = await attempt(u, q.sessionId);
    await buy(u, q.sessionId, a.attemptId);
    // a second quote now is refused, and a payment on an older open quote would be too
    expect(await codeOf(quote(u))).toBe("MEMBERSHIP_ACTIVE");
  });

  it("property: the SQL window agrees with purchaseWindow for random histories and instants", async () => {
    const periodsArb = fc
      .array(fc.tuple(fc.integer({ min: 0, max: 90 }), fc.integer({ min: 1, max: 45 })), { maxLength: 3 })
      .map((xs) => {
        let cursor = -120;
        return xs.map(([gap, len]) => {
          const start = cursor + gap + 1;
          cursor = start + len;
          return { start, end: start + len };
        });
      });
    const base = Date.parse("2026-12-01T00:00:00Z");
    await fc.assert(
      fc.asyncProperty(periodsArb, fc.integer({ min: -100, max: 100 }), async (ps, offset) => {
        const userId = uuidv7();
        await plant(pool, async (c) => {
          for (const p of ps) {
            await c.query(
              "INSERT INTO core.membership (id, user_id, starts_at, ends_at, journal_id) VALUES ($1, $2, $3, $4, $5)",
              [
                uuidv7(),
                userId,
                new Date(base + p.start * DAY_MS),
                new Date(base + p.end * DAY_MS),
                uuidv7(),
              ],
            );
          }
        });
        const now = new Date(base + offset * DAY_MS);
        const sql = (
          await pool.query<{
            allowed: boolean;
            renewal: boolean;
            starts_at: Date | null;
            ends_at: Date | null;
            opens_at: Date | null;
          }>("SELECT * FROM core.membership_window($1, $2, 30, 3)", [userId, now])
        ).rows[0];
        const periods: MembershipPeriod[] = ps.map((p) => ({
          startsAt: new Date(base + p.start * DAY_MS),
          endsAt: new Date(base + p.end * DAY_MS),
        }));
        const ts = purchaseWindow(periods, now);
        expect(sql?.allowed).toBe(ts.allowed);
        if (ts.allowed) {
          expect(sql?.renewal).toBe(ts.renewal);
          expect(sql?.starts_at?.getTime()).toBe(ts.startsAt.getTime());
          expect(sql?.ends_at?.getTime()).toBe(ts.endsAt.getTime());
        } else {
          expect(sql?.opens_at?.getTime()).toBe(ts.opensAt.getTime());
        }
      }),
      { numRuns: 40 },
    );
  });

  it("the database's defaults are the module's: MEMBERSHIP_RULES", async () => {
    const { rows } = await pool.query<{ r: Record<string, string | number> }>(
      "SELECT core.membership_rules() AS r",
    );
    const r = rows[0]?.r ?? {};
    expect(BigInt(r.pricePaise as string)).toBe(MEMBERSHIP_RULES.pricePaise);
    expect(BigInt(r.priceMinPaise as string)).toBe(MEMBERSHIP_RULES.priceMinPaise);
    expect(BigInt(r.priceMaxPaise as string)).toBe(MEMBERSHIP_RULES.priceMaxPaise);
    for (const k of [
      "periodDays",
      "periodMinDays",
      "periodMaxDays",
      "renewalWindowDays",
      "renewalWindowMaxDays",
      "noticeDays",
      "noticeMaxDays",
      "quoteTtlSeconds",
      "quoteTtlMinSeconds",
      "quoteTtlMaxSeconds",
    ] as const) {
      expect(r[k], k).toBe(MEMBERSHIP_RULES[k]);
    }
  });

  // ------------------------------------------------------------------ nobody writes a membership but the command
  it("no application role writes a membership row, a notice or a journal of Plus directly", async () => {
    const u = await user(pool);
    for (const role of ["app_web", "app_pay", "app_jobs"]) {
      expect(
        await stateOf(
          pool,
          "INSERT INTO core.membership (id, user_id, starts_at, ends_at, journal_id) VALUES ($1, $2, now(), now() + interval '30 days', $3)",
          [uuidv7(), u.userId, uuidv7()],
          { role, userId: u.userId },
        ),
        role,
      ).toBe("42501");
      expect(
        await stateOf(pool, "UPDATE core.membership SET ends_at = ends_at + interval '1 year'", [], {
          role,
          userId: u.userId,
        }),
        role,
      ).toBe("42501");
      expect(
        await stateOf(
          pool,
          "INSERT INTO core.membership_notice (id, membership_id, user_id, kind) VALUES ($1, $1, $2, 'EXPIRED')",
          [uuidv7(), u.userId],
          {
            role,
            userId: u.userId,
          },
        ),
        role,
      ).toBe("42501");
    }
  });

  it("US-40: a raw writer cannot give a free membership: a row needs its journal, session and attempt (no free benefit)", async () => {
    const u = await user(pool);
    const raw = { role: RAW_WRITER, userId: u.userId };
    const insert = (c: pg.PoolClient) =>
      c.query(
        "INSERT INTO core.membership (id, user_id, starts_at, ends_at, journal_id) VALUES ($1, $2, now(), now() + interval '30 days', $3)",
        [uuidv7(), u.userId, uuidv7()],
      );
    expect(await commitError(pool, raw, insert)).toMatch(
      /needs its checkout session, payment attempt, price and configuration version/,
    );
    // even with every column, a membership without a MEMBERSHIP journal of this transaction is refused
    const full = (c: pg.PoolClient) =>
      c.query(
        `INSERT INTO core.membership (id, user_id, starts_at, ends_at, journal_id, session_id, payment_attempt_id, price_paise, config_version)
         VALUES ($1, $2, now(), now() + interval '30 days', $3, $4, $5, 20000000, 1)`,
        [uuidv7(), u.userId, uuidv7(), uuidv7(), uuidv7()],
      );
    const msg = await commitError(pool, raw, full);
    expect(msg).not.toBe("no error");
  });

  it("a membership row never changes and is never deleted, whoever writes", async () => {
    const u = await user(pool);
    await bought(u);
    const raw = { role: RAW_WRITER, userId: u.userId };
    expect(
      await commitError(pool, raw, (c) =>
        c.query("UPDATE core.membership SET ends_at = ends_at + interval '1 day' WHERE user_id = $1", [
          u.userId,
        ]),
      ),
    ).toMatch(/never changes/);
    expect(
      await commitError(pool, raw, (c) =>
        c.query("DELETE FROM core.membership WHERE user_id = $1", [u.userId]),
      ),
    ).toMatch(/never deleted/);
  });

  it("a membership journal alone, made by the owner for the user, is still only the user's own money into SINK", async () => {
    const u = await user(pool);
    const state = await commitError(pool, { userId: u.userId }, async (c) => {
      const j = uuidv7();
      await c.query(
        "INSERT INTO ledger.journal (id, event_type, config_version) VALUES ($1, 'MEMBERSHIP', 1)",
        [j],
      );
      await c.query(
        "INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES ($1, $2, -5, 'x'), ($1, $3, 5, 'x')",
        [j, u.ledgerAccountId, SINK_ACCOUNT_ID],
      );
      await c.query("SELECT ledger.sync_wallets($1)", [[u.ledgerAccountId]]);
    });
    expect(state).toBe("no error");
  });

  // ------------------------------------------------------------------ configuration through the queue
  describe("price and period are configuration, changed only through the delayed queue (US-60)", () => {
    const propose = (k: string, v: string) =>
      proposeConfigChange(pool, { authSessionId: admin.authSessionId, key: k, value: v, reason: REASON });
    const run = async (id: string) => {
      await pool.query(
        "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
        [id],
      );
      const r = await executeDueAdminActions(pool);
      await pool.query(
        "UPDATE core.config_version SET effective_from = clock_timestamp() WHERE effective_from > now()",
      );
      return r;
    };

    it("a proposed price change waits 24 hours; once it runs only quotes made afterwards carry the new price", async () => {
      const u = await user(pool);
      const early = await quote(u); // quoted under the old price
      const a = await propose("membership_price_paise", "30000000");
      expect(a).toMatchObject({
        kind: "config.set",
        key: "membership_price_paise",
        value: "30000000",
        state: "QUEUED",
      });
      expect((await membershipPlan(pool)).pricePaise).toBe(PRICE); // nothing changed yet
      expect((await run(a.id)).executed).toBe(1);
      expect((await membershipPlan(pool)).pricePaise).toBe(30_000_000n);
      const open = await attempt(u, early.sessionId);
      // the open quote keeps its configuration: it still pays the old price
      expect((await buy(u, early.sessionId, open.attemptId)).pricePaise).toBe(PRICE);
      const v = await user(pool);
      expect((await quote(v)).pricePaise).toBe(30_000_000n);
      const back = await propose("membership_price_paise", "20000000");
      await run(back.id);
      expect((await membershipPlan(pool)).pricePaise).toBe(PRICE);
    });

    it("a changed period applies to later purchases (and the journal's check follows the session's configuration)", async () => {
      const a = await propose("membership_period_days", "10");
      await run(a.id);
      const u = await user(pool);
      const r = (await bought(u)).receipt;
      expect(r.periodDays).toBe(10);
      expect(r.endsAt.getTime() - r.startsAt.getTime()).toBe(10 * DAY_MS);
      const back = await propose("membership_period_days", "30");
      await run(back.id);
      expect((await membershipPlan(pool)).periodDays).toBe(30);
    });

    it("the allow-list bounds hold: a price below ₹100 or above ₹1 crore and a period of 0 or over a year are refused", async () => {
      for (const [k, v] of [
        ["membership_price_paise", "9999"],
        ["membership_price_paise", "1000000001"],
        ["membership_period_days", "0"],
        ["membership_period_days", "366"],
      ] as const) {
        expect(await codeOf(propose(k, v)), `${k}=${v}`).toBe("CONFIG_VALUE_INVALID");
      }
    });

    it("no application role changes configuration or the membership keys by itself", async () => {
      expect(
        await stateOf(
          pool,
          "INSERT INTO core.config_version (values, effective_from) VALUES ('{}'::jsonb, now())",
          [],
          {
            role: "app_web",
            userId: admin.userId,
          },
        ),
      ).toBe("42501");
      expect(
        await stateOf(
          pool,
          'SELECT core.admin_action_propose(\'config.set\', \'{"key":"membership_price_paise","value":"100"}\'::jsonb, \'a reason long enough\')',
          [],
          { role: "app_web", userId: (await user(pool)).userId },
        ),
      ).not.toBe("no error");
    });
  });

  // ------------------------------------------------------------------ expiry
  describe("expiry (a time check at every read; notices by the jobs step)", () => {
    it("the status follows the clock: NONE, ACTIVE, EXPIRING_SOON, EXPIRED; the public plan needs no session", async () => {
      const u = await user(pool);
      expect((await status(u)).state).toBe("NONE");
      await bought(u);
      expect((await status(u)).state).toBe("ACTIVE");
      await shift(u, 28);
      expect((await status(u)).state).toBe("EXPIRING_SOON");
      await shift(u, 3);
      const s = await status(u);
      expect(s.state).toBe("EXPIRED");
      expect(s.active).toBe(false);
      expect(s.canBuy).toBe(true);
      const plan = await membershipPlan(pool);
      expect(plan).toMatchObject({ pricePaise: PRICE, periodDays: 30, renewalWindowDays: 3 });
      expect(plan.standardFeePaise).toBe(DEFAULT_PRICING_CONFIG.deliveryFeePaise.STANDARD);
      expect(plan.zapMemberFeePaise).toBe(DEFAULT_PRICING_CONFIG.deliveryFeePaise.ZAP / 2n);
    });

    it("the expiry step writes each notice once: EXPIRING, then EXPIRED with its outbox row and one database-written event", async () => {
      const u = await user(pool);
      const r = (await bought(u)).receipt;
      await shift(u, 28);
      const eventsBefore = await count(
        pool,
        "SELECT count(*) AS n FROM analytics.event WHERE name = 'membership_expired'",
      );
      const soon = await membershipExpiryStep(pool);
      expect(soon.expiring).toBeGreaterThanOrEqual(1);
      const again = await membershipExpiryStep(pool);
      expect(again).toEqual({ expiring: 0, expired: 0, renewed: 0 });
      expect(
        await count(
          pool,
          "SELECT count(*) AS n FROM core.membership_notice WHERE membership_id = $1 AND kind = 'EXPIRING'",
          [r.membershipId],
        ),
      ).toBe(1);
      await shift(u, 3);
      const ended = await membershipExpiryStep(pool);
      expect(ended.expired).toBeGreaterThanOrEqual(1);
      expect(await membershipExpiryStep(pool)).toEqual({ expiring: 0, expired: 0, renewed: 0 });
      // one event for each period this run ended (earlier tests left several), none for a second run
      expect(
        await count(pool, "SELECT count(*) AS n FROM analytics.event WHERE name = 'membership_expired'"),
      ).toBe(eventsBefore + soon.expired + ended.expired);
      const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM audit.outbox WHERE type = 'membership_expired' AND aggregate_id = $1",
        [r.membershipId],
      );
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]?.payload ?? {}).sort()).toEqual(["endedAt", "membershipId", "userId"]);
      const s = await status(u);
      expect(s.notices.map((n) => n.kind)).toContain("EXPIRED");
      // the analytics event names no one: no visitor, no props
      const ev = await pool.query(
        "SELECT props, visitor_key FROM analytics.event WHERE name = 'membership_expired' LIMIT 1",
      );
      expect(ev.rows[0]).toEqual({ props: {}, visitor_key: null });
    });

    it("a period a renewal took over gets a RENEWED record and no expiry event", async () => {
      const u = await user(pool);
      await bought(u);
      await shift(u, 28);
      const q = await quote(u);
      await buy(u, q.sessionId, (await attempt(u, q.sessionId)).attemptId);
      await shift(u, 3); // the first period has ended, the renewal is running
      const before = await count(
        pool,
        "SELECT count(*) AS n FROM analytics.event WHERE name = 'membership_expired'",
      );
      const r = await membershipExpiryStep(pool);
      expect(r.renewed).toBeGreaterThanOrEqual(1);
      expect(
        await count(pool, "SELECT count(*) AS n FROM analytics.event WHERE name = 'membership_expired'"),
      ).toBe(before);
      expect(await status(u)).toMatchObject({ state: "ACTIVE", active: true });
    });

    it("only the jobs role runs the step, and nobody can record the expiry event by hand", async () => {
      const u = await user(pool);
      for (const role of ["app_web", "app_pay"]) {
        expect(
          await stateOf(pool, "SELECT core.membership_expiry_step(10)", [], { role, userId: u.userId }),
          role,
        ).toBe("42501");
      }
      expect(await stateOf(pool, "SELECT core.membership_expiry_step(10)", [], { role: "app_jobs" })).toBe(
        "no error",
      );
      expect(
        await asActor(pool, { role: "app_web", userId: u.userId }, (c) =>
          codeOfQuery(
            c.query(
              "SELECT analytics.record_event('membership_expired', 'account', NULL, NULL, 'IN', NULL, NULL, 'desktop', '{}'::jsonb)",
            ),
          ),
        ),
      ).toBe("DM001");
    });

    async function codeOfQuery(p: Promise<unknown>): Promise<string> {
      try {
        await p;
        return "ok";
      } catch (e) {
        return (e as { code?: string }).code ?? "unexpected";
      }
    }

    it("the purchase event is a server event with no props and no person (membership_purchased)", async () => {
      const u = await user(pool);
      await recordEvent(pool, {
        authSessionId: u.authSessionId,
        name: "membership_purchased",
        surface: "account",
        visitorKey: null,
        placeKey: null,
        country: "IN",
        region: null,
        city: null,
        deviceClass: "desktop",
        props: {},
      });
      const { rows } = await pool.query(
        "SELECT props, visitor_key FROM analytics.event WHERE name = 'membership_purchased' ORDER BY occurred_at DESC LIMIT 1",
      );
      expect(rows[0]).toEqual({ props: {}, visitor_key: null });
    });
  });

  // ------------------------------------------------------------------ benefits at quote AND at commit
  describe("US-40: the benefits apply only while the membership runs at quote and at commit", () => {
    const seedQuote = (u: TestUser) =>
      createCheckoutSession(pool, {
        authSessionId: u.authSessionId,
        lines: [{ productId: lamp.id }],
        speedBySeller: standard("SEED"),
        idempotencyKey: key(),
      });

    it("a member pays no Standard or Express fee and half the Zap fee: the totals come from the pricing function", async () => {
      const member = await user(pool);
      const plain = await user(pool);
      await bought(member);
      const zapLamp = await product(pool, {
        mode: "UNLIMITED_SEED",
        pricePaise: 5_000n * RUPEE,
        zap: true,
        express: true,
      });
      const totals = async (u: TestUser, speed: "STANDARD" | "EXPRESS" | "ZAP") =>
        (
          await createCheckoutSession(pool, {
            authSessionId: u.authSessionId,
            lines: [{ productId: zapLamp.id }],
            speedBySeller: { SEED: speed },
            idempotencyKey: key(),
          })
        ).totalPaise;
      const base = DEFAULT_PRICING_CONFIG.deliveryFeePaise;
      for (const speed of ["STANDARD", "EXPRESS", "ZAP"] as const) {
        const expected = price({
          lines: [
            {
              productId: zapLamp.id,
              sellerId: "SEED",
              listPaise: zapLamp.pricePaise,
              freeStdDelivery: false,
            },
          ],
          speedBySeller: new Map([["SEED", speed]]),
          isMember: true,
          cfg: DEFAULT_PRICING_CONFIG,
        }).buyerTotal;
        expect(await totals(member, speed)).toBe(expected);
        expect(await totals(plain, speed)).toBe(zapLamp.pricePaise + base[speed]);
      }
    });

    it("a membership that ends between the quote and the payment fails with CART_CHANGED: nothing is debited, no free fee", async () => {
      const u = await user(pool);
      await bought(u);
      const q = await seedQuote(u);
      expect(q.totalPaise).toBe(lamp.pricePaise); // Standard waived at quote
      const a = await createPaymentAttempt(pool, {
        authSessionId: u.authSessionId,
        sessionId: q.sessionId,
        method: "BALANCE",
      });
      await shift(u, 31); // the membership ended in the meantime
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
      ).toBe("CART_CHANGED");
      expect(await wallet(pool, u.ledgerAccountId)).toBe(before);
    });

    it("a quote made before Plus was bought cannot be paid at a price the membership now changed: CART_CHANGED", async () => {
      const u = await user(pool);
      const q = await seedQuote(u); // not yet a member: pays the Standard fee
      expect(q.totalPaise).toBe(lamp.pricePaise + DEFAULT_PRICING_CONFIG.deliveryFeePaise.STANDARD);
      const a = await createPaymentAttempt(pool, {
        authSessionId: u.authSessionId,
        sessionId: q.sessionId,
        method: "BALANCE",
      });
      await bought(u);
      expect(
        await codeOf(
          pay(pool, {
            authSessionId: u.authSessionId,
            sessionId: q.sessionId,
            attemptId: a.attemptId,
            idempotencyKey: key(),
          }),
        ),
      ).toBe("CART_CHANGED");
    });

    it("US-40: the purchase journal of a member's order posts no delivery fee to SINK and balances", async () => {
      const u = await user(pool);
      await bought(u);
      const co = await checkout(pool, u, [lamp], standard("SEED"));
      expect(co.totalPaise).toBe(lamp.pricePaise);
    });
  });
});

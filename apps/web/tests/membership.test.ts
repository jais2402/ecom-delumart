import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as promotionChange from "../src/app/api/v1/admin/promotions/[id]/change/route";
import * as promotions from "../src/app/api/v1/admin/promotions/route";
import * as membershipPlan from "../src/app/api/v1/membership-plan/route";
import * as membershipQuote from "../src/app/api/v1/memberships/quote/route";
import * as memberships from "../src/app/api/v1/memberships/route";
import { settleTracking } from "../src/server/analytics";
import { PUBLIC_SHORT_CACHE } from "../src/server/http";
import { startTestApp, type TestApp } from "./helpers/app";
import { arr, Browser, type CallResult, str } from "./helpers/browser";
import { checkout, player, R } from "./helpers/flows";
import { makeAdmin, runJobs, userIdOf } from "./helpers/studio";

/**
 * Delulu Plus and platform campaigns through the routes (migrations 0110 and 0111; PRD R5.5, R6.4, R10; US-40, US-42;
 * docs/decisions.md #18 and #19): the private status and the public plan are different responses, the purchase goes
 * through the normal payment attempt, and a campaign exists only after the Super Admin's queue has run it.
 */
let app: TestApp;
let admin: Browser;
const REASON = "A promotion agreed after reviewing the numbers";
const DAY_MS = 86_400_000;

beforeAll(async () => {
  app = await startTestApp();
  admin = (await player({ pin: false })).b;
  await makeAdmin(app, admin);
}, 120_000);

afterAll(async () => {
  await app.stop();
});

const product = (i = 0) => {
  const p = app.products[i];
  if (!p) throw new Error("no seed product");
  return p;
};

function expectError(res: CallResult, status: number, code: string): void {
  expect(res.status, res.text).toBe(status);
  expect(res.json.error?.code).toBe(code);
}

const quote = (b: Browser) => b.call(membershipQuote.POST, "POST", "/api/v1/memberships/quote");
const attempt = (b: Browser, sessionId: string) =>
  b.call(R.attempts.POST, "POST", `/api/v1/checkout-sessions/${sessionId}/attempts`, {
    params: { id: sessionId },
    body: { method: "BALANCE" },
  });
const buy = (b: Browser, sessionId: string, attemptId: string, key: boolean | string = true) =>
  b.call(memberships.POST, "POST", "/api/v1/memberships", {
    body: { sessionId, attemptId },
    idempotencyKey: key,
  });
const status = (b: Browser) => b.call(memberships.GET, "GET", "/api/v1/memberships");

/** Quote, BALANCE attempt, buy. */
async function becomeMember(b: Browser) {
  const q = await quote(b);
  expect(q.status, q.text).toBe(201);
  const a = await attempt(b, str(q.json.sessionId));
  expect(a.status, a.text).toBe(201);
  return buy(b, str(q.json.sessionId), str(a.json.id));
}

describe("the public plan and the private status are different responses (R5.5, invariant 6)", () => {
  it("US-40: the plan is public, briefly cacheable and says what Plus costs and gives; it carries no one's status", async () => {
    const anon = new Browser();
    const res = await anon.call(membershipPlan.GET, "GET", "/api/v1/membership-plan");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(PUBLIC_SHORT_CACHE);
    expect(res.json).toMatchObject({ name: "Delulu Plus", pricePaise: "20000000", periodDays: 30 });
    expect(arr(res.json.benefits).map((b) => b.id)).toEqual([
      "STANDARD_FREE",
      "EXPRESS_FREE",
      "ZAP_HALF",
      "BADGE",
    ]);
    expect(res.json.fees).toMatchObject({ standardPaise: "100000", zapMemberPaise: "2500000" });
    for (const k of ["state", "member", "current", "notices", "sessionId"])
      expect(res.text).not.toContain(`"${k}"`);
    // a signed-in player gets the same public body (the session is never read)
    const { b } = await player({ pin: false });
    const again = await b.call(membershipPlan.GET, "GET", "/api/v1/membership-plan");
    expect(again.text).toBe(res.text);
  });

  it("the status is private and no-store, needs a session, and is the player's own", async () => {
    expectError(
      await new Browser().call(memberships.GET, "GET", "/api/v1/memberships"),
      401,
      "AUTH_REQUIRED",
    );
    const { b } = await player({ pin: false });
    const res = await status(b);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.json).toMatchObject({ state: "NONE", member: false, canBuy: true, pricePaise: "20000000" });
  });
});

describe("buying Plus through the routes (US-40)", () => {
  it("quote, a normal payment attempt and the purchase: ₹2 lakh goes to SINK, the status shows it, a second quote is MEMBERSHIP_ACTIVE", async () => {
    const { b } = await player({ pin: false });
    const before = await b.call(R.wallet.GET, "GET", "/api/v1/wallet");
    const q = await quote(b);
    expect(q.status).toBe(201);
    expect(q.json).toMatchObject({
      pricePaise: "20000000",
      periodDays: 30,
      renewal: false,
      sufficient: true,
    });
    const a = await attempt(b, str(q.json.sessionId));
    const key = crypto.randomUUID();
    const paid = await buy(b, str(q.json.sessionId), str(a.json.id), key);
    expect(paid.status, paid.text).toBe(201);
    expect(paid.headers.get("cache-control")).toBe("private, no-store");
    expect(paid.json).toMatchObject({
      pricePaise: "20000000",
      periodDays: 30,
      renewal: false,
      replayed: false,
    });
    // the same key replays the same membership
    const again = await buy(b, str(q.json.sessionId), str(a.json.id), key);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ membershipId: paid.json.membershipId, replayed: true });
    const after = await b.call(R.wallet.GET, "GET", "/api/v1/wallet");
    expect(
      BigInt(str(before.json.balancePaise ?? before.json.availablePaise)) -
        BigInt(str(after.json.balancePaise ?? after.json.availablePaise)),
    ).toBe(20_000_000n);
    const s = await status(b);
    expect(s.json).toMatchObject({ state: "ACTIVE", member: true, canBuy: false });
    expect(s.json.current).toMatchObject({ daysLeft: 30 });
    expectError(await quote(b), 409, "MEMBERSHIP_ACTIVE");
  });

  it("US-40: a member pays no Standard delivery fee at checkout; a non-member pays ₹1,000", async () => {
    const plain = (await player({ pin: false })).b;
    const member = (await player({ pin: false })).b;
    expect((await becomeMember(member)).status).toBe(201);
    const withFee = await checkout(plain, product().id);
    const free = await checkout(member, product().id);
    expect(BigInt(str(withFee.json.totalPaise)) - BigInt(str(free.json.totalPaise))).toBe(100_000n);
  });

  it("the request is strict: extra fields, a CSRF-less call and another player's session are refused", async () => {
    const { b } = await player({ pin: false });
    const other = (await player({ pin: false })).b;
    const q = await quote(b);
    const a = await attempt(b, str(q.json.sessionId));
    const body = { sessionId: str(q.json.sessionId), attemptId: str(a.json.id) };
    expect(
      (
        await b.call(memberships.POST, "POST", "/api/v1/memberships", {
          body: { ...body, pricePaise: "1" },
          idempotencyKey: true,
        })
      ).status,
    ).toBe(400);
    expectError(
      await b.call(memberships.POST, "POST", "/api/v1/memberships", {
        body,
        idempotencyKey: true,
        csrf: false,
      }),
      403,
      "FORBIDDEN",
    );
    expect((await b.call(memberships.POST, "POST", "/api/v1/memberships", { body })).status).toBe(400); // no Idempotency-Key
    expectError(await buy(other, body.sessionId, body.attemptId), 404, "NOT_FOUND");
    // no client-supplied price is read anywhere: the paid amount is the configured one
    expect((await buy(b, body.sessionId, body.attemptId)).json.pricePaise).toBe("20000000");
  });

  it("the purchase records a membership_purchased event with no props, no visitor and no user id", async () => {
    const { b } = await player({ pin: false });
    expect((await becomeMember(b)).status).toBe(201);
    await settleTracking();
    const { rows } = await app.db.pool.query<{ props: Record<string, unknown>; visitor_key: Buffer | null }>(
      "SELECT props, visitor_key FROM analytics.event WHERE name = 'membership_purchased'",
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.props).toEqual({});
      expect(r.visitor_key).toBeNull();
    }
  });

  it("the jobs endpoint writes the notices of an expiring membership once and the status shows them", async () => {
    const { b } = await player({ pin: false });
    expect((await becomeMember(b)).status).toBe(201);
    // two days left (the clock passing: written as the owner with triggers off, the way the database tests do)
    const owner = await app.db.pool.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("SET LOCAL session_replication_role = replica");
      await owner.query(
        `UPDATE core.membership SET starts_at = starts_at - interval '28 days', ends_at = ends_at - interval '28 days'
          WHERE user_id = $1`,
        [await userIdOf(app, b)],
      );
      await owner.query("COMMIT");
    } finally {
      owner.release();
    }
    expect(await runJobs()).toBe(200);
    const s = await status(b);
    expect(s.json.state).toBe("EXPIRING_SOON");
    expect(arr(s.json.notices).map((n) => n.kind)).toContain("EXPIRING");
  });
});

describe("platform campaigns: only the Super Admin's queue creates one (R6.4, US-42)", () => {
  const code = `PLAT${Math.floor(Math.random() * 1e6)
    .toString(36)
    .toUpperCase()}`;
  const proposal = (over: Record<string, unknown> = {}) => ({
    name: `Winter Sale ${code}`,
    kind: "FLAT",
    value: "50000", // ₹500
    minSpendPaise: "0",
    budgetPaise: "100000000",
    startsAt: new Date(Date.now() - 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 9 * DAY_MS).toISOString(),
    maxRedemptions: null,
    isPublic: true,
    code,
    reason: REASON,
    ...over,
  });
  const propose = (b: Browser, body: Record<string, unknown>) =>
    b.call(promotions.POST, "POST", "/api/v1/admin/promotions", { body });
  let actionId = "";
  let campaignId = "";

  it("a player cannot read or propose; the Super Admin's proposal is queued for 24 hours and nothing exists yet", async () => {
    const other = (await player({ pin: false })).b;
    expectError(await other.call(promotions.GET, "GET", "/api/v1/admin/promotions"), 403, "FORBIDDEN");
    expectError(await propose(other, proposal()), 403, "FORBIDDEN");
    const res = await propose(admin, proposal());
    expect(res.status, res.text).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.json.action).toMatchObject({
      kind: "promo_campaign.create",
      state: "QUEUED",
      canCancel: true,
    });
    actionId = str(res.json.action?.id);
    const t = Date.parse(str(res.json.action?.notBefore)) - Date.now();
    expect(t).toBeGreaterThan(DAY_MS - 10_000);
    const overview = await admin.call(promotions.GET, "GET", "/api/v1/admin/promotions");
    expect(arr(overview.json.campaigns).find((c) => c.code === (code as unknown))).toBeUndefined();
    expect(arr(overview.json.pending).map((a) => a.id)).toContain(actionId as unknown);
  });

  it("the proposal is validated: a budget below ₹100, a window over 90 days and a bad code are refused", async () => {
    expectError(
      await propose(admin, proposal({ name: "Other one", code: "OTHER1", budgetPaise: "100" })),
      422,
      "CONFIG_VALUE_INVALID",
    );
    expectError(
      await propose(
        admin,
        proposal({
          name: "Other two",
          code: "OTHER2",
          endsAt: new Date(Date.now() + 120 * DAY_MS).toISOString(),
        }),
      ),
      422,
      "CONFIG_VALUE_INVALID",
    );
    expectError(
      await propose(admin, proposal({ name: "Other three", code: "no", isPublic: true })),
      422,
      "VALIDATION_FAILED",
    );
    expect(
      (await propose(admin, { ...proposal({ name: "Other four", code: "OTHER4" }), budgetPaise: 1000 }))
        .status,
    ).toBe(400);
  });

  it("once the queue has run it the campaign is live: a player redeems it, the seller proceeds are unchanged, events carry the kind and never the code", async () => {
    await app.db.pool.query(
      "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
      [actionId],
    );
    expect(await runJobs()).toBe(200);
    const overview = await admin.call(promotions.GET, "GET", "/api/v1/admin/promotions");
    const made = arr(overview.json.campaigns).find((c) => c.code === (code as unknown));
    expect(made).toMatchObject({
      status: "ACTIVE",
      budgetPaise: "100000000",
      spentPaise: "0",
      remainingPaise: "100000000",
    });
    campaignId = str(made?.id);

    const { b } = await player({ pin: false });
    const s = await b.call(R.checkoutSessions.POST, "POST", "/api/v1/checkout-sessions", {
      body: { lines: [{ productId: product(1).id }], speedBySeller: { SEED: "STANDARD" }, couponCode: code },
      idempotencyKey: true,
    });
    expect(s.status, s.text).toBe(201);
    expect(arr(s.json.sellers)[0]).toMatchObject({
      platformDiscountPaise: "50000",
      sellerDiscountPaise: "0",
    });
    const sessionId = str(s.json.id);
    const a = await b.call(R.attempts.POST, "POST", `/api/v1/checkout-sessions/${sessionId}/attempts`, {
      params: { id: sessionId },
      body: { method: "BALANCE" },
    });
    const paid = await b.call(R.pay.POST, "POST", `/api/v1/checkout-sessions/${sessionId}/pay`, {
      params: { id: sessionId },
      body: { attemptId: str(a.json.id) },
      idempotencyKey: true,
    });
    expect(paid.status, paid.text).toBe(200);
    await settleTracking();
    const events = await app.db.pool.query<{
      name: string;
      props: Record<string, unknown>;
      visitor_key: Buffer | null;
    }>("SELECT name, props, visitor_key FROM analytics.event WHERE name LIKE 'coupon_%' ORDER BY id");
    expect(events.rows.map((r) => r.name)).toEqual(
      expect.arrayContaining(["coupon_applied", "coupon_redeemed"]),
    );
    // the scope is the quote's coupon scope
    expect(events.rows.find((r) => r.name === "coupon_applied")?.props).toEqual({ scope: "PLATFORM" });
    expect(events.rows.find((r) => r.name === "coupon_redeemed")?.props).toEqual({ scope: "PLATFORM" });
    for (const r of events.rows) {
      expect(Object.keys(r.props).every((k) => k === "scope")).toBe(true);
      expect(r.visitor_key).toBeNull();
      expect(JSON.stringify(r.props)).not.toContain(code);
    }
    // the budget used shows in the console; a second redemption by the same player is refused
    const after = await admin.call(promotions.GET, "GET", "/api/v1/admin/promotions");
    expect(arr(after.json.campaigns).find((c) => c.id === (campaignId as unknown))).toMatchObject({
      spentPaise: "50000",
      redeemed: 1,
    });
    const again = await b.call(R.checkoutSessions.POST, "POST", "/api/v1/checkout-sessions", {
      body: { lines: [{ productId: product(2).id }], speedBySeller: { SEED: "STANDARD" }, couponCode: code },
      idempotencyKey: true,
    });
    expectError(again, 422, "COUPON_NOT_APPLICABLE");
    await settleTracking();
    const rejected = await app.db.pool.query("SELECT 1 FROM analytics.event WHERE name = 'coupon_rejected'");
    expect(rejected.rowCount).toBeGreaterThan(0);
  });

  it("a wrong code is a uniform COUPON_INVALID; the code is shown to nobody but the Super Admin", async () => {
    const { b } = await player({ pin: false });
    const res = await b.call(R.checkoutSessions.POST, "POST", "/api/v1/checkout-sessions", {
      body: {
        lines: [{ productId: product(0).id }],
        speedBySeller: { SEED: "STANDARD" },
        couponCode: "NOSUCHCODE",
      },
      idempotencyKey: true,
    });
    expectError(res, 422, "COUPON_INVALID");
    expect(res.text).not.toContain(code);
    const mine = await status(b);
    expect(mine.text).not.toContain(code);
  });

  it("pausing is a queued change too: nothing changes until it runs, then new redemptions stop", async () => {
    const p = await admin.call(
      promotionChange.POST,
      "POST",
      `/api/v1/admin/promotions/${campaignId}/change`,
      {
        params: { id: campaignId },
        body: { kind: "pause", reason: REASON },
      },
    );
    expect(p.status, p.text).toBe(201);
    const { b } = await player({ pin: false });
    const live = await b.call(R.checkoutSessions.POST, "POST", "/api/v1/checkout-sessions", {
      body: { lines: [{ productId: product(0).id }], speedBySeller: { SEED: "STANDARD" }, couponCode: code },
      idempotencyKey: true,
    });
    expect(live.status).toBe(201); // still live while the change waits
    await app.db.pool.query(
      "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
      [str(p.json.action?.id)],
    );
    expect(await runJobs()).toBe(200);
    const stopped = await b.call(R.checkoutSessions.POST, "POST", "/api/v1/checkout-sessions", {
      body: { lines: [{ productId: product(1).id }], speedBySeller: { SEED: "STANDARD" }, couponCode: code },
      idempotencyKey: true,
    });
    expectError(stopped, 422, "COUPON_INVALID");
    const other = (await player({ pin: false })).b;
    expectError(
      await other.call(promotionChange.POST, "POST", `/api/v1/admin/promotions/${campaignId}/change`, {
        params: { id: campaignId },
        body: { kind: "end", reason: REASON },
      }),
      403,
      "FORBIDDEN",
    );
  });
});

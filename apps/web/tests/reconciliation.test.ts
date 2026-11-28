import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as health from "../src/app/api/v1/admin/health/route";
import * as reconciliation from "../src/app/api/v1/admin/reconciliation/route";
import * as status from "../src/app/api/v1/admin/status/route";
import * as switches from "../src/app/api/v1/admin/switches/[name]/route";
import { startTestApp, type TestApp } from "./helpers/app";
import { arr, Browser, type CallResult, str } from "./helpers/browser";
import { checkout, player, R } from "./helpers/flows";
import { makeAdmin, runJobsReport, userIdOf } from "./helpers/studio";

/**
 * The daily reconciliation through the jobs endpoint and the console routes (migrations 0130 and 0131; execution plan
 * step 10; PRD R16 data operations; docs/decisions.md #22): the jobs run stores a record, a mismatch is reported by
 * term and switches purchases off, the Super Admin sees it and turns purchases back on through the existing switch
 * route.
 */
let app: TestApp;
let admin: Browser;

beforeAll(async () => {
  app = await startTestApp();
  admin = (await player({ pin: false })).b;
  await makeAdmin(app, admin);
}, 120_000);

afterAll(async () => {
  await app.stop();
});

const get = (b: Browser, q = "") => b.call(reconciliation.GET, "GET", `/api/v1/admin/reconciliation${q}`);
const healthOf = (b: Browser) => b.call(health.GET, "GET", "/api/v1/admin/health");
const statusOf = (b: Browser) => b.call(status.GET, "GET", "/api/v1/admin/status");
const setPurchases = (b: Browser, enabled: boolean) =>
  b.call(switches.POST, "POST", "/api/v1/admin/switches/purchases", {
    params: { name: "purchases" },
    body: { enabled, reason: "The books were repaired and checked" },
  });

function expectError(res: CallResult, status: number, code: string): void {
  expect(res.status, res.text).toBe(status);
  expect(res.json.error?.code).toBe(code);
}

/** Plants (as the database owner, triggers off) a membership record sized differently from its journal. */
async function plantMembershipMismatch(userId: string): Promise<() => Promise<void>> {
  const run = async (delta: number) => {
    const c = await app.db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query("UPDATE core.membership SET price_paise = price_paise + $2 WHERE user_id = $1", [
        userId,
        delta,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  };
  await run(1);
  return () => run(-1);
}

describe("the reconciliation routes are the Super Admin's and private", () => {
  it("US-58: anonymous is 401, a player 403, the Super Admin 200 with private, no-store", async () => {
    expectError(await get(new Browser()), 401, "AUTH_REQUIRED");
    const { b } = await player({ pin: false });
    expectError(await get(b), 403, "FORBIDDEN");
    expectError(await healthOf(b), 403, "FORBIDDEN");
    const res = await get(admin);
    expect(res.status, res.text).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.json.runs).toEqual([]);
    expect(res.json.purchases).toMatchObject({ enabled: true, offByReconciliation: false });
    // the real interval and stale threshold the database uses, and no unreadable rows
    expect(res.json).toMatchObject({ intervalSeconds: 3600, staleSeconds: 90_000, unreadable: 0 });
  });

  it("a limit outside 1 to 100 or an unknown query field is a validation error", async () => {
    expectError(await get(admin, "?limit=0"), 400, "VALIDATION_FAILED");
    expectError(await get(admin, "?limit=101"), 400, "VALIDATION_FAILED");
    expectError(await get(admin, "?who=me"), 400, "VALIDATION_FAILED");
  });
});

describe("the jobs run reconciles; a mismatch switches purchases off and the console says which identity broke", () => {
  it("US-58: a clean run is reported, stored and shown in the history and in the health answer", async () => {
    const before = await healthOf(admin);
    expect(before.json.reconciliation).toMatchObject({ status: "never", lastRunAt: null, failingTerms: [] });
    const { status: code, report } = await runJobsReport();
    expect(code).toBe(200);
    expect(report.reconciliation).toMatchObject({
      skipped: false,
      ok: true,
      failingTerms: [],
      switchedOff: false,
    });
    const history = await get(admin);
    const runs = arr(history.json.runs);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ ok: true, failingTerms: [], switchedOff: false });
    expect(str(runs[0]?.totals?.mintedPaise)).toMatch(/^[0-9]+$/);
    const h = await healthOf(admin);
    expect(h.json.reconciliation).toMatchObject({ status: "ok", failingTerms: [], purchasesEnabled: true });
    expect(str(h.json.reconciliation?.lastRunAt)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    // run again at once: skipped (the last run was ok and is recent), no second record
    const again = await runJobsReport();
    expect(again.report.reconciliation).toMatchObject({ skipped: true, ok: true });
    expect(arr((await get(admin)).json.runs)).toHaveLength(1);
  });

  it("US-40, US-58: a planted membership price mismatch is MEMBERSHIP_PRICES, purchases go off, the banner flag is on, checkout is refused", async () => {
    const { b: member } = await player({ pin: false });
    const q = await member.call(
      (await import("../src/app/api/v1/memberships/quote/route")).POST,
      "POST",
      "/api/v1/memberships/quote",
    );
    expect(q.status, q.text).toBe(201);
    const a = await member.call(
      R.attempts.POST,
      "POST",
      `/api/v1/checkout-sessions/${str(q.json.sessionId)}/attempts`,
      {
        params: { id: str(q.json.sessionId) },
        body: { method: "BALANCE" },
      },
    );
    const bought = await member.call(
      (await import("../src/app/api/v1/memberships/route")).POST,
      "POST",
      "/api/v1/memberships",
      { body: { sessionId: str(q.json.sessionId), attemptId: str(a.json.id) }, idempotencyKey: true },
    );
    expect(bought.status, bought.text).toBe(201);
    const memberId = await userIdOf(app, member);
    const repair = await plantMembershipMismatch(memberId);
    try {
      // a recent clean run does not skip a check forever: make the interval zero for this run
      await app.db.pool.query(
        `INSERT INTO core.config_version (values, effective_from, note)
         SELECT values || '{"reconciliation_min_interval_seconds":"0"}'::jsonb, now() - interval '1 second', 'test'
           FROM core.config_version ORDER BY id DESC LIMIT 1`,
      );
      const { report } = await runJobsReport();
      expect(report.reconciliation).toMatchObject({
        skipped: false,
        ok: false,
        failingTerms: ["MEMBERSHIP_PRICES"],
        switchedOff: true,
      });
      const history = await get(admin, "?limit=3");
      const [latest] = arr(history.json.runs);
      expect(latest).toMatchObject({ ok: false, failingTerms: ["MEMBERSHIP_PRICES"], switchedOff: true });
      expect(history.json.purchases).toMatchObject({ enabled: false, offByReconciliation: true });
      // the banner's source and the health answer
      expect((await statusOf(admin)).json.purchases).toMatchObject({
        enabled: false,
        offByReconciliation: true,
      });
      expect((await healthOf(admin)).json.reconciliation).toMatchObject({
        status: "mismatch",
        failingTerms: ["MEMBERSHIP_PRICES"],
        purchasesEnabled: false,
      });
      // purchases are refused while it is off
      const { b: buyer } = await player({ pin: false });
      const product = app.products[0];
      if (!product) throw new Error("no seed product");
      const session = await checkout(buyer, product.id);
      expect(session.status, session.text).toBe(201);
      const attempt = await buyer.call(
        R.attempts.POST,
        "POST",
        `/api/v1/checkout-sessions/${str(session.json.id)}/attempts`,
        { params: { id: str(session.json.id) }, body: { method: "BALANCE" } },
      );
      // the payment is refused while purchases are off: at the attempt or at the pay step, with nothing debited
      const paid =
        attempt.status === 201
          ? await buyer.call(R.pay.POST, "POST", `/api/v1/checkout-sessions/${str(session.json.id)}/pay`, {
              params: { id: str(session.json.id) },
              body: { attemptId: str(attempt.json.id) },
              idempotencyKey: true,
            })
          : attempt;
      expectError(paid, 503, "MAINTENANCE");
      // no person anywhere in what the console route says
      expect(history.text).not.toContain(memberId);
      // a second run adds a record but no second switch-off
      await runJobsReport();
      const after = arr((await get(admin)).json.runs);
      expect(after.filter((r) => JSON.stringify(r.switchedOff) === "true")).toHaveLength(1);
    } finally {
      await repair();
    }
  });

  it("only the Super Admin turns purchases back on, through the existing switch route; a clean run then keeps it on", async () => {
    const { b: player1 } = await player({ pin: false });
    expectError(await setPurchases(player1, true), 403, "FORBIDDEN");
    const on = await setPurchases(admin, true);
    expect(on.status, on.text).toBe(200);
    expect(on.json).toMatchObject({ name: "purchases", enabled: true });
    expect((await get(admin)).json.purchases).toMatchObject({ enabled: true, offByReconciliation: false });
    const { report } = await runJobsReport();
    expect(report.reconciliation).toMatchObject({ ok: true, switchedOff: false });
    expect((await get(admin)).json.purchases).toMatchObject({ enabled: true });
  });
});

describe("the reconciliation is not starved by the rest of the jobs run", () => {
  it("US-58: with the budget already spent, the reconciliation still runs while the budgeted steps do not", async () => {
    const { runJobs: runJobsDirect } = await import("../src/server/jobs");
    let calls = 0;
    // the first reading fixes the deadline; every later one is long past it
    const now = () => (calls++ === 0 ? 0 : 1_000_000);
    const report = await runJobsDirect({ budgetMs: 1, now });
    expect(report.budgetExhausted).toBe(true);
    expect(report.reconciliation).not.toBeNull();
    // the steps that wait for budget did not run
    expect(report.safetyNet).toBeNull();
    expect(report.ratePurged).toBeNull();
  });
});

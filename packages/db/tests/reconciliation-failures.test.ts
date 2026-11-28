import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reconciliationStaleCheck, reconciliationStep } from "../src/jobs";
import { adminStatus } from "../src/listing";
import { adminReconciliation } from "../src/reconciliation";
import { user } from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase, type TestUser, uuidv7 } from "./helpers";

/**
 * Review round 2 of the daily reconciliation, major 3 (migration 0133; docs/decisions.md #22): a run that fails or times out
 * is recorded from a new transaction (or by the next run if it could not be), alerts, and after
 * `reconciliation_max_consecutive_failures` failures in a row switches purchases off as a mismatch does; a silent job is
 * "stale", alerts once and shows in the status the console banner reads.
 */
describe("reconciliation: failed, timed-out and silent runs fail closed (0133)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 10 });
    pool = db.pool;
    admin = await user(pool);
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });

  const n = async (sql: string): Promise<number> => Number((await pool.query<{ n: string }>(sql)).rows[0]?.n);
  const failures = () => n("SELECT count(*) AS n FROM core.reconciliation_event WHERE kind = 'FAILED'");
  const failAlerts = () => n("SELECT count(*) AS n FROM audit.outbox WHERE type = 'reconciliation_failed'");
  const offAudits = () =>
    n("SELECT count(*) AS n FROM audit.audit_log WHERE action = 'reconciliation.purchases_off'");
  const purchasesOn = async () =>
    (await pool.query<{ e: boolean }>("SELECT enabled AS e FROM core.system_switch WHERE name = 'purchases'"))
      .rows[0]?.e === true;
  const setPurchases = (on: boolean) =>
    pool.query(
      "UPDATE core.system_switch SET enabled = $1, updated_at = clock_timestamp() WHERE name = 'purchases'",
      [on],
    );
  const config = (key: string, value: string) =>
    pool.query(
      `INSERT INTO core.config_version (values, effective_from, note)
       SELECT values || jsonb_build_object($1::text, $2::text), now() - interval '1 second', 'test'
         FROM core.config_version ORDER BY id DESC LIMIT 1`,
      [key, value],
    );
  /** A step that times out at once: the check cannot finish in a millisecond. */
  const timedOut = () => reconciliationStep(pool, { statementTimeout: "1ms" });

  it("minor 4: neither the switch-off nor the step carries its own lock timeout (the caller's applies)", async () => {
    const { rows } = await pool.query<{ name: string; cfg: string[] | null }>(
      `SELECT p.proname AS name, p.proconfig AS cfg FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'core' AND p.proname IN ('purchases_switch_off', 'reconciliation_step', 'reconciliation_begin',
                                                   'reconciliation_failed', 'reconciliation_stale_check')`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual([
      "purchases_switch_off",
      "reconciliation_begin",
      "reconciliation_failed",
      "reconciliation_stale_check",
      "reconciliation_step",
    ]);
    for (const r of rows) expect((r.cfg ?? []).join(" "), r.name).not.toContain("lock_timeout");
  });

  describe("a failed or timed-out step", () => {
    // the streak must also SPAN reconciliation_failure_min_span_seconds (default 6 h); these tests run in seconds
    beforeAll(async () => {
      await config("reconciliation_failure_min_span_seconds", "0");
    });

    it("US-58: a timeout is recorded as FAILED (TIMEOUT) from a new transaction, alerts with no person, and throws", async () => {
      const f0 = await failures();
      const a0 = await failAlerts();
      await expect(timedOut()).rejects.toMatchObject({ code: "BUSY" });
      expect(await failures()).toBe(f0 + 1);
      expect(await failAlerts()).toBe(a0 + 1);
      const { rows } = await pool.query<{ code: string }>(
        "SELECT code FROM core.reconciliation_event WHERE kind = 'FAILED' ORDER BY id DESC LIMIT 1",
      );
      expect(rows[0]?.code).toBe("TIMEOUT");
      const alert = await pool.query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM audit.outbox WHERE type = 'reconciliation_failed' ORDER BY id DESC LIMIT 1",
      );
      expect(Object.keys(alert.rows[0]?.payload ?? {}).sort()).toEqual([
        "attemptId",
        "code",
        "consecutiveFailures",
        "purchasesSwitchedOff",
      ]);
      expect(alert.rows[0]?.payload).toMatchObject({
        code: "TIMEOUT",
        consecutiveFailures: 1,
        purchasesSwitchedOff: false,
      });
      expect(await purchasesOn()).toBe(true);
    });

    it("US-58: any other error is FAILED (ERROR); the third failure in a row switches purchases off exactly as a mismatch does", async () => {
      // an invalid timeout value makes the step's own transaction fail before the check
      await expect(reconciliationStep(pool, { statementTimeout: "not-a-time" })).rejects.toBeTruthy();
      expect(await failures()).toBe(2);
      expect(await purchasesOn()).toBe(true);
      const audits0 = await offAudits();
      await expect(timedOut()).rejects.toBeTruthy();
      expect(await failures()).toBe(3);
      expect(await purchasesOn()).toBe(false);
      expect(await offAudits()).toBe(audits0 + 1);
      // the run record says why, and the console's "off because of a reconciliation" holds
      const view = await adminReconciliation(pool, { authSessionId: admin.authSessionId });
      expect(view.purchases).toMatchObject({ enabled: false, offByReconciliation: true });
      expect(view.runs[0]).toMatchObject({ ok: false, failingTerms: ["RUN_FAILED"], switchedOff: true });
      expect(view.runs[0]?.totals.consecutiveFailures).toBe(3);
      const alert = await pool.query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM audit.outbox WHERE type = 'reconciliation_failed' ORDER BY id DESC LIMIT 1",
      );
      expect(alert.rows[0]?.payload).toMatchObject({ consecutiveFailures: 3, purchasesSwitchedOff: true });
    });

    it("US-58: a run that checked resets the streak; the threshold comes from configuration", async () => {
      await setPurchases(true);
      // every call checks (a clean run is otherwise skipped within the hour, and a skip would not time out)
      await config("reconciliation_min_interval_seconds", "0");
      const ok = await reconciliationStep(pool);
      expect(ok).toMatchObject({ ok: true, skipped: false });
      // two failures after a good run do not switch purchases off (default threshold 3)
      await expect(timedOut()).rejects.toBeTruthy();
      await expect(timedOut()).rejects.toBeTruthy();
      expect(await purchasesOn()).toBe(true);
      // with the threshold at one, the next failure does
      await config("reconciliation_max_consecutive_failures", "1");
      await expect(timedOut()).rejects.toBeTruthy();
      expect(await purchasesOn()).toBe(false);
      await setPurchases(true);
      await config("reconciliation_max_consecutive_failures", "3");
    });

    it("US-58: an attempt that never recorded its own failure (the process died) is recorded as LOST by the next run, with its alert", async () => {
      await reconciliationStep(pool); // a good run: the streak is zero
      const { rows } = await pool.query<{ r: { attemptId: string } }>(
        "SELECT core.reconciliation_begin() AS r",
      );
      const lost = rows[0]?.r.attemptId ?? "";
      // that attempt started ten minutes ago (the default attempt timeout is five)
      await plant(pool, (c) =>
        c.query("UPDATE core.reconciliation_event SET at = at - interval '10 minutes' WHERE attempt = $1", [
          lost,
        ]),
      );
      const f0 = await failures();
      const a0 = await failAlerts();
      await reconciliationStep(pool);
      expect(await failures()).toBe(f0 + 1);
      expect(await failAlerts()).toBe(a0 + 1);
      const ev = await pool.query<{ code: string }>(
        "SELECT code FROM core.reconciliation_event WHERE attempt = $1 AND kind = 'FAILED'",
        [lost],
      );
      expect(ev.rows).toEqual([{ code: "LOST" }]);
      // recorded once, however many runs follow
      await reconciliationStep(pool);
      expect(await failures()).toBe(f0 + 1);
    });

    it("an attempt only a run of this database started, and only once, can be recorded as failed; other codes are refused", async () => {
      const unknown = await pool.query<{ r: { recorded: boolean } }>(
        "SELECT core.reconciliation_failed(gen_random_uuid(), 'ERROR') AS r",
      );
      expect(unknown.rows[0]?.r.recorded).toBe(false);
      const { rows } = await pool.query<{ r: { attemptId: string } }>(
        "SELECT core.reconciliation_begin() AS r",
      );
      const id = rows[0]?.r.attemptId ?? "";
      const bad = await pool
        .query("SELECT core.reconciliation_failed($1, 'LOST') AS r", [id])
        .catch((e) => e);
      expect((bad as { code?: string }).code).toBe("DM001");
      const first = await pool.query<{ r: { recorded: boolean } }>(
        "SELECT core.reconciliation_failed($1, 'ERROR') AS r",
        [id],
      );
      const second = await pool.query<{ r: { recorded: boolean } }>(
        "SELECT core.reconciliation_failed($1, 'ERROR') AS r",
        [id],
      );
      expect(first.rows[0]?.r.recorded).toBe(true);
      expect(second.rows[0]?.r.recorded).toBe(false);
      // the trail is append-only
      await expect(pool.query("UPDATE core.reconciliation_event SET code = 'OK'")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(pool.query("DELETE FROM core.reconciliation_event")).rejects.toMatchObject({
        code: "42501",
      });
    });
  });

  describe("a silent job is stale: it alerts once and the console status says so", () => {
    it("US-58: the stale check alerts once per episode and the status the banner reads says stale; a new run ends the episode", async () => {
      const fresh = await createTestDatabase({ poolSize: 4 });
      try {
        const a = await user(fresh.pool);
        await fresh.pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [a.userId]);
        const alerts = async () =>
          Number(
            (
              await fresh.pool.query<{ n: string }>(
                "SELECT count(*) AS n FROM audit.outbox WHERE type = 'reconciliation_stale'",
              )
            ).rows[0]?.n,
          );
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: false, alerted: false });
        const old = (hours: number) =>
          plant(fresh.pool, (c) =>
            c.query(
              `INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals)
               VALUES ($1, now() - make_interval(hours => $2), true, '{}', '{}')`,
              [uuidv7(), hours],
            ),
          );
        await old(30);
        expect(
          (await adminStatus(fresh.pool, { authSessionId: a.authSessionId })).reconciliation,
        ).toMatchObject({
          status: "stale",
        });
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: true, alerted: true });
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: true, alerted: false });
        expect(await alerts()).toBe(1);
        const alert = await fresh.pool.query<{ payload: Record<string, unknown> }>(
          "SELECT payload FROM audit.outbox WHERE type = 'reconciliation_stale'",
        );
        expect(Object.keys(alert.rows[0]?.payload ?? {}).sort()).toEqual(["lastRunAt", "staleSeconds"]);
        // a run today ends the episode; going stale again is a new one
        await old(1);
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: false, alerted: false });
        expect(
          (await adminStatus(fresh.pool, { authSessionId: a.authSessionId })).reconciliation.status,
        ).toBe("ok");
      } finally {
        await fresh.drop();
      }
    });
  });

  describe("review 3: `never` fails open, the failure span, a lost attempt's time, the marker, the reason", () => {
    const asStatus = (db2: TestDatabase, a: TestUser) =>
      adminStatus(db2.pool, { authSessionId: a.authSessionId });

    it("US-58: a database that never recorded a run is `never` at first and `stale` once the install is older than the threshold; the alert is one per episode", async () => {
      const fresh = await createTestDatabase({ poolSize: 4 });
      try {
        const a = await user(fresh.pool);
        await fresh.pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [a.userId]);
        expect((await asStatus(fresh, a)).reconciliation).toEqual({ status: "never", lastRunAt: null });
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: false, alerted: false });
        // the reconciliation was installed 30 hours ago and has never run
        await plant(fresh.pool, (c) =>
          c.query("UPDATE core.reconciliation_install SET installed_at = now() - interval '30 hours'"),
        );
        expect((await asStatus(fresh, a)).reconciliation).toEqual({ status: "stale", lastRunAt: null });
        const alerts = async () =>
          Number(
            (
              await fresh.pool.query<{ n: string }>(
                "SELECT count(*) AS n FROM audit.outbox WHERE type = 'reconciliation_stale'",
              )
            ).rows[0]?.n,
          );
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: true, alerted: true });
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: true, alerted: false });
        expect(await alerts()).toBe(1);
        const alert = await fresh.pool.query<{ payload: Record<string, unknown> }>(
          "SELECT payload FROM audit.outbox WHERE type = 'reconciliation_stale'",
        );
        expect(alert.rows[0]?.payload).toMatchObject({ lastRunAt: null, staleSeconds: 90_000 });
        // the health answer says the same
        const asAdmin = await fresh.pool.connect();
        try {
          await asAdmin.query("BEGIN");
          await asAdmin.query("SELECT set_config('app.session_id', $1, true)", [a.authSessionId]);
          await asAdmin.query("SET LOCAL ROLE app_web");
          const { rows } = await asAdmin.query<{
            r: { reconciliation: { status: string; lastRunAt: string | null } };
          }>("SELECT core.admin_health() AS r");
          expect(rows[0]?.r.reconciliation).toMatchObject({ status: "stale", lastRunAt: null });
        } finally {
          await asAdmin.query("ROLLBACK").catch(() => undefined);
          asAdmin.release();
        }
        // a first run ends the episode
        const ok = await reconciliationStep(fresh.pool);
        expect(ok).toMatchObject({ ok: true });
        expect((await asStatus(fresh, a)).reconciliation.status).toBe("ok");
        expect(await reconciliationStaleCheck(fresh.pool)).toEqual({ stale: false, alerted: false });
      } finally {
        await fresh.drop();
      }
    });

    it("the stale episode is a marker row, one per episode, not a scan of the outbox; the attempt search has its partial index", async () => {
      const { rows } = await pool.query<{ def: string }>(
        "SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'core' AND indexname = 'reconciliation_event_started'",
      );
      expect(rows[0]?.def).toMatch(/WHERE \(kind = 'STARTED'/);
      const fn = await pool.query<{ src: string }>(
        "SELECT prosrc AS src FROM pg_proc WHERE proname = 'reconciliation_stale_check' AND pronamespace = 'core'::regnamespace",
      );
      expect(fn.rows[0]?.src).toContain("core.reconciliation_marker");
      expect(fn.rows[0]?.src).not.toContain("audit.outbox o");
    });

    it("US-58: three failures within minutes do NOT switch purchases off; the streak must also span the configured time (default 6 hours)", async () => {
      const fresh = await createTestDatabase({ poolSize: 4 });
      try {
        const run = (attempt: string, code: string) =>
          fresh.pool.query<{ r: { consecutiveFailures: number; switchedOff: boolean } }>(
            "SELECT core.reconciliation_failed($1, $2) AS r",
            [attempt, code],
          );
        const begin = async () =>
          (await fresh.pool.query<{ r: { attemptId: string } }>("SELECT core.reconciliation_begin() AS r"))
            .rows[0]?.r.attemptId ?? "";
        const on = async () =>
          (
            await fresh.pool.query<{ e: boolean }>(
              "SELECT enabled AS e FROM core.system_switch WHERE name = 'purchases'",
            )
          ).rows[0]?.e === true;
        const first = await begin();
        const second = await begin();
        const third = await begin();
        expect((await run(first, "TIMEOUT")).rows[0]?.r).toMatchObject({
          consecutiveFailures: 1,
          switchedOff: false,
        });
        expect((await run(second, "TIMEOUT")).rows[0]?.r).toMatchObject({
          consecutiveFailures: 2,
          switchedOff: false,
        });
        expect((await run(third, "TIMEOUT")).rows[0]?.r).toMatchObject({
          consecutiveFailures: 3,
          switchedOff: false,
        });
        expect(await on()).toBe(true);
        // the first failure was seven hours ago: the next one spans the time as well as the count
        await plant(fresh.pool, (c) =>
          c.query(
            "UPDATE core.reconciliation_event SET occurred_at = occurred_at - interval '7 hours' WHERE attempt = $1 AND kind = 'FAILED'",
            [first],
          ),
        );
        const fourth = await begin();
        expect((await run(fourth, "ERROR")).rows[0]?.r).toMatchObject({
          consecutiveFailures: 4,
          switchedOff: true,
        });
        expect(await on()).toBe(false);
      } finally {
        await fresh.drop();
      }
    });

    it("US-58: an attempt lost long ago is counted at the time it STARTED, so it cannot reach back across a run that checked", async () => {
      const fresh = await createTestDatabase({ poolSize: 4 });
      try {
        const q = (sql: string, params: unknown[] = []) => fresh.pool.query(sql, params);
        for (const [key, value] of [
          ["reconciliation_max_consecutive_failures", "1"],
          ["reconciliation_failure_min_span_seconds", "0"],
        ] as const) {
          await q(
            `INSERT INTO core.config_version (values, effective_from, note)
             SELECT values || jsonb_build_object($1::text, $2::text), now() - interval '1 second', 'test'
               FROM core.config_version ORDER BY id DESC LIMIT 1`,
            [key, value],
          );
        }
        const begin = async () =>
          ((await q("SELECT core.reconciliation_begin() AS r")).rows[0] as { r: { attemptId: string } }).r
            .attemptId;
        const lost = await begin(); // started, and (below) is ten minutes old without an outcome
        const good = await begin(); // a run that is about to check
        await plant(fresh.pool, (c) =>
          c.query("UPDATE core.reconciliation_event SET at = at - interval '10 minutes' WHERE attempt = $1", [
            lost,
          ]),
        );
        await q("SELECT core.reconciliation_step($1)", [good]); // finished OK now, after the lost attempt started
        await begin(); // notices the lost attempt and records it
        const ev = await q(
          "SELECT code, occurred_at < now() - interval '9 minutes' AS old FROM core.reconciliation_event WHERE attempt = $1 AND kind = 'FAILED'",
          [lost],
        );
        expect(ev.rows).toEqual([{ code: "LOST", old: true }]);
        // with the threshold at one failure, counting it would have switched purchases off; it started before the good run
        const on = (await q("SELECT enabled FROM core.system_switch WHERE name = 'purchases'")).rows[0] as {
          enabled: boolean;
        };
        expect(on.enabled).toBe(true);
        const alert = (
          await q(
            "SELECT payload FROM audit.outbox WHERE type = 'reconciliation_failed' ORDER BY id DESC LIMIT 1",
          )
        ).rows[0] as {
          payload: { consecutiveFailures: number };
        };
        expect(alert.payload.consecutiveFailures).toBe(0);
      } finally {
        await fresh.drop();
      }
    });

    it("US-58: the status says WHY purchases are off: MISMATCH for a mismatch, RUN_FAILED for a failing reconciliation", async () => {
      const fresh = await createTestDatabase({ poolSize: 4 });
      try {
        const a = await user(fresh.pool);
        await fresh.pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [a.userId]);
        const reason = async () => (await asStatus(fresh, a)).purchases;
        expect(await reason()).toMatchObject({ enabled: true, offByReconciliation: false, offReason: null });
        // a mismatch (a grant record that differs from its journal)
        await plant(fresh.pool, (c) =>
          c.query(
            "UPDATE ledger.grant_record SET amount = amount + 1 WHERE user_id = $1 AND type = 'STARTER'",
            [a.userId],
          ),
        );
        await reconciliationStep(fresh.pool);
        expect(await reason()).toMatchObject({
          enabled: false,
          offByReconciliation: true,
          offReason: "MISMATCH",
        });
        // repaired and switched on again by hand; then the reconciliation itself fails three times (span 0)
        await plant(fresh.pool, (c) =>
          c.query(
            "UPDATE ledger.grant_record SET amount = amount - 1 WHERE user_id = $1 AND type = 'STARTER'",
            [a.userId],
          ),
        );
        await fresh.pool.query(
          "UPDATE core.system_switch SET enabled = true, updated_at = clock_timestamp() WHERE name = 'purchases'",
        );
        await fresh.pool.query(
          `INSERT INTO core.config_version (values, effective_from, note)
           SELECT values || '{"reconciliation_failure_min_span_seconds":"0"}'::jsonb, now() - interval '1 second', 'test'
             FROM core.config_version ORDER BY id DESC LIMIT 1`,
        );
        for (let i = 0; i < 3; i++)
          await expect(reconciliationStep(fresh.pool, { statementTimeout: "1ms" })).rejects.toBeTruthy();
        expect(await reason()).toMatchObject({
          enabled: false,
          offByReconciliation: true,
          offReason: "RUN_FAILED",
        });
      } finally {
        await fresh.drop();
      }
    });
  });
});

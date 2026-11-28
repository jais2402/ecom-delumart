import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminHealth } from "../src/deployment";
import { reconciliationStep } from "../src/jobs";
import { adminReconciliation } from "../src/reconciliation";
import { user } from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase, type TestUser, uuidv7 } from "./helpers";
import { buyMembershipFor } from "./membership-fixtures";

/**
 * Review round 1 of the daily reconciliation, minors 2, 3, 3b and 5 (migration 0132; docs/decisions.md #22): failing
 * closed (a stale or timed-out run is visible, a found mismatch is never dropped), the run's clock, the throttle on
 * repeated mismatch rows, and an unreadable row not blanking the console.
 */
describe("reconciliation: failing closed and throttled (migration 0132)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let member: TestUser;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 20 });
    pool = db.pool;
    admin = await user(pool);
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
    member = await user(pool);
    await buyMembershipFor(pool, member);
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });

  const n = async (sql: string): Promise<number> => Number((await pool.query<{ n: string }>(sql)).rows[0]?.n);
  const runs = () => n("SELECT count(*) AS n FROM core.reconciliation_run");
  const alerts = () => n("SELECT count(*) AS n FROM audit.outbox WHERE type = 'reconciliation_mismatch'");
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
  const price = (delta: number) =>
    plant(pool, (c) =>
      c.query("UPDATE core.membership SET price_paise = price_paise + $2 WHERE user_id = $1", [
        member.userId,
        delta,
      ]),
    );
  const grant = (delta: number) =>
    plant(pool, (c) =>
      c.query("UPDATE ledger.grant_record SET amount = amount + $2 WHERE user_id = $1 AND type = 'STARTER'", [
        member.userId,
        delta,
      ]),
    );

  describe("minor 3b: repeated mismatch rows are throttled, the switch-off is re-attempted every run", () => {
    it("US-58: the same mismatch inside the interval stores no new row; a changed term set does; a re-attempt that switches stores", async () => {
      await price(1);
      try {
        const first = await reconciliationStep(pool);
        expect(first).toMatchObject({
          ok: false,
          stored: true,
          switchedOff: true,
          failingTerms: ["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"],
        });
        const rows0 = await runs();
        const alerts0 = await alerts();

        const again = await reconciliationStep(pool);
        expect(again).toMatchObject({ ok: false, stored: false, switchedOff: false, runId: null });
        expect(await runs()).toBe(rows0);
        expect(await alerts()).toBe(alerts0);

        // somebody turns purchases on while the books are still wrong: the very next run switches them off again, and
        // that is stored and audited even inside the interval
        await setPurchases(true);
        const audits0 = await offAudits();
        const third = await reconciliationStep(pool);
        expect(third).toMatchObject({ stored: true, switchedOff: true });
        expect(await purchasesOn()).toBe(false);
        expect(await offAudits()).toBe(audits0 + 1);
        expect(await runs()).toBe(rows0 + 1);

        // a different set of failing terms is new news and is stored
        await grant(1);
        try {
          const fourth = await reconciliationStep(pool);
          expect(fourth).toMatchObject({ stored: true, switchedOff: false });
          expect(fourth.failingTerms).toEqual(["MEMBERSHIP_PRICES", "GRANTS", "JOURNAL_LEGS_MATCH_RECORDS"]);
          expect(await runs()).toBe(rows0 + 2);
        } finally {
          await grant(-1);
        }
      } finally {
        await price(-1);
        await setPurchases(true);
      }
    });

    it("US-58: after the interval a repeated mismatch is stored again (at most one row per interval)", async () => {
      await pool.query(
        `INSERT INTO core.config_version (values, effective_from, note)
         SELECT values || '{"reconciliation_min_interval_seconds":"0"}'::jsonb, now() - interval '1 second', 'test'
           FROM core.config_version ORDER BY id DESC LIMIT 1`,
      );
      await price(1);
      try {
        await reconciliationStep(pool);
        const rows0 = await runs();
        expect((await reconciliationStep(pool)).stored).toBe(true); // interval 0: every run is stored
        expect(await runs()).toBe(rows0 + 1);
      } finally {
        await price(-1);
        await setPurchases(true);
        await pool.query(
          `INSERT INTO core.config_version (values, effective_from, note)
           SELECT values || '{"reconciliation_min_interval_seconds":"3600"}'::jsonb, now() - interval '1 second', 'test'
             FROM core.config_version ORDER BY id DESC LIMIT 1`,
        );
      }
    });
  });

  describe("minor 2: a found mismatch is never dropped, a silent job is visible", () => {
    it("US-58: when the switch-off lock times out the run is still stored with the mismatch and the next run switches off", async () => {
      await setPurchases(true);
      await price(1);
      const holder = new pg.Client({ connectionString: db.url });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT 1 FROM core.system_switch WHERE name = 'purchases' FOR UPDATE");
        const audits0 = await offAudits();
        const rows0 = await runs();
        const blocked = await reconciliationStep(pool, { lockTimeout: "300ms" });
        expect(blocked).toMatchObject({
          ok: false,
          stored: true,
          switchedOff: false,
          switchOffFailed: true,
          failingTerms: ["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"],
        });
        expect(await runs()).toBe(rows0 + 1);
        expect(await purchasesOn()).toBe(true);
        expect(await offAudits()).toBe(audits0);
        await holder.query("ROLLBACK");

        const retry = await reconciliationStep(pool);
        expect(retry).toMatchObject({ ok: false, stored: true, switchedOff: true, switchOffFailed: false });
        expect(await purchasesOn()).toBe(false);
        expect(await offAudits()).toBe(audits0 + 1);
        // the alert for the retry that switched purchases off says so
        const { rows } = await pool.query<{ payload: { purchasesSwitchedOff: boolean } }>(
          "SELECT payload FROM audit.outbox WHERE type = 'reconciliation_mismatch' ORDER BY id DESC LIMIT 1",
        );
        expect(rows[0]?.payload.purchasesSwitchedOff).toBe(true);
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
        await price(-1);
        await setPurchases(true);
      }
    });

    it("US-58: the health answer is 'stale' when the last run is older than the threshold, 'mismatch' stays 'mismatch', a new database is 'never'", async () => {
      const fresh = await createTestDatabase({ poolSize: 4 });
      try {
        const a = await user(fresh.pool);
        await fresh.pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [a.userId]);
        const status = async () =>
          (await adminHealth(fresh.pool, { authSessionId: a.authSessionId })).reconciliation;
        expect((await status()).status).toBe("never");
        const insert = (hoursAgo: number, ok: boolean) =>
          plant(fresh.pool, (c) =>
            c.query(
              `INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals)
               VALUES ($1, now() - make_interval(hours => $2), $3, $4, '{}')`,
              [uuidv7(), hoursAgo, ok, ok ? [] : ["GRANTS"]],
            ),
          );
        await insert(2, true);
        expect((await status()).status).toBe("ok");
        const old = await createTestDatabase({ poolSize: 4 });
        try {
          const b = await user(old.pool);
          await old.pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [b.userId]);
          await plant(old.pool, (c) =>
            c.query(
              `INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals)
               VALUES ($1, now() - interval '26 hours', true, '{}', '{}')`,
              [uuidv7()],
            ),
          );
          const h = (await adminHealth(old.pool, { authSessionId: b.authSessionId })).reconciliation;
          expect(h.status).toBe("stale");
          expect(h.lastRunAt).toMatch(/^\d{4}-\d\d-\d\dT/);
          await plant(old.pool, (c) =>
            c.query(
              `INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals)
               VALUES ($1, now() - interval '25 hours', false, '{GRANTS}', '{}')`,
              [uuidv7()],
            ),
          );
          // the newest row by time is the 25 hour old mismatch: a mismatch is never reported as merely stale
          expect(
            (await adminHealth(old.pool, { authSessionId: b.authSessionId })).reconciliation.status,
          ).toBe("mismatch");
        } finally {
          await old.drop();
        }
      } finally {
        await fresh.drop();
      }
    });

    it("the stale threshold comes from configuration (clamped), default 25 hours", async () => {
      const { rows } = await pool.query<{ s: number }>("SELECT core.reconciliation_stale_seconds() AS s");
      expect(rows[0]?.s).toBe(90_000);
    });
  });

  describe("minor 5 (round 2): an overlapping run takes turns without waiting", () => {
    it("US-58: while another run holds the turn-taking lock this run returns at once as skipped (overlapped), stores nothing and is not a failure", async () => {
      const holder = new pg.Client({ connectionString: db.url });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        // the turn-taking lock: a row of core.actor_lock
        await holder.query(
          "INSERT INTO core.actor_lock (kind, subject) VALUES ('core.reconciliation', '00000000-0000-0000-0000-000000000000') ON CONFLICT DO NOTHING",
        );
        await holder.query(
          "SELECT 1 FROM core.actor_lock WHERE kind = 'core.reconciliation' AND subject = '00000000-0000-0000-0000-000000000000' FOR UPDATE",
        );
        const rows0 = await runs();
        const failures0 = await n(
          "SELECT count(*) AS n FROM core.reconciliation_event WHERE kind = 'FAILED'",
        );
        const t0 = Date.now();
        const result = await reconciliationStep(pool, { lockTimeout: "5s" });
        expect(Date.now() - t0).toBeLessThan(2_000); // it did not wait for the 5 s lock timeout
        expect(result).toMatchObject({ skipped: true, overlapped: true, stored: false });
        expect(await runs()).toBe(rows0);
        expect(await n("SELECT count(*) AS n FROM core.reconciliation_event WHERE kind = 'FAILED'")).toBe(
          failures0,
        );
        // its attempt is finished as OVERLAP: it will not be recorded as lost later
        const { rows } = await pool.query<{ code: string }>(
          "SELECT code FROM core.reconciliation_event WHERE kind = 'FINISHED' ORDER BY id DESC LIMIT 1",
        );
        expect(rows[0]?.code).toBe("OVERLAP");
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined);
        await holder.end();
      }
    });
  });

  describe("minor 5: an odd row in the history does not blank the page", () => {
    it("US-58: a stored row with a term this build does not know is skipped and counted", async () => {
      await pool.query("ALTER TABLE core.reconciliation_run DROP CONSTRAINT reconciliation_known_terms");
      const id = uuidv7();
      await plant(pool, (c) =>
        c.query(
          `INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals)
           VALUES ($1, now(), false, '{FROM_THE_FUTURE}', '{}')`,
          [id],
        ),
      );
      const view = await adminReconciliation(pool, { authSessionId: admin.authSessionId, limit: 100 });
      expect(view.unreadable).toBe(1);
      expect(view.runs.length).toBeGreaterThan(0);
      expect(view.runs.some((r) => r.id === id)).toBe(false);
    });
  });
});

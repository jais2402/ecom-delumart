import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { user } from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase } from "./helpers";

/**
 * Review round 3 of the daily reconciliation, blocker 1 (migration 0134; docs/decisions.md #22): the check must scale with the
 * size of the books. The first version looked up each journal's record with a scalar subquery and ledger.grant_record had no
 * index on journal_id: 30,000 grant journals took 32 seconds, so a production database would have timed out every day.
 */
// The web server's statement timeout for the check is 50 s (SERVER_CONFIG.reconciliation); the check on this much data must
// stay well under a tenth of it. Measured here at about a second on a shared machine: 5 s leaves room for a slow CI worker
// and still fails by a wide margin for anything quadratic (which took 25 s at half the size).
const BUDGET_MS = 5_000;
const JOURNALS = 50_000;

describe("reconciliation scales with the books (migration 0134)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 4 });
    pool = db.pool;
    const u = await user(pool);
    await plant(pool, async (c) => {
      await c.query(
        `INSERT INTO ledger.journal (id, event_type, config_version)
         SELECT gen_random_uuid(), 'RELIEF_GRANT', (SELECT max(id) FROM core.config_version) FROM generate_series(1, $1)`,
        [JOURNALS],
      );
      await c.query(
        `INSERT INTO ledger.grant_record (id, user_id, journal_id, type, amount, utc_day)
         SELECT gen_random_uuid(), $1, j.id, 'PROMO', 1, NULL FROM ledger.journal j WHERE j.event_type = 'RELIEF_GRANT'`,
        [u.userId],
      );
      // each journal moves one paise from MINT to the user, so the postings are as numerous as a real history's
      await c.query(
        `INSERT INTO ledger.posting (journal_id, account_id, amount, memo)
         SELECT j.id, '00000000-0000-7000-8000-000000000001', -1, 'planted' FROM ledger.journal j WHERE j.event_type = 'RELIEF_GRANT'`,
      );
      await c.query(
        `INSERT INTO ledger.posting (journal_id, account_id, amount, memo)
         SELECT j.id, $1, 1, 'planted' FROM ledger.journal j WHERE j.event_type = 'RELIEF_GRANT'`,
        [u.ledgerAccountId],
      );
    });
    await pool.query("ANALYZE");
  }, 300_000);
  afterAll(async () => {
    await db.drop();
  });

  it("US-58: 50,000 journals, their records and 100,000 postings are checked well inside a tenth of the statement timeout", async () => {
    const t0 = Date.now();
    const { rows } = await pool.query<{ r: { totals: Record<string, unknown> } }>(
      "SELECT core.reconciliation_check() AS r",
    );
    const ms = Date.now() - t0;
    // it really read them: the planted journals are not clean (the wallet does not follow the postings), but they are counted
    expect(Number(rows[0]?.r.totals.walletMismatches)).toBeGreaterThanOrEqual(1);
    expect(ms, `the check took ${ms} ms`).toBeLessThan(BUDGET_MS);
  }, 120_000);

  it("the record lookups use the new index on grant_record(journal_id)", async () => {
    const { rows } = await pool.query<{ def: string }>(
      "SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'ledger' AND tablename = 'grant_record' AND indexname = 'grant_record_journal'",
    );
    expect(rows[0]?.def).toMatch(/\(journal_id\)/);
  });
});

import { createHash } from "node:crypto";
import { DomainError, RECONCILIATION_TERMS } from "@delulu/core";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { reconciliationStep } from "../src/jobs";
import { setSystemSwitch } from "../src/listing";
import { adminReconciliation } from "../src/reconciliation";
import {
  CRORE,
  checkout,
  LAKH,
  type ProductFixture,
  payFor,
  product,
  RUPEE,
  seller,
  standard,
  user,
} from "./checkout-fixtures";
import { createTestDatabase, plant, stateOf, type TestDatabase, type TestUser, uuidv7 } from "./helpers";
import { buyMembershipFor } from "./membership-fixtures";

/**
 * The daily reconciliation and the automatic purchase switch-off (migrations 0130 and 0131; execution plan step 10;
 * PRD R16 data operations; docs/decisions.md #22). Mismatches are planted as the database owner with triggers off
 * (helpers.plant): they are impossible through the application.
 */
const DAY_MS = 86_400_000;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? `unexpected: ${(e as Error).message}`}`;
  }
  return "ok";
}

describe("daily reconciliation (migrations 0130 and 0131)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let seed: ProductFixture; // ₹5,000 seed lamp

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 40 });
    pool = db.pool;
    admin = await user(pool);
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
    seed = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 5_000n * RUPEE });
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });
  afterEach(async () => {
    // every test leaves purchases on, as a Super Admin would after repairing the books
    await pool.query(
      "UPDATE core.system_switch SET enabled = true, updated_at = clock_timestamp() WHERE name = 'purchases'",
    );
  });

  // ------------------------------------------------------------------ helpers
  const step = () => reconciliationStep(pool);
  const purchasesOn = async (): Promise<boolean> =>
    (await pool.query<{ e: boolean }>("SELECT enabled AS e FROM core.system_switch WHERE name = 'purchases'"))
      .rows[0]?.e === true;
  const switchState = async (name: string): Promise<boolean> =>
    (await pool.query<{ e: boolean }>("SELECT enabled AS e FROM core.system_switch WHERE name = $1", [name]))
      .rows[0]?.e === true;
  const n = async (sql: string, params: unknown[] = []): Promise<number> =>
    Number((await pool.query<{ n: string }>(sql, params)).rows[0]?.n);
  const runCount = () => n("SELECT count(*) AS n FROM core.reconciliation_run");
  const offAudits = () =>
    n("SELECT count(*) AS n FROM audit.audit_log WHERE action = 'reconciliation.purchases_off'");
  const alerts = () => n("SELECT count(*) AS n FROM audit.outbox WHERE type = 'reconciliation_mismatch'");
  /** Lets the next run happen at once: the setting is 0 seconds from here on. */
  const everyCall = () =>
    pool.query(
      `INSERT INTO core.config_version (values, effective_from, note)
       SELECT values || '{"reconciliation_min_interval_seconds":"0"}'::jsonb, now() - interval '1 second', 'test: reconcile on every call'
         FROM core.config_version ORDER BY id DESC LIMIT 1`,
    );
  /** The books as the checks see them, straight from the database. */
  const check = async () =>
    (
      await pool.query<{ r: { ok: boolean; failingTerms: string[] } }>(
        "SELECT core.reconciliation_check() AS r",
      )
    ).rows[0]?.r ?? { ok: false, failingTerms: ["?"] };

  /** Plants a mismatch, runs `fn` while it is there, and always repairs it. */
  async function whilePlanted(
    plantSql: [string, unknown[]],
    repairSql: [string, unknown[]],
    fn: () => Promise<void>,
  ): Promise<void> {
    await plant(pool, (c) => c.query(plantSql[0], plantSql[1]));
    try {
      await fn();
    } finally {
      await plant(pool, (c) => c.query(repairSql[0], repairSql[1]));
    }
    expect((await check()).ok).toBe(true);
  }

  /** The reconciliation finds exactly `terms`, turns purchases off once, alerts once, and a second run adds nothing. */
  async function detectedAndSwitchedOffOnce(terms: string[]): Promise<void> {
    const runs0 = await runCount();
    const audits0 = await offAudits();
    const alerts0 = await alerts();
    expect(await purchasesOn()).toBe(true);
    const first = await step();
    expect(first.skipped).toBe(false);
    expect(first.ok).toBe(false);
    expect(first.failingTerms).toEqual(terms);
    expect(first.switchedOff).toBe(true);
    expect(await purchasesOn()).toBe(false);
    expect(await offAudits()).toBe(audits0 + 1);
    expect(await alerts()).toBe(alerts0 + 1);
    // the same problem again: recorded, but nothing is switched or audited or alerted a second time
    const second = await step();
    expect(second.ok).toBe(false);
    expect(second.failingTerms).toEqual(terms);
    expect(second.switchedOff).toBe(false);
    expect(await offAudits()).toBe(audits0 + 1);
    expect(await alerts()).toBe(alerts0 + 1);
    expect(await runCount()).toBe(runs0 + 2);
    expect(await purchasesOn()).toBe(false);
  }

  // ------------------------------------------------------------------ a clean history
  describe("a clean history reconciles", () => {
    it("US-58: after sign-ups, a purchase and a membership the run is ok, stores one record with totals, and touches nothing", async () => {
      const buyer = await user(pool);
      await payFor(pool, buyer, await checkout(pool, buyer, [seed], standard("SEED")));
      await buyMembershipFor(pool, await user(pool));
      expect(await purchasesOn()).toBe(true);
      const audits0 = await n("SELECT count(*) AS n FROM audit.audit_log");
      const r = await step();
      expect(r).toMatchObject({ skipped: false, ok: true, failingTerms: [], switchedOff: false });
      expect(await purchasesOn()).toBe(true);
      expect(await n("SELECT count(*) AS n FROM audit.audit_log")).toBe(audits0);
      expect(await alerts()).toBe(0);
      const { rows } = await pool.query<{
        ok: boolean;
        failing_terms: string[];
        totals: Record<string, unknown>;
        purchases_switched_off: boolean;
      }>("SELECT ok, failing_terms, totals, purchases_switched_off FROM core.reconciliation_run");
      expect(rows).toHaveLength(1);
      const run = rows[0];
      expect(run?.ok).toBe(true);
      expect(run?.failing_terms).toEqual([]);
      expect(run?.purchases_switched_off).toBe(false);
      for (const k of [
        "mintedPaise",
        "sunkPaise",
        "walletsPaise",
        "marketplaceFeesPaise",
        "deliveryFeesPaise",
        "seedProceedsPaise",
        "platformMintPaise",
        "membershipPricesPaise",
        "starterGrantsPaise",
        "reliefGrantsPaise",
        "unbalancedJournals",
        "walletMismatches",
        "stockMismatches",
        "paymentsWithoutOneOutcome",
      ])
        expect(run?.totals, k).toHaveProperty(k);
      expect(run?.totals.unbalancedJournals).toBe(0);
    });

    it("safe to run more often: while the last run is ok and younger than the interval, another call is skipped and stores nothing", async () => {
      const runs0 = await runCount();
      const again = await step();
      expect(again).toMatchObject({ skipped: true, ok: true });
      expect(await runCount()).toBe(runs0);
      await everyCall(); // from here every call checks again
      const forced = await step();
      expect(forced).toMatchObject({ skipped: false, ok: true });
      expect(await runCount()).toBe(runs0 + 1);
    });

    it("the term names the database knows are exactly the ones the console (packages/core) lists", async () => {
      const { rows } = await pool.query<{ t: string[] }>("SELECT core.reconciliation_term_names() AS t");
      expect(rows[0]?.t).toEqual(RECONCILIATION_TERMS.map((t) => t.name));
    });
  });

  // ------------------------------------------------------------------ planted mismatches
  describe("each kind of mismatch is found by name and switches purchases off exactly once", () => {
    it("US-58: a mis-sized journal (a posting changed by one paise) is JOURNALS_BALANCED and WALLETS_MATCH_POSTINGS", async () => {
      const buyer = await user(pool);
      await payFor(pool, buyer, await checkout(pool, buyer, [seed], standard("SEED")));
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id::text AS id FROM ledger.posting WHERE account_id = $1 ORDER BY id DESC LIMIT 1",
        [buyer.ledgerAccountId],
      );
      const id = rows[0]?.id ?? "";
      await whilePlanted(
        ["UPDATE ledger.posting SET amount = amount - 1 WHERE id = $1", [id]],
        ["UPDATE ledger.posting SET amount = amount + 1 WHERE id = $1", [id]],
        // the order's buyer debit no longer equals its total either (0132)
        () =>
          detectedAndSwitchedOffOnce([
            "JOURNALS_BALANCED",
            "WALLETS_MATCH_POSTINGS",
            "ORDERS_MATCH_POSTINGS",
          ]),
      );
    });

    it("US-42, US-58: a platform coupon purchase whose redemption record is missing is PLATFORM_MINT", async () => {
      const campaignId = uuidv7();
      const couponId = uuidv7();
      const code = `RECON${couponId
        .replaceAll("-", "")
        .slice(-8)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "X")}`;
      const from = new Date(Date.now() - DAY_MS).toISOString();
      const to = new Date(Date.now() + 30 * DAY_MS).toISOString();
      await pool.query(
        `INSERT INTO core.promo_campaign (id, name, budget_paise, spent_paise, status, starts_at, ends_at)
         VALUES ($1, 'Reconciliation test', $2, 0, 'ACTIVE', $3, $4)`,
        [campaignId, (100n * CRORE).toString(), from, to],
      );
      await pool.query(
        `INSERT INTO core.coupon (id, scope, campaign_id, code_normalised, code_generated, kind, value, min_spend_paise,
                                  starts_at, ends_at, is_public, status)
         VALUES ($1, 'PLATFORM', $2, $3, false, 'FLAT', $4, 0, $5, $6, true, 'ACTIVE')`,
        [couponId, campaignId, code, (10n * LAKH).toString(), from, to],
      );
      const buyer = await user(pool);
      const co = await checkout(pool, buyer, [seed], standard("SEED"), code);
      await payFor(pool, buyer, co);
      expect((await check()).ok).toBe(true);
      const { rows } = await pool.query("SELECT * FROM core.coupon_redemption WHERE coupon_id = $1", [
        couponId,
      ]);
      expect(rows).toHaveLength(1);
      const red = rows[0] as Record<string, unknown>;
      await plant(pool, (c) =>
        c.query("DELETE FROM core.coupon_redemption WHERE coupon_id = $1", [couponId]),
      );
      try {
        await detectedAndSwitchedOffOnce(["PLATFORM_MINT", "ORDER_PRICING"]);
      } finally {
        const cols = Object.keys(red);
        await plant(pool, (c) =>
          c.query(
            `INSERT INTO core.coupon_redemption (${cols.map((k) => `"${k}"`).join(", ")})
             VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
            cols.map((k) => red[k]),
          ),
        );
      }
      expect((await check()).ok).toBe(true);
    });

    it("US-40, US-58: a membership record priced differently from its journal is MEMBERSHIP_PRICES", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        () => detectedAndSwitchedOffOnce(["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"]),
      );
    });

    it("US-01, US-58: a starting-grant record sized differently from its journal is GRANTS", async () => {
      const u = await user(pool);
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM ledger.grant_record WHERE user_id = $1 AND type = 'STARTER'",
        [u.userId],
      );
      const gid = rows[0]?.id ?? "";
      await whilePlanted(
        ["UPDATE ledger.grant_record SET amount = amount + 1 WHERE id = $1", [gid]],
        ["UPDATE ledger.grant_record SET amount = amount - 1 WHERE id = $1", [gid]],
        () => detectedAndSwitchedOffOnce(["GRANTS", "JOURNAL_LEGS_MATCH_RECORDS"]),
      );
    });

    it("US-58: a stock count that disagrees with its units is STOCK_MATCHES_UNITS", async () => {
      const shop = await seller(pool);
      const stocked = await product(pool, {
        seller: shop,
        mode: "STANDARD_STOCKED",
        pricePaise: 1_000n * RUPEE,
        units: 3,
      });
      await whilePlanted(
        ["UPDATE core.product SET available_units = available_units + 1 WHERE id = $1", [stocked.id]],
        ["UPDATE core.product SET available_units = available_units - 1 WHERE id = $1", [stocked.id]],
        () => detectedAndSwitchedOffOnce(["STOCK_MATCHES_UNITS"]),
      );
    });

    it("US-58: the identity failing on its own (minted no longer equals wallets plus sink) is LEDGER_CONSERVED", async () => {
      const u = await user(pool);
      await whilePlanted(
        [
          "UPDATE ledger.wallet SET available_paise = available_paise + 1 WHERE account_id = $1",
          [u.ledgerAccountId],
        ],
        [
          "UPDATE ledger.wallet SET available_paise = available_paise - 1 WHERE account_id = $1",
          [u.ledgerAccountId],
        ],
        // the wallet also no longer equals its postings
        () => detectedAndSwitchedOffOnce(["WALLETS_MATCH_POSTINGS", "LEDGER_CONSERVED"]),
      );
    });

    it("US-58: a new problem after the first is alerted again (new terms), but the switch is already off and is not audited twice", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      const audits0 = await offAudits();
      const alerts0 = await alerts();
      await plant(pool, (c) =>
        c.query("UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]),
      );
      await plant(pool, (c) =>
        c.query(
          "UPDATE ledger.grant_record SET amount = amount + 1 WHERE user_id = $1 AND type = 'STARTER'",
          [u.userId],
        ),
      );
      try {
        expect((await step()).failingTerms).toEqual([
          "MEMBERSHIP_PRICES",
          "GRANTS",
          "JOURNAL_LEGS_MATCH_RECORDS",
        ]);
        expect(await offAudits()).toBe(audits0 + 1);
        expect(await alerts()).toBe(alerts0 + 1);
        // the grant record is repaired: the problem changes to one term, which is new news
        await plant(pool, (c) =>
          c.query(
            "UPDATE ledger.grant_record SET amount = amount - 1 WHERE user_id = $1 AND type = 'STARTER'",
            [u.userId],
          ),
        );
        expect((await step()).failingTerms).toEqual(["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"]);
        expect(await offAudits()).toBe(audits0 + 1);
        expect(await alerts()).toBe(alerts0 + 2);
        expect((await step()).failingTerms).toEqual(["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"]);
        expect(await alerts()).toBe(alerts0 + 2);
      } finally {
        await plant(pool, (c) =>
          c.query("UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]),
        );
      }
      expect((await check()).ok).toBe(true);
    });
  });

  // ------------------------------------------------------------------ what the switch-off may and may not do
  describe("the switch-off is narrow, audited and never turns anything on", () => {
    it("US-58: it is one SYSTEM audit row on the hash chain, naming the terms and the run, with no person", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          const r = await step();
          expect(r.switchedOff).toBe(true);
          const { rows } = await pool.query<{
            id: string;
            prev: Buffer | null;
            hash: Buffer;
            canonical: string;
            actor_id: string | null;
            actor_kind: string;
            target_type: string;
            target_id: string;
            reason: string;
            detail: { runId: string; terms: string[] };
          }>(
            `SELECT id::text, prev_hash AS prev, row_hash AS hash, actor_id, actor_kind, target_type, target_id, reason, detail,
                    jsonb_build_object('actor_id', actor_id, 'actor_kind', actor_kind, 'action', action,
                      'target_type', target_type, 'target_id', target_id, 'reason', reason, 'detail', detail,
                      'created_at', created_at)::text AS canonical
               FROM audit.audit_log WHERE action = 'reconciliation.purchases_off' ORDER BY id DESC LIMIT 1`,
          );
          const a = rows[0];
          expect(a?.actor_id).toBeNull();
          expect(a?.actor_kind).toBe("SYSTEM");
          expect(a?.target_type).toBe("system_switch");
          expect(a?.target_id).toBe("purchases");
          expect(a?.reason).toContain("MEMBERSHIP_PRICES");
          expect(a?.detail.terms).toEqual(["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"]);
          expect(a?.detail.runId).toBe(r.runId);
          // the row links to the one before it and its hash recomputes
          const expected = createHash("sha256")
            .update(Buffer.concat([a?.prev ?? Buffer.alloc(0), Buffer.from(a?.canonical ?? "", "utf8")]))
            .digest();
          expect(a?.hash.toString("hex")).toBe(expected.toString("hex"));
          const head = await pool.query<{ h: Buffer }>("SELECT row_hash AS h FROM audit.chain_head");
          expect(head.rows[0]?.h.toString("hex")).toBe(a?.hash.toString("hex"));
          // no person in what was written
          expect(JSON.stringify(a?.detail)).not.toContain(u.userId);
          expect(a?.reason).not.toContain(u.userId);
        },
      );
    });

    it("only `purchases` is touched: publication and the card switch stay as they were", async () => {
      const before = [
        await switchState("publication"),
        await switchState("payments_card"),
        await switchState("npc"),
      ];
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          await step();
          expect(await purchasesOn()).toBe(false);
          expect([
            await switchState("publication"),
            await switchState("payments_card"),
            await switchState("npc"),
          ]).toEqual(before);
        },
      );
    });

    it("a clean run never turns purchases back on: only the Super Admin does, through the existing switch command", async () => {
      await pool.query(
        "UPDATE core.system_switch SET enabled = false, updated_at = clock_timestamp() WHERE name = 'purchases'",
      );
      const r = await step();
      expect(r).toMatchObject({ ok: true, switchedOff: false });
      expect(await purchasesOn()).toBe(false);
      const back = await setSystemSwitch(pool, {
        authSessionId: admin.authSessionId,
        name: "purchases",
        enabled: true,
        reason: "The books were repaired and checked",
      });
      expect(back).toEqual({ name: "purchases", enabled: true });
      expect(await purchasesOn()).toBe(true);
    });

    it("turning purchases back on while the books are still wrong is checked by the next run: off again, audited again, alerted again", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      const audits0 = await offAudits();
      const alerts0 = await alerts();
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          expect((await step()).switchedOff).toBe(true);
          await setSystemSwitch(pool, {
            authSessionId: admin.authSessionId,
            name: "purchases",
            enabled: true,
            reason: "Trying purchases again too early",
          });
          expect(await purchasesOn()).toBe(true);
          expect((await step()).switchedOff).toBe(true);
          expect(await purchasesOn()).toBe(false);
          expect(await offAudits()).toBe(audits0 + 2);
          expect(await alerts()).toBe(alerts0 + 2);
        },
      );
    });

    it("the alert row holds ids, a time and term names only", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          const r = await step();
          const { rows } = await pool.query<{
            aggregate_id: string;
            payload: Record<string, unknown>;
            payload_version: number;
          }>(
            "SELECT aggregate_id, payload, payload_version FROM audit.outbox WHERE type = 'reconciliation_mismatch' ORDER BY id DESC LIMIT 1",
          );
          expect(rows[0]?.aggregate_id).toBe(r.runId);
          expect(Object.keys(rows[0]?.payload ?? {}).sort()).toEqual([
            "purchasesSwitchedOff",
            "ranAt",
            "runId",
            "terms",
          ]);
          expect(rows[0]?.payload.terms).toEqual(["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"]);
          expect(JSON.stringify(rows[0]?.payload)).not.toContain(u.userId);
        },
      );
    });
  });

  // ------------------------------------------------------------------ concurrency
  describe("concurrent runs", () => {
    const MEMBERSHIP_TERMS = "MEMBERSHIP_PRICES,JOURNAL_LEGS_MATCH_RECORDS";
    /** Ten runs at once on a broken book: overlapping ones are skipped without waiting; one switches off, audits, alerts. */
    async function tenAtOnceOnABrokenBook(expectRows: (stored: number) => void) {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      const runs0 = await runCount();
      const audits0 = await offAudits();
      const alerts0 = await alerts();
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          const results = await Promise.all(Array.from({ length: 10 }, () => step()));
          // a run that overlapped another was skipped, never failed; every other one found the mismatch by name
          for (const r of results) {
            if (r.overlapped) expect(r.skipped).toBe(true);
            else expect(r.failingTerms.join()).toBe(MEMBERSHIP_TERMS);
          }
          expect(results.filter((r) => r.switchedOff)).toHaveLength(1);
          expect(await purchasesOn()).toBe(false);
          expect(await offAudits()).toBe(audits0 + 1);
          expect(await alerts()).toBe(alerts0 + 1);
          expectRows((await runCount()) - runs0);
        },
      );
    }

    it("US-58: ten runs at once on a broken book (every run is stored): overlapping runs are skipped, one switch-off, one audit, one alert", async () => {
      await tenAtOnceOnABrokenBook((stored) => {
        expect(stored).toBeGreaterThanOrEqual(1);
        expect(stored).toBeLessThanOrEqual(10);
      });
    });

    it("US-58: ten runs at once on a broken book at the default interval store exactly one record", async () => {
      await pool.query(
        `INSERT INTO core.config_version (values, effective_from, note)
         SELECT values || '{"reconciliation_min_interval_seconds":"3600"}'::jsonb, now() - interval '1 second', 'test: default interval'
           FROM core.config_version ORDER BY id DESC LIMIT 1`,
      );
      try {
        await tenAtOnceOnABrokenBook((stored) => expect(stored).toBe(1));
      } finally {
        await everyCall();
      }
    });

    it("US-58: ten clean runs at once while the interval is long store one record (the others are skipped)", async () => {
      // a new database state for the interval: one hour again
      await pool.query(
        `INSERT INTO core.config_version (values, effective_from, note)
         SELECT values || '{"reconciliation_min_interval_seconds":"3600"}'::jsonb, now() - interval '1 second', 'test: hourly'
           FROM core.config_version ORDER BY id DESC LIMIT 1`,
      );
      const runs0 = await runCount();
      const results = await Promise.all(Array.from({ length: 10 }, () => step()));
      expect(results.every((r) => r.ok)).toBe(true);
      const stored = results.filter((r) => !r.skipped).length;
      expect(stored).toBeLessThanOrEqual(1);
      expect(await runCount()).toBe(runs0 + stored);
      await everyCall();
    });

    it("US-03, US-58: purchases committing while runs execute never cause a false mismatch (one snapshot per check)", async () => {
      const buyers = await Promise.all(Array.from({ length: 6 }, () => user(pool)));
      // a seed product can be bought once per player: a fresh one for each purchase
      const lamps = await Promise.all(
        Array.from({ length: 18 }, () =>
          product(pool, { mode: "UNLIMITED_SEED", pricePaise: 5_000n * RUPEE }),
        ),
      );
      let stop = false;
      const outcomes: boolean[] = [];
      const reconciler = (async () => {
        while (!stop) {
          const r = await step();
          if (!r.skipped) outcomes.push(r.ok);
        }
      })();
      try {
        for (let round = 0; round < 3; round++) {
          await Promise.all(
            buyers.map(async (b, i) => {
              const lamp = lamps[round * 6 + i] ?? seed;
              await payFor(pool, b, await checkout(pool, b, [lamp], standard("SEED")));
            }),
          );
          await Promise.all(buyers.slice(0, 2).map((b) => buyMembershipFor(pool, b).catch(() => undefined)));
        }
      } finally {
        stop = true;
        await reconciler;
      }
      expect(outcomes.length).toBeGreaterThan(3);
      expect(outcomes.every(Boolean)).toBe(true);
      expect(await purchasesOn()).toBe(true);
    }, 120_000);
  });

  // ------------------------------------------------------------------ privileges and the history
  describe("least privilege and an append-only history", () => {
    it("app_jobs runs the step; no other application role can; nobody can run the helpers directly", async () => {
      const web = { role: "app_web", userId: admin.userId };
      expect(await stateOf(pool, "SELECT core.reconciliation_begin()", [], { role: "app_jobs" })).toBe(
        "no error",
      );
      for (const role of ["app_web", "app_pay", "npc_worker", "research_ro", "anon", "authenticated"]) {
        for (const sql of [
          "SELECT core.reconciliation_begin()",
          "SELECT core.reconciliation_step(gen_random_uuid())",
          "SELECT core.reconciliation_failed(gen_random_uuid(), 'ERROR')",
          "SELECT core.reconciliation_stale_check()",
        ]) {
          expect(await stateOf(pool, sql, [], { role }), `${role}: ${sql}`).toBe("42501");
        }
      }
      for (const role of ["app_jobs", "app_web", "app_pay"]) {
        for (const sql of [
          "SELECT core.reconciliation_check()",
          "SELECT core.purchases_switch_off(gen_random_uuid(), ARRAY['GRANTS'])",
          "SELECT core.reconciliation_identity()",
          "SELECT core.purchases_switch_view()",
          "SELECT core.reconciliation_register_failure(gen_random_uuid(), 'ERROR')",
          "SELECT core.reconciliation_status()",
        ]) {
          expect(await stateOf(pool, sql, [], role === "app_web" ? web : { role }), `${role}: ${sql}`).toBe(
            "42501",
          );
        }
      }
    });

    it("no application role can read or write the history", async () => {
      for (const role of ["app_jobs", "app_web", "app_pay", "npc_worker", "research_ro"]) {
        for (const sql of [
          "SELECT * FROM core.reconciliation_run",
          "INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals) VALUES (gen_random_uuid(), now(), true, '{}', '{}')",
          "UPDATE core.reconciliation_run SET ok = true",
          "DELETE FROM core.reconciliation_run",
        ]) {
          expect(await stateOf(pool, sql, [], { role }), `${role}: ${sql}`).toBe("42501");
        }
      }
    });

    it("the history is append-only even for the owner, and a record cannot contradict itself", async () => {
      await step();
      const bad = async (sql: string) => stateOf(pool, sql, []);
      expect(await bad("UPDATE core.reconciliation_run SET ok = ok")).toBe("42501");
      expect(await bad("DELETE FROM core.reconciliation_run")).toBe("42501");
      expect(await bad("TRUNCATE core.reconciliation_run")).toBe("42501");
      for (const [sql, label] of [
        [
          "INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals) VALUES (gen_random_uuid(), now(), true, '{GRANTS}', '{}')",
          "ok with a failing term",
        ],
        [
          "INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals) VALUES (gen_random_uuid(), now(), false, '{}', '{}')",
          "not ok with none",
        ],
        [
          "INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals) VALUES (gen_random_uuid(), now(), false, '{MADE_UP}', '{}')",
          "an unknown term",
        ],
        [
          "INSERT INTO core.reconciliation_run (id, ran_at, ok, failing_terms, totals, purchases_switched_off, switch_off_at) VALUES (gen_random_uuid(), now(), true, '{}', '{}', true, now())",
          "a clean run that switched purchases off",
        ],
      ] as const) {
        expect(await bad(sql), label).toBe("23514");
      }
    });

    it("the run table has row-level security", async () => {
      const { rows } = await pool.query<{ rls: boolean }>(
        "SELECT relrowsecurity AS rls FROM pg_class WHERE oid = 'core.reconciliation_run'::regclass",
      );
      expect(rows[0]?.rls).toBe(true);
    });
  });

  // ------------------------------------------------------------------ the console reads
  describe("the Super Admin sees the history (R16 data operations)", () => {
    it("US-58: adminReconciliation lists the most recent runs newest first, with totals and failing term names", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      await step();
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          await step();
          const view = await adminReconciliation(pool, { authSessionId: admin.authSessionId, limit: 5 });
          expect(view.runs.length).toBeLessThanOrEqual(5);
          const [latest, ...rest] = view.runs;
          expect(latest?.ok).toBe(false);
          expect(latest?.failingTerms).toEqual(["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"]);
          expect(typeof latest?.totals.mintedPaise).toBe("bigint");
          // the run that found it switched purchases off
          expect(latest?.switchedOff).toBe(true);
          expect(view.runs.filter((r) => r.switchedOff)).toHaveLength(1);
          expect(rest.some((r) => r.ok)).toBe(true);
          const times = view.runs.map((r) => Date.parse(r.ranAt));
          expect([...times].sort((a, b) => b - a)).toEqual(times);
          expect(view.purchases).toMatchObject({ enabled: false, offByReconciliation: true });
          // turning purchases back on by hand clears "because of reconciliation"
          await setSystemSwitch(pool, {
            authSessionId: admin.authSessionId,
            name: "purchases",
            enabled: true,
            reason: "Checked the books by hand",
          });
          expect(
            (await adminReconciliation(pool, { authSessionId: admin.authSessionId })).purchases,
          ).toMatchObject({ enabled: true, offByReconciliation: false });
          // and a person switching purchases off later is not "because of reconciliation"
          await setSystemSwitch(pool, {
            authSessionId: admin.authSessionId,
            name: "purchases",
            enabled: false,
            reason: "Pausing purchases for a rehearsal",
          });
          expect(
            (await adminReconciliation(pool, { authSessionId: admin.authSessionId })).purchases,
          ).toMatchObject({ enabled: false, offByReconciliation: false });
        },
      );
    });

    it("anyone but the Super Admin is refused before anything is read; the limit is clamped", async () => {
      const player = await user(pool);
      expect(await codeOf(adminReconciliation(pool, { authSessionId: player.authSessionId }))).toBe(
        "FORBIDDEN",
      );
      const view = await adminReconciliation(pool, { authSessionId: admin.authSessionId, limit: 100_000 });
      expect(view.runs.length).toBeLessThanOrEqual(100);
    });

    it("the health answer carries the last run's time and status; the status answer carries the purchases switch", async () => {
      const u = await user(pool);
      await buyMembershipFor(pool, u);
      const asAdmin = (sql: string) =>
        pool.connect().then(async (c) => {
          try {
            await c.query("BEGIN");
            await c.query("SELECT set_config('app.session_id', $1, true)", [admin.authSessionId]);
            await c.query("SET LOCAL ROLE app_web");
            const { rows } = await c.query<{ r: Record<string, unknown> }>(sql);
            return rows[0]?.r ?? {};
          } finally {
            await c.query("ROLLBACK").catch(() => undefined);
            c.release();
          }
        });
      await step();
      const ok = (await asAdmin("SELECT core.admin_health() AS r")).reconciliation as Record<string, unknown>;
      expect(ok.status).toBe("ok");
      expect(ok.failingTerms).toEqual([]);
      expect(ok.lastRunAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      await whilePlanted(
        ["UPDATE core.membership SET price_paise = price_paise + 1 WHERE user_id = $1", [u.userId]],
        ["UPDATE core.membership SET price_paise = price_paise - 1 WHERE user_id = $1", [u.userId]],
        async () => {
          await step();
          const bad = (await asAdmin("SELECT core.admin_health() AS r")).reconciliation as Record<
            string,
            unknown
          >;
          expect(bad).toMatchObject({
            status: "mismatch",
            failingTerms: ["MEMBERSHIP_PRICES", "JOURNAL_LEGS_MATCH_RECORDS"],
            purchasesEnabled: false,
          });
          const status = await asAdmin("SELECT core.admin_status() AS r");
          expect(status.purchases).toMatchObject({ enabled: false, offByReconciliation: true });
        },
      );
    });
  });

  it("a database that has never run shows an empty history and purchases on", async () => {
    const fresh = await createTestDatabase({ poolSize: 4 });
    try {
      const a = await user(fresh.pool);
      await fresh.pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [a.userId]);
      const view = await adminReconciliation(fresh.pool, { authSessionId: a.authSessionId });
      expect(view.runs).toEqual([]);
      expect(view.purchases.enabled).toBe(true);
    } finally {
      await fresh.drop();
    }
  });
});

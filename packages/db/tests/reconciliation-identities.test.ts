import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPaymentAttempt } from "../src/checkout";
import { companyQuote, registerCompany } from "../src/company";
import {
  CRORE,
  checkout,
  LAKH,
  type ProductFixture,
  payFor,
  product,
  RUPEE,
  type Seller,
  seller,
  standard,
  user,
} from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase, type TestUser, uuidv7 } from "./helpers";
import { buyMembershipFor } from "./membership-fixtures";
import { passQuiz, spendTo } from "./selling-fixtures";

/**
 * Review round 1 of the daily reconciliation, majors 1 and 2 (migration 0132; docs/decisions.md #22): the identities
 * the first version missed. Each planted case was reproduced as a false negative (ok = true) before the fix and must now
 * fail by name. Plants are written as the database owner with triggers off (helpers.plant): impossible through the app.
 */
const MINT = "00000000-0000-7000-8000-000000000001";
const SINK = "00000000-0000-7000-8000-000000000002";

describe("reconciliation identities (migration 0132)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let shop: Seller;
  let stocked: ProductFixture;
  let exclusive: ProductFixture;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 20 });
    pool = db.pool;
    shop = await seller(pool);
    stocked = await product(pool, {
      seller: shop,
      mode: "STANDARD_STOCKED",
      pricePaise: 2_000n * RUPEE,
      units: 12,
    });
    exclusive = await product(pool, {
      seller: shop,
      mode: "EXCLUSIVE",
      pricePaise: 3_000n * RUPEE,
      units: 8,
    });
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });

  const terms = async (): Promise<string[]> =>
    (await pool.query<{ t: string[] }>("SELECT core.reconciliation_check() -> 'failingTerms' AS t")).rows[0]
      ?.t ?? ["?"];

  type Stmt = [string, unknown[]];
  const run = (stmts: Stmt[]) =>
    plant(pool, async (c) => {
      for (const [sql, params] of stmts) await c.query(sql, params);
    });

  /** Plants, shows the failing terms, always repairs, and shows the books are clean again. */
  async function planted(plants: Stmt[], repairs: Stmt[], expected: string[] | { contains: string }) {
    await run(plants);
    let got: string[];
    try {
      got = await terms();
    } finally {
      await run(repairs);
    }
    if ("contains" in expected) expect(got).toContain(expected.contains);
    else expect(got).toEqual(expected);
    expect(await terms()).toEqual([]);
  }

  const wallet = (account: string, delta: number): Stmt => [
    "UPDATE ledger.wallet SET available_paise = available_paise + $2 WHERE account_id = $1",
    [account, delta],
  ];

  /** A genuine purchase of one of `shop`'s stocked pieces by a fresh buyer. */
  async function purchase(p: ProductFixture = stocked) {
    const buyer = await user(pool);
    const receipt = await payFor(pool, buyer, await checkout(pool, buyer, [p], standard(shop)));
    const { rows } = await pool.query<{ so: string; net: string; journal: string; total: string }>(
      `SELECT so.id AS so, so.net_paise::text AS net, g.journal_id AS journal, g.total_paise::text AS total
         FROM core.seller_order so JOIN core.order_group g ON g.id = so.order_group_id WHERE g.id = $1`,
      [receipt.orderGroupId],
    );
    const r = rows[0];
    if (!r) throw new Error("no seller order");
    return {
      buyer,
      so: r.so,
      net: Number(r.net),
      journal: r.journal,
      total: Number(r.total),
      group: receipt.orderGroupId,
    };
  }

  /** A journal of `event` that moves `amount` paise from `from` to `to`, wallets following, written as a planted fault. */
  function fabricated(event: string, from: string, to: string, amount: number, id = uuidv7()) {
    const plants: Stmt[] = [
      [
        "INSERT INTO ledger.journal (id, event_type, config_version) VALUES ($1, $2, (SELECT max(id) FROM core.config_version))",
        [id, event],
      ],
      [
        "INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES ($1, $2, $3, 'planted')",
        [id, from, -amount],
      ],
      [
        "INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES ($1, $2, $3, 'planted')",
        [id, to, amount],
      ],
    ];
    const repairs: Stmt[] = [
      ["DELETE FROM ledger.posting WHERE journal_id = $1", [id]],
      ["DELETE FROM ledger.journal WHERE id = $1", [id]],
    ];
    if (from !== MINT && from !== SINK) {
      plants.push(wallet(from, -amount));
      repairs.push(wallet(from, amount));
    }
    if (to !== MINT && to !== SINK) {
      plants.push(wallet(to, amount));
      repairs.push(wallet(to, -amount));
    }
    return { id, plants, repairs };
  }

  it("control: genuine stocked, exclusive, seed-free and membership activity reconciles clean", async () => {
    await purchase(stocked);
    await purchase(exclusive);
    await buyMembershipFor(pool, await user(pool));
    expect(await terms()).toEqual([]);
  });

  it("control: real company registrations (paid in full, sponsored in part, fully sponsored) reconcile clean", async () => {
    const register = async (u: TestUser) => {
      const handle = `lamps-${Array.from(randomBytes(10), (b) => "bcdfghjkqvwxz"[b % 13]).join("")}`;
      const q = await companyQuote(pool, {
        authSessionId: u.authSessionId,
        handle,
        displayName: "Moon Lamps",
        description: "Lamps that are mostly moon.",
      });
      const a = await createPaymentAttempt(pool, {
        authSessionId: u.authSessionId,
        sessionId: q.sessionId,
        method: "BALANCE",
      });
      return registerCompany(pool, {
        authSessionId: u.authSessionId,
        sessionId: q.sessionId,
        attemptId: a.attemptId,
        idempotencyKey: `k-${uuidv7()}`,
      });
    };
    for (const balance of [90n * LAKH, 2n * LAKH, 0n]) {
      const u = await user(pool);
      await spendTo(pool, u, balance);
      await passQuiz(pool, u);
      await register(u);
    }
    expect(await terms()).toEqual([]);
    const { rows } = await pool.query<{ fee: string; spons: string }>(
      "SELECT SUM(fee_paise)::text AS fee, SUM(sponsorship_paise)::text AS spons FROM core.company_registration",
    );
    expect(BigInt(rows[0]?.spons ?? "0") > 0n).toBe(true);
    expect(BigInt(rows[0]?.fee ?? "0") > 0n).toBe(true);
  });

  it("control: a platform coupon purchase reconciles clean", async () => {
    const campaignId = uuidv7();
    const couponId = uuidv7();
    const code = `IDENT${couponId
      .replaceAll("-", "")
      .slice(-8)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "X")}`;
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 30 * 86_400_000).toISOString();
    await pool.query(
      `INSERT INTO core.promo_campaign (id, name, budget_paise, spent_paise, status, starts_at, ends_at)
       VALUES ($1, 'Identity control', $2, 0, 'ACTIVE', $3, $4)`,
      [campaignId, (100n * CRORE).toString(), from, to],
    );
    await pool.query(
      `INSERT INTO core.coupon (id, scope, campaign_id, code_normalised, code_generated, kind, value, min_spend_paise,
                                starts_at, ends_at, is_public, status)
       VALUES ($1, 'PLATFORM', $2, $3, false, 'FLAT', $4, 0, $5, $6, true, 'ACTIVE')`,
      [couponId, campaignId, code, (10n * LAKH).toString(), from, to],
    );
    const buyer = await user(pool);
    await payFor(pool, buyer, await checkout(pool, buyer, [stocked], standard(shop), code));
    expect(await terms()).toEqual([]);
  });

  describe("major 1: money that the old identities could not see", () => {
    it("US-58: a fabricated MINT under COMPANY_REGISTRATION with a matching wallet credit is COMPANY_REGISTRATION_RECORDS", async () => {
      const u = await user(pool);
      const f = fabricated("COMPANY_REGISTRATION", MINT, u.ledgerAccountId, 5_000);
      await planted(f.plants, f.repairs, [
        "COMPANY_REGISTRATION_RECORDS",
        "JOURNALS_HAVE_ONE_RECORD",
        "JOURNAL_LEGS_MATCH_RECORDS",
      ]);
    });

    for (const event of ["COMPENSATION", "REVERSAL", "ACCOUNT_RETIREMENT"] as const) {
      it(`US-58: a fabricated MINT under ${event} with a matching wallet credit is UNBACKED_EVENTS`, async () => {
        const u = await user(pool);
        const f = fabricated(event, MINT, u.ledgerAccountId, 5_000);
        await planted(f.plants, f.repairs, ["UNBACKED_EVENTS"]);
      });
    }

    it("US-58: a SINK posting under a grant, and a user-to-user COMPENSATION, are UNBACKED_EVENTS", async () => {
      const u = await user(pool);
      const v = await user(pool);
      const sinkGrant = fabricated("RELIEF_GRANT", u.ledgerAccountId, SINK, 100);
      await planted(sinkGrant.plants, sinkGrant.repairs, { contains: "UNBACKED_EVENTS" });
      const quiet = fabricated("COMPENSATION", u.ledgerAccountId, v.ledgerAccountId, 100);
      await planted(quiet.plants, quiet.repairs, ["UNBACKED_EVENTS"]);
    });

    it("a COMPENSATION journal that an audit row names is accepted (a person decided it)", async () => {
      const u = await user(pool);
      const f = fabricated("COMPENSATION", MINT, u.ledgerAccountId, 5_000);
      await run([
        ...f.plants,
        [
          "SELECT audit.append_chained(NULL, 'SYSTEM', 'compensation.test', 'journal', $1::text, 'a compensation decided by a person', '{}'::jsonb)",
          [f.id],
        ],
      ]);
      try {
        // the mint is not explained by any record table, but the journal names an audit row: only the identities of
        // the event types that DO have record tables apply
        expect(await terms()).toEqual([]);
      } finally {
        await run(f.repairs);
      }
    });

    it("US-58: a PURCHASE seller credit redirected to a third user is ORDERS_MATCH_POSTINGS", async () => {
      const p = await purchase();
      const third = await user(pool);
      await planted(
        [
          [
            "UPDATE ledger.posting SET account_id = $2 WHERE seller_order_id = $1",
            [p.so, third.ledgerAccountId],
          ],
          wallet(shop.owner.ledgerAccountId, -p.net),
          wallet(third.ledgerAccountId, p.net),
        ],
        [
          [
            "UPDATE ledger.posting SET account_id = $2 WHERE seller_order_id = $1",
            [p.so, shop.owner.ledgerAccountId],
          ],
          wallet(shop.owner.ledgerAccountId, p.net),
          wallet(third.ledgerAccountId, -p.net),
        ],
        ["ORDERS_MATCH_POSTINGS"],
      );
    });

    it("US-58: the buyer's debit and the seller's credit both shaved by one paise is ORDERS_MATCH_POSTINGS", async () => {
      const p = await purchase();
      await planted(
        [
          [
            "UPDATE ledger.posting SET amount = amount + 1 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, p.buyer.ledgerAccountId],
          ],
          ["UPDATE ledger.posting SET amount = amount - 1 WHERE seller_order_id = $1", [p.so]],
          wallet(p.buyer.ledgerAccountId, 1),
          wallet(shop.owner.ledgerAccountId, -1),
        ],
        [
          [
            "UPDATE ledger.posting SET amount = amount - 1 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, p.buyer.ledgerAccountId],
          ],
          ["UPDATE ledger.posting SET amount = amount + 1 WHERE seller_order_id = $1", [p.so]],
          wallet(p.buyer.ledgerAccountId, -1),
          wallet(shop.owner.ledgerAccountId, 1),
        ],
        ["ORDERS_MATCH_POSTINGS"],
      );
    });

    it("US-58: a PURCHASE journal user-to-user, with no order group and no sink, is PURCHASE_JOURNALS_HAVE_ORDERS", async () => {
      const a = await user(pool);
      const b = await user(pool);
      const f = fabricated("PURCHASE", a.ledgerAccountId, b.ledgerAccountId, 100);
      await planted(f.plants, f.repairs, ["JOURNALS_HAVE_ONE_RECORD", "PURCHASE_JOURNALS_HAVE_ORDERS"]);
    });

    it("US-58: the seller credit missing from an order, with the wallet following, is ORDERS_MATCH_POSTINGS", async () => {
      const p = await purchase();
      await planted(
        [
          ["UPDATE ledger.posting SET amount = amount - 100 WHERE seller_order_id = $1", [p.so]],
          [
            "UPDATE ledger.posting SET amount = amount + 100 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, SINK],
          ],
          wallet(shop.owner.ledgerAccountId, -100),
        ],
        [
          ["UPDATE ledger.posting SET amount = amount + 100 WHERE seller_order_id = $1", [p.so]],
          [
            "UPDATE ledger.posting SET amount = amount - 100 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, SINK],
          ],
          wallet(shop.owner.ledgerAccountId, 100),
        ],
        { contains: "ORDERS_MATCH_POSTINGS" },
      );
    });
  });

  describe("major 2: LLD 5.9 items 4 and 5", () => {
    it("US-30, US-58: an AVAILABLE unit flipped to ISSUED with the counters adjusted is ISSUED_UNITS_MATCH_ORDERS", async () => {
      const { rows } = await pool.query<{ id: string; warehouse_id: string }>(
        "SELECT id, warehouse_id FROM core.inventory_unit WHERE product_id = $1 AND state = 'AVAILABLE' LIMIT 1",
        [stocked.id],
      );
      const unit = rows[0];
      if (!unit) throw new Error("no available unit");
      await planted(
        [
          ["UPDATE core.inventory_unit SET state = 'ISSUED' WHERE id = $1", [unit.id]],
          ["UPDATE core.product SET available_units = available_units - 1 WHERE id = $1", [stocked.id]],
          ["UPDATE core.warehouse SET used = used - 1 WHERE id = $1", [unit.warehouse_id]],
        ],
        [
          ["UPDATE core.inventory_unit SET state = 'AVAILABLE' WHERE id = $1", [unit.id]],
          ["UPDATE core.product SET available_units = available_units + 1 WHERE id = $1", [stocked.id]],
          ["UPDATE core.warehouse SET used = used + 1 WHERE id = $1", [unit.warehouse_id]],
        ],
        ["ISSUED_UNITS_MATCH_ORDERS"],
      );
    });

    it("US-58: an issued unit whose order line is gone, and an order line whose unit is back on the shelf, are ISSUED_UNITS_MATCH_ORDERS", async () => {
      const p = await purchase(exclusive);
      const { rows } = await pool.query<{ unit: string; line: string; wh: string }>(
        `SELECT u.id AS unit, ol.id AS line, u.warehouse_id AS wh
           FROM core.order_line ol JOIN core.inventory_unit u ON u.id = ol.inventory_unit_id
          WHERE ol.seller_order_id = $1`,
        [p.so],
      );
      const r = rows[0];
      if (!r) throw new Error("no unit on the order line");
      await planted(
        [
          [
            "UPDATE core.inventory_unit SET state = 'AVAILABLE', order_line_id = NULL WHERE id = $1",
            [r.unit],
          ],
          ["UPDATE core.product SET available_units = available_units + 1 WHERE id = $1", [exclusive.id]],
          ["UPDATE core.warehouse SET used = used + 1 WHERE id = $1", [r.wh]],
        ],
        [
          [
            "UPDATE core.inventory_unit SET state = 'ISSUED', order_line_id = $2 WHERE id = $1",
            [r.unit, r.line],
          ],
          ["UPDATE core.product SET available_units = available_units - 1 WHERE id = $1", [exclusive.id]],
          ["UPDATE core.warehouse SET used = used - 1 WHERE id = $1", [r.wh]],
        ],
        ["ISSUED_UNITS_MATCH_ORDERS"],
      );
    });

    it("US-30, US-58: an exclusive edition with a unit missing (counters adjusted) is EDITION_SUPPLY", async () => {
      const { rows } = await pool.query<{ id: string; warehouse_id: string; serial: number }>(
        "SELECT id, warehouse_id, serial FROM core.inventory_unit WHERE product_id = $1 AND state = 'AVAILABLE' ORDER BY serial DESC LIMIT 1",
        [exclusive.id],
      );
      const unit = rows[0];
      if (!unit) throw new Error("no available unit");
      await planted(
        [
          ["DELETE FROM core.inventory_unit WHERE id = $1", [unit.id]],
          ["UPDATE core.product SET available_units = available_units - 1 WHERE id = $1", [exclusive.id]],
          ["UPDATE core.warehouse SET used = used - 1 WHERE id = $1", [unit.warehouse_id]],
        ],
        [
          [
            "INSERT INTO core.inventory_unit (id, product_id, warehouse_id, serial, state) VALUES ($1, $2, $3, $4, 'AVAILABLE')",
            [unit.id, exclusive.id, unit.warehouse_id, unit.serial],
          ],
          ["UPDATE core.product SET available_units = available_units + 1 WHERE id = $1", [exclusive.id]],
          ["UPDATE core.warehouse SET used = used + 1 WHERE id = $1", [unit.warehouse_id]],
        ],
        ["EDITION_SUPPLY"],
      );
    });

    it("US-58: a successful payment whose journal is of the wrong kind is ONE_JOURNAL_PER_PAYMENT", async () => {
      const u = await user(pool);
      const receipt = await buyMembershipFor(pool, u);
      const { rows } = await pool.query<{ journal_id: string }>(
        "SELECT journal_id FROM core.membership WHERE id = $1",
        [receipt.membershipId],
      );
      const j = rows[0]?.journal_id ?? "";
      await planted(
        [["UPDATE ledger.journal SET event_type = 'COMPENSATION' WHERE id = $1", [j]]],
        [["UPDATE ledger.journal SET event_type = 'MEMBERSHIP' WHERE id = $1", [j]]],
        { contains: "ONE_JOURNAL_PER_PAYMENT" },
      );
    });

    it("US-58: a successful payment with no journal at all is ONE_JOURNAL_PER_PAYMENT", async () => {
      const p = await purchase();
      const { rows } = await pool.query<{ attempt: string }>(
        "SELECT payment_attempt_id AS attempt FROM core.order_group WHERE id = $1",
        [p.group],
      );
      expect(rows[0]?.attempt).toBeTruthy();
      await planted(
        [["UPDATE core.order_group SET journal_id = $2 WHERE id = $1", [p.group, uuidv7()]]],
        [["UPDATE core.order_group SET journal_id = $2 WHERE id = $1", [p.group, p.journal]]],
        { contains: "ONE_JOURNAL_PER_PAYMENT" },
      );
    });
  });

  it("the books were left clean by every planted case in this file", async () => {
    expect(await terms()).toEqual([]);
  });
});

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CRORE,
  checkout,
  LAKH,
  merchantCoupon,
  type ProductFixture,
  payFor,
  product,
  RUPEE,
  type Seller,
  seller,
  standard,
  user,
} from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase, uuidv7 } from "./helpers";
import { buyMembershipFor } from "./membership-fixtures";

/**
 * Review round 2 of the daily reconciliation (migration 0133; docs/decisions.md #22), majors 1 and 2 and minors 8 and 9.
 * The first four cases are the reviewer's own false negatives (every one returned ok = true before the fix). Plants are
 * written as the database owner with triggers off (helpers.plant): impossible through the application.
 */
const SINK = "00000000-0000-7000-8000-000000000002";

describe("reconciliation: the people inside record-backed journals, and the arithmetic of orders (0133)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let shop: Seller;
  let stocked: ProductFixture;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 20 });
    pool = db.pool;
    shop = await seller(pool);
    stocked = await product(pool, {
      seller: shop,
      mode: "STANDARD_STOCKED",
      pricePaise: 2_000n * RUPEE,
      units: 30,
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

  async function purchase() {
    const buyer = await user(pool);
    const receipt = await payFor(pool, buyer, await checkout(pool, buyer, [stocked], standard(shop)));
    const { rows } = await pool.query<{ so: string; net: string; journal: string }>(
      `SELECT so.id AS so, so.net_paise::text AS net, g.journal_id AS journal
         FROM core.seller_order so JOIN core.order_group g ON g.id = so.order_group_id WHERE g.id = $1`,
      [receipt.orderGroupId],
    );
    const r = rows[0];
    if (!r) throw new Error("no seller order");
    return { buyer, so: r.so, net: Number(r.net), journal: r.journal, group: receipt.orderGroupId };
  }

  it("control: genuine purchases, memberships and grants reconcile clean", async () => {
    await purchase();
    await buyMembershipFor(pool, await user(pool));
    expect(await terms()).toEqual([]);
  });

  describe("major 1: USER legs inside record-backed journals", () => {
    it("US-58: extra victim and thief postings inside a genuine PURCHASE journal are JOURNAL_LEGS_MATCH_RECORDS", async () => {
      const p = await purchase();
      const victim = await user(pool);
      const thief = await user(pool);
      await planted(
        [
          [
            "INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES ($1, $2, -500000, 'x'), ($1, $3, 500000, 'x')",
            [p.journal, victim.ledgerAccountId, thief.ledgerAccountId],
          ],
          wallet(victim.ledgerAccountId, -500000),
          wallet(thief.ledgerAccountId, 500000),
        ],
        [
          [
            "DELETE FROM ledger.posting WHERE journal_id = $1 AND account_id IN ($2, $3)",
            [p.journal, victim.ledgerAccountId, thief.ledgerAccountId],
          ],
          wallet(victim.ledgerAccountId, 500000),
          wallet(thief.ledgerAccountId, -500000),
        ],
        ["JOURNAL_LEGS_MATCH_RECORDS"],
      );
    });

    it("US-58: a STARTER_GRANT journal moving money user to user, with no MINT and no record, has no record and wrong legs", async () => {
      const a = await user(pool);
      const b = await user(pool);
      const id = uuidv7();
      await planted(
        [
          [
            "INSERT INTO ledger.journal (id, event_type, config_version) VALUES ($1, 'STARTER_GRANT', (SELECT max(id) FROM core.config_version))",
            [id],
          ],
          [
            "INSERT INTO ledger.posting (journal_id, account_id, amount, memo) VALUES ($1, $2, -700000, 'x'), ($1, $3, 700000, 'x')",
            [id, a.ledgerAccountId, b.ledgerAccountId],
          ],
          wallet(a.ledgerAccountId, -700000),
          wallet(b.ledgerAccountId, 700000),
        ],
        [
          ["DELETE FROM ledger.posting WHERE journal_id = $1", [id]],
          ["DELETE FROM ledger.journal WHERE id = $1", [id]],
          wallet(a.ledgerAccountId, 700000),
          wallet(b.ledgerAccountId, -700000),
        ],
        ["JOURNALS_HAVE_ONE_RECORD", "JOURNAL_LEGS_MATCH_RECORDS"],
      );
    });

    it("US-40, US-58: a membership debit moved to another user than the member is JOURNAL_LEGS_MATCH_RECORDS", async () => {
      const member = await user(pool);
      const other = await user(pool);
      await buyMembershipFor(pool, member);
      const { rows } = await pool.query<{ journal_id: string; p: string }>(
        "SELECT journal_id, price_paise::text AS p FROM core.membership WHERE user_id = $1",
        [member.userId],
      );
      const j = rows[0]?.journal_id ?? "";
      const price = Number(rows[0]?.p);
      await planted(
        [
          [
            "UPDATE ledger.posting SET account_id = $2 WHERE journal_id = $1 AND account_id = $3",
            [j, other.ledgerAccountId, member.ledgerAccountId],
          ],
          wallet(member.ledgerAccountId, price),
          wallet(other.ledgerAccountId, -price),
        ],
        [
          [
            "UPDATE ledger.posting SET account_id = $3 WHERE journal_id = $1 AND account_id = $2",
            [j, other.ledgerAccountId, member.ledgerAccountId],
          ],
          wallet(member.ledgerAccountId, -price),
          wallet(other.ledgerAccountId, price),
        ],
        ["JOURNAL_LEGS_MATCH_RECORDS"],
      );
    });

    it("US-58: a grant journal credited to someone other than the grantee, or for another amount, is JOURNAL_LEGS_MATCH_RECORDS", async () => {
      const grantee = await user(pool);
      const other = await user(pool);
      const { rows } = await pool.query<{ journal_id: string; amount: string }>(
        "SELECT journal_id, amount::text FROM ledger.grant_record WHERE user_id = $1 AND type = 'STARTER'",
        [grantee.userId],
      );
      const j = rows[0]?.journal_id ?? "";
      const amount = Number(rows[0]?.amount);
      await planted(
        [
          [
            "UPDATE ledger.posting SET account_id = $2 WHERE journal_id = $1 AND account_id = $3",
            [j, other.ledgerAccountId, grantee.ledgerAccountId],
          ],
          wallet(grantee.ledgerAccountId, -amount),
          wallet(other.ledgerAccountId, amount),
        ],
        [
          [
            "UPDATE ledger.posting SET account_id = $3 WHERE journal_id = $1 AND account_id = $2",
            [j, other.ledgerAccountId, grantee.ledgerAccountId],
          ],
          wallet(grantee.ledgerAccountId, amount),
          wallet(other.ledgerAccountId, -amount),
        ],
        ["JOURNAL_LEGS_MATCH_RECORDS"],
      );
    });

    it("US-58: a journal referenced by two records, or by a record of the wrong kind, is JOURNALS_HAVE_ONE_RECORD", async () => {
      const p = await purchase();
      const member = await user(pool);
      await buyMembershipFor(pool, member);
      const { rows } = await pool.query<{ journal_id: string }>(
        "SELECT journal_id FROM core.membership WHERE user_id = $1",
        [member.userId],
      );
      const mj = rows[0]?.journal_id ?? "";
      // an order group that claims the membership's journal (the membership journal now has two records)
      await planted(
        [["UPDATE core.order_group SET journal_id = $2 WHERE id = $1", [p.group, mj]]],
        [["UPDATE core.order_group SET journal_id = $2 WHERE id = $1", [p.group, p.journal]]],
        { contains: "JOURNALS_HAVE_ONE_RECORD" },
      );
    });

    it("US-58: a seller credit moved into another purchase's journal is ORDERS_MATCH_POSTINGS (credits count only inside the order's own journal)", async () => {
      const a = await purchase();
      const b = await purchase();
      await planted(
        [["UPDATE ledger.posting SET journal_id = $2 WHERE seller_order_id = $1", [a.so, b.journal]]],
        [["UPDATE ledger.posting SET journal_id = $2 WHERE seller_order_id = $1", [a.so, a.journal]]],
        { contains: "ORDERS_MATCH_POSTINGS" },
      );
    });
  });

  describe("major 2: the arithmetic of an order", () => {
    it("US-58: the buyer overcharged (fee, total, buyer debit and sink all raised together) is ORDER_ARITHMETIC and ORDER_PRICING (the fee is no longer its lines' fee)", async () => {
      const p = await purchase();
      await planted(
        [
          [
            "UPDATE core.seller_order SET fee_paise = fee_paise + 100000 WHERE order_group_id = $1",
            [p.group],
          ],
          ["UPDATE core.order_group SET total_paise = total_paise + 100000 WHERE id = $1", [p.group]],
          [
            "UPDATE ledger.posting SET amount = amount - 100000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, p.buyer.ledgerAccountId],
          ],
          [
            "UPDATE ledger.posting SET amount = amount + 100000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, SINK],
          ],
          wallet(p.buyer.ledgerAccountId, -100000),
        ],
        [
          [
            "UPDATE core.seller_order SET fee_paise = fee_paise - 100000 WHERE order_group_id = $1",
            [p.group],
          ],
          ["UPDATE core.order_group SET total_paise = total_paise - 100000 WHERE id = $1", [p.group]],
          [
            "UPDATE ledger.posting SET amount = amount + 100000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, p.buyer.ledgerAccountId],
          ],
          [
            "UPDATE ledger.posting SET amount = amount - 100000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, SINK],
          ],
          wallet(p.buyer.ledgerAccountId, 100000),
        ],
        ["ORDER_ARITHMETIC", "ORDER_PRICING"],
      );
    });

    it("US-58: a seller order whose list price is not the sum of its lines is ORDER_ARITHMETIC", async () => {
      const p = await purchase();
      await planted(
        [
          // list, net and the group total all moved together, so only the lines disagree
          [
            "UPDATE core.seller_order SET list_paise = list_paise + 100000, net_paise = net_paise + 100000 WHERE id = $1",
            [p.so],
          ],
          ["UPDATE core.order_group SET total_paise = total_paise + 100000 WHERE id = $1", [p.group]],
          [
            "UPDATE ledger.posting SET amount = amount - 100000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, p.buyer.ledgerAccountId],
          ],
          ["UPDATE ledger.posting SET amount = amount + 100000 WHERE seller_order_id = $1", [p.so]],
          wallet(p.buyer.ledgerAccountId, -100000),
          wallet(shop.owner.ledgerAccountId, 100000),
        ],
        [
          [
            "UPDATE core.seller_order SET list_paise = list_paise - 100000, net_paise = net_paise - 100000 WHERE id = $1",
            [p.so],
          ],
          ["UPDATE core.order_group SET total_paise = total_paise - 100000 WHERE id = $1", [p.group]],
          [
            "UPDATE ledger.posting SET amount = amount + 100000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, p.buyer.ledgerAccountId],
          ],
          ["UPDATE ledger.posting SET amount = amount - 100000 WHERE seller_order_id = $1", [p.so]],
          wallet(p.buyer.ledgerAccountId, 100000),
          wallet(shop.owner.ledgerAccountId, -100000),
        ],
        ["ORDER_ARITHMETIC"],
      );
    });

    it("US-58: a group total that is not the sum of its seller orders (a seller net inflated alone) is ORDER_ARITHMETIC", async () => {
      const p = await purchase();
      await planted(
        [["UPDATE core.seller_order SET net_paise = net_paise + 1 WHERE id = $1", [p.so]]],
        [["UPDATE core.seller_order SET net_paise = net_paise - 1 WHERE id = $1", [p.so]]],
        { contains: "ORDER_ARITHMETIC" },
      );
    });
  });

  describe("minor 8: EDITION_SUPPLY skips only an edition that was never published and has no units", () => {
    async function edition(units: number) {
      const s = await seller(pool);
      return product(pool, { seller: s, mode: "EXCLUSIVE", pricePaise: 3_000n * RUPEE, units });
    }
    const unitsOf = async (id: string) =>
      (
        await pool.query<{ id: string; warehouse_id: string; serial: number }>(
          "SELECT id, warehouse_id, serial FROM core.inventory_unit WHERE product_id = $1 ORDER BY serial",
          [id],
        )
      ).rows;

    it("US-30, US-58: a published edition with every unit gone (counters adjusted) fails; the same edition never published does not", async () => {
      const e = await edition(2);
      const units = await unitsOf(e.id);
      const goAway: Stmt[] = [
        ["DELETE FROM core.inventory_unit WHERE product_id = $1", [e.id]],
        ["UPDATE core.product SET available_units = 0 WHERE id = $1", [e.id]],
        ...units.map(
          (u): Stmt => ["UPDATE core.warehouse SET used = used - 1 WHERE id = $1", [u.warehouse_id]],
        ),
      ];
      const comeBack: Stmt[] = [
        ...units.map(
          (u): Stmt => [
            "INSERT INTO core.inventory_unit (id, product_id, warehouse_id, serial, state) VALUES ($1, $2, $3, $4, 'AVAILABLE')",
            [u.id, e.id, u.warehouse_id, u.serial],
          ],
        ),
        ["UPDATE core.product SET available_units = 2 WHERE id = $1", [e.id]],
        ...units.map(
          (u): Stmt => ["UPDATE core.warehouse SET used = used + 1 WHERE id = $1", [u.warehouse_id]],
        ),
      ];
      await planted(goAway, comeBack, ["EDITION_SUPPLY"]);
      // never published and no units: a draft, skipped
      await run([
        ...goAway,
        ["UPDATE core.product SET published_at = NULL, status = 'DRAFT' WHERE id = $1", [e.id]],
      ]);
      try {
        expect(await terms()).toEqual([]);
      } finally {
        await run([
          ["UPDATE core.product SET published_at = now(), status = 'PUBLISHED' WHERE id = $1", [e.id]],
          ...comeBack,
        ]);
      }
      expect(await terms()).toEqual([]);
    });

    it("US-58: a published edition with no supply recorded fails (or the database already refuses to record none)", async () => {
      const e = await edition(2);
      let planted_ = true;
      try {
        await run([["UPDATE core.product SET exclusive_supply = NULL WHERE id = $1", [e.id]]]);
      } catch (error) {
        planted_ = false;
        expect((error as { code?: string }).code).toBe("23514"); // a check constraint: the case cannot exist
      }
      if (planted_) {
        try {
          expect(await terms()).toEqual(["EDITION_SUPPLY"]);
        } finally {
          await run([["UPDATE core.product SET exclusive_supply = 2 WHERE id = $1", [e.id]]]);
        }
      }
      expect(await terms()).toEqual([]);
    });
  });

  it("minor 9: the audit-row ties are served by a partial index on audit.audit_log", async () => {
    const { rows } = await pool.query<{ def: string }>(
      "SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'audit' AND tablename = 'audit_log' AND indexname = 'audit_log_journal_target'",
    );
    expect(rows[0]?.def).toMatch(/\(target_id\)/);
    expect(rows[0]?.def).toMatch(/WHERE \(target_type = 'journal'/);
  });

  describe("review 3, minor 9: the pricing rules of an order, re-checked", () => {
    it("control: a merchant coupon purchase, a platform coupon purchase and a seed purchase reconcile clean", async () => {
      const coupon = await merchantCoupon(pool, shop, { percent: 10 });
      const buyer = await user(pool);
      await payFor(pool, buyer, await checkout(pool, buyer, [stocked], standard(shop), coupon.code));
      const seedLamp = await product(pool, { mode: "UNLIMITED_SEED", pricePaise: 1_000n * RUPEE });
      const seedBuyer = await user(pool);
      await payFor(pool, seedBuyer, await checkout(pool, seedBuyer, [seedLamp], standard("SEED")));
      const campaignId = uuidv7();
      const couponId = uuidv7();
      const code = `PRICE${couponId
        .replaceAll("-", "")
        .slice(-8)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "X")}`;
      const from = new Date(Date.now() - 86_400_000).toISOString();
      const to = new Date(Date.now() + 30 * 86_400_000).toISOString();
      await pool.query(
        `INSERT INTO core.promo_campaign (id, name, budget_paise, spent_paise, status, starts_at, ends_at)
         VALUES ($1, 'Pricing control', $2, 0, 'ACTIVE', $3, $4)`,
        [campaignId, (100n * CRORE).toString(), from, to],
      );
      await pool.query(
        `INSERT INTO core.coupon (id, scope, campaign_id, code_normalised, code_generated, kind, value, min_spend_paise,
                                  starts_at, ends_at, is_public, status)
         VALUES ($1, 'PLATFORM', $2, $3, false, 'FLAT', $4, 0, $5, $6, true, 'ACTIVE')`,
        [couponId, campaignId, code, (1n * LAKH).toString(), from, to],
      );
      const buyer3 = await user(pool);
      await payFor(pool, buyer3, await checkout(pool, buyer3, [stocked], standard(shop), code));
      expect(await terms()).toEqual([]);
    });

    it("US-58: an order line whose list price is not its product version's price is ORDER_PRICING", async () => {
      const p = await purchase();
      const { rows } = await pool.query<{ v: string }>(
        "SELECT product_version_id AS v FROM core.order_line WHERE seller_order_id = $1",
        [p.so],
      );
      const v = rows[0]?.v ?? "";
      await planted(
        [["UPDATE core.product_version SET price_paise = price_paise + 100 WHERE id = $1", [v]]],
        [["UPDATE core.product_version SET price_paise = price_paise - 100 WHERE id = $1", [v]]],
        ["ORDER_PRICING"],
      );
    });

    it("US-58: a line fee that is not the fee rule's (and the seller order's fee with it) is ORDER_PRICING", async () => {
      const p = await purchase();
      await planted(
        [
          ["UPDATE core.order_line SET fee_paise = fee_paise + 1000 WHERE seller_order_id = $1", [p.so]],
          [
            "UPDATE core.seller_order SET fee_paise = fee_paise + 1000, net_paise = net_paise - 1000 WHERE id = $1",
            [p.so],
          ],
          ["UPDATE ledger.posting SET amount = amount - 1000 WHERE seller_order_id = $1", [p.so]],
          [
            "UPDATE ledger.posting SET amount = amount + 1000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, SINK],
          ],
          wallet(shop.owner.ledgerAccountId, -1000),
        ],
        [
          ["UPDATE core.order_line SET fee_paise = fee_paise - 1000 WHERE seller_order_id = $1", [p.so]],
          [
            "UPDATE core.seller_order SET fee_paise = fee_paise - 1000, net_paise = net_paise + 1000 WHERE id = $1",
            [p.so],
          ],
          ["UPDATE ledger.posting SET amount = amount + 1000 WHERE seller_order_id = $1", [p.so]],
          [
            "UPDATE ledger.posting SET amount = amount - 1000 WHERE journal_id = $1 AND account_id = $2",
            [p.journal, SINK],
          ],
          wallet(shop.owner.ledgerAccountId, 1000),
        ],
        ["ORDER_PRICING"],
      );
    });

    it("US-58: a seller discount with no coupon redemption behind it is ORDER_PRICING", async () => {
      const p = await purchase();
      await planted(
        [["UPDATE core.seller_order SET seller_discount_paise = 100 WHERE id = $1", [p.so]]],
        [["UPDATE core.seller_order SET seller_discount_paise = 0 WHERE id = $1", [p.so]]],
        { contains: "ORDER_PRICING" },
      );
    });

    it("US-58: a platform discount that is not the platform redemption's is ORDER_PRICING", async () => {
      const p = await purchase();
      await planted(
        [["UPDATE core.seller_order SET platform_discount_paise = 100 WHERE id = $1", [p.so]]],
        [["UPDATE core.seller_order SET platform_discount_paise = 0 WHERE id = $1", [p.so]]],
        { contains: "ORDER_PRICING" },
      );
    });
  });
});

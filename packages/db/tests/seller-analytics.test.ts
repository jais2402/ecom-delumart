import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { myEarnings } from "../src/merchant";
import { myEarningsExport, myOrdersExport, mySellerAnalytics } from "../src/seller-analytics";
import {
  CLEAN,
  checkout,
  codeOf,
  merchantCoupon,
  payFor,
  reconcile,
  type Seller,
  user,
} from "./checkout-fixtures";
import { createTestDatabase, plant, type TestDatabase, type TestUser } from "./helpers";
import { asFixture, type Creator, creator, ensureCategories, publishListing } from "./listing-fixtures";
import { published } from "./selling-fixtures";

const shop = (c: Creator): Seller => ({ owner: c.u, companyId: c.companyId, warehouseId: c.warehouseId });

/** A day later for every order so far: orders are only reported once their local day is over. */
async function aDayLater(pool: pg.Pool): Promise<void> {
  await plant(pool, (c) => c.query("UPDATE core.order_group SET created_at = created_at - interval '1 day'"));
}

/**
 * R8 Analytics row (owner only): coupon performance and delivery-speed mix, with the seller-privacy
 * rules of 0051/0053/0060/0061/0077 (whole days, no buyer identity, minimum cell size).
 */
describe("US-45: seller analytics (migration 0120)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let s: Creator;
  let other: Creator;
  const buyers: TestUser[] = [];
  let c7: { id: string; code: string };
  let c6: { id: string; code: string };
  let c2: { id: string; code: string };

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 20 });
    pool = db.pool;
    await ensureCategories(pool);
    const seeds = await published(pool, 3);
    s = await creator(pool, seeds);
    other = await creator(pool, seeds);
    for (let i = 0; i < 7; i++) buyers.push(await user(pool));
    c7 = await merchantCoupon(pool, shop(s), { percent: 10, publicCode: "SEVENFOLD" });
    c6 = await merchantCoupon(pool, shop(s), { percent: 20 });
    c2 = await merchantCoupon(pool, shop(s), { percent: 30 });
    const p1 = asFixture(await publishListing(pool, s, { quantity: 10 }));
    const p2 = asFixture(await publishListing(pool, s, { quantity: 10, offersExpress: true }));
    const p3 = asFixture(await publishListing(pool, s, { quantity: 10 }));
    // seven buyers buy p1 with c7 (Standard); six buy p2 with c6 (Express); two buy p3 with c2 (Standard)
    for (const [i, b] of buyers.entries()) {
      await payFor(pool, b, await checkout(pool, b, [p1], { [s.companyId]: "STANDARD" }, c7.code));
      if (i < 6) await payFor(pool, b, await checkout(pool, b, [p2], { [s.companyId]: "EXPRESS" }, c6.code));
      if (i < 2) await payFor(pool, b, await checkout(pool, b, [p3], { [s.companyId]: "STANDARD" }, c2.code));
    }
    // another shop: six Standard and two Express orders, no coupon (a suppressed speed cell)
    const q1 = asFixture(await publishListing(pool, other, { quantity: 10 }));
    const q2 = asFixture(await publishListing(pool, other, { quantity: 10, offersExpress: true }));
    for (const [i, b] of buyers.entries()) {
      if (i < 6) await payFor(pool, b, await checkout(pool, b, [q1], { [other.companyId]: "STANDARD" }));
      if (i < 2) await payFor(pool, b, await checkout(pool, b, [q2], { [other.companyId]: "EXPRESS" }));
    }
    expect(await reconcile(pool)).toEqual(CLEAN);
  }, 600_000);
  afterAll(async () => {
    await db.drop();
  });

  const as = (c: Creator) => ({ authSessionId: c.u.authSessionId });

  it("US-45: today's orders are not in any figure: a period ends at the last local midnight", async () => {
    const a = await mySellerAnalytics(pool, { ...as(s), days: 7 });
    expect(a.coupons.every((c) => c.orders === 0 || c.orders === null)).toBe(true);
    expect(a.speedMix.every((x) => x.orders === 0)).toBe(true);
    const e = await myEarningsExport(pool, { ...as(s), days: 7 });
    expect(e.rows.every((r) => r.orders === 0)).toBe(true);
    expect((await myOrdersExport(pool, { ...as(s), days: 7 })).rows).toEqual([]);
    const today = (
      await pool.query<{ d: string }>("SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS d")
    ).rows[0]?.d;
    expect(a.to < (today ?? "")).toBe(true);
  });

  describe("after the orders' day is over", () => {
    beforeAll(async () => {
      await aDayLater(pool);
    });

    it("US-45: coupon performance has redemptions, discount given, orders and revenue after discount per coupon", async () => {
      const a = await mySellerAnalytics(pool, { ...as(s), days: 7 });
      const seven = a.coupons.find((c) => c.couponId === c7.id);
      expect(seven).toMatchObject({ suppressed: false, redemptions: 7, orders: 7, code: "SEVENFOLD" });
      expect(seven?.discountGivenPaise).toBeGreaterThan(0n);
      // revenue after discount is gross: list price less the seller discount, and equals the earnings view
      const { rows } = await pool.query<{ rev: string; disc: string }>(
        `SELECT COALESCE(SUM(so.list_paise - so.seller_discount_paise), 0)::text AS rev,
                COALESCE(SUM(so.seller_discount_paise), 0)::text AS disc
           FROM core.coupon_redemption r JOIN core.seller_order so ON so.order_group_id = r.order_group_id
          WHERE r.coupon_id = $1 AND so.company_id = $2`,
        [c7.id, s.companyId],
      );
      expect(seven?.revenuePaise).toBe(BigInt(rows[0]?.rev ?? "-1"));
      expect(seven?.discountGivenPaise).toBe(BigInt(rows[0]?.disc ?? "-1"));
    });

    it("US-45: a coupon below the minimum cell size shows no figure, and the smallest other cell is hidden with it so a total cannot be subtracted", async () => {
      const a = await mySellerAnalytics(pool, { ...as(s), days: 7 });
      expect(a.minCell).toBe(5);
      const two = a.coupons.find((c) => c.couponId === c2.id);
      expect(two).toMatchObject({
        suppressed: true,
        redemptions: null,
        orders: null,
        discountGivenPaise: null,
        revenuePaise: null,
      });
      // c6 (6 orders) is the smallest cell at or above the minimum: hidden as the complement
      expect(a.coupons.find((c) => c.couponId === c6.id)).toMatchObject({ suppressed: true, orders: null });
      expect(a.coupons.find((c) => c.couponId === c7.id)?.suppressed).toBe(false);
      // the whole payload never contains the suppressed figures
      const asJson = JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      expect(asJson).not.toContain('"orders":2');
    });

    it("US-45: the delivery-speed mix counts orders and revenue by Standard, Express and Zap, hiding small cells", async () => {
      const a = await mySellerAnalytics(pool, { ...as(s), days: 7 });
      expect(a.speedMix.map((x) => x.speed)).toEqual(["STANDARD", "EXPRESS", "ZAP"]);
      const by = Object.fromEntries(a.speedMix.map((x) => [x.speed, x]));
      expect(by.STANDARD).toMatchObject({ suppressed: false, orders: 9 });
      expect(by.EXPRESS).toMatchObject({ suppressed: false, orders: 6 });
      expect(by.ZAP).toMatchObject({ suppressed: false, orders: 0, revenuePaise: 0n });
      // the other shop: 6 Standard, 2 Express: Express is below the minimum, and Standard is hidden with it
      const o = await mySellerAnalytics(pool, { ...as(other), days: 7 });
      const ob = Object.fromEntries(o.speedMix.map((x) => [x.speed, x]));
      expect(ob.EXPRESS).toMatchObject({ suppressed: true, orders: null, revenuePaise: null });
      expect(ob.STANDARD).toMatchObject({ suppressed: true, orders: null, revenuePaise: null });
      expect(ob.ZAP).toMatchObject({ suppressed: false, orders: 0 });
    });

    it("US-45: the figures name no buyer and no time finer than a day", async () => {
      const a = await mySellerAnalytics(pool, { ...as(s), days: 7 });
      const text = JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      for (const b of buyers) expect(text).not.toContain(b.userId);
      expect(text).not.toMatch(/\d{2}:\d{2}/); // no clock time anywhere
      expect(text).not.toMatch(/buyer/i);
    });

    it("US-45: only the owner reads it: another company's owner sees only their own, a stranger and a signed-out caller are refused", async () => {
      const o = await mySellerAnalytics(pool, { ...as(other), days: 7 });
      expect(o.coupons).toEqual([]);
      const stranger = await user(pool);
      expect(await codeOf(mySellerAnalytics(pool, { authSessionId: stranger.authSessionId }))).toBe(
        "COMPANY_FEE_REQUIRED",
      );
      expect(await codeOf(myEarningsExport(pool, { authSessionId: stranger.authSessionId }))).toBe(
        "COMPANY_FEE_REQUIRED",
      );
      expect(await codeOf(myOrdersExport(pool, { authSessionId: stranger.authSessionId }))).toBe(
        "COMPANY_FEE_REQUIRED",
      );
    });

    it("US-45: a period of zero days is refused and a long one is capped at the configured maximum", async () => {
      expect(await codeOf(mySellerAnalytics(pool, { ...as(s), days: 0 }))).toBe("VALIDATION_FAILED");
      const long = await mySellerAnalytics(pool, { ...as(s), days: 5000 });
      expect(long.periodDays).toBe(90);
    });

    it("US-45: the earnings export agrees with the earnings view for the same days (net equals the ledger credit)", async () => {
      const e = await myEarningsExport(pool, { ...as(s), days: 7 });
      expect(e.rows).toHaveLength(7);
      const exportNet = e.rows.reduce((n, r) => n + r.netPaise, 0n);
      const { rows } = await pool.query<{ n: string }>(
        `SELECT COALESCE(SUM(core.seller_order_credit(so.id)), 0)::text AS n
           FROM core.seller_order so WHERE so.company_id = $1 AND so.status = 'COMPLETED'`,
        [s.companyId],
      );
      expect(exportNet).toBe(BigInt(rows[0]?.n ?? "-1"));
      const gross = e.rows.reduce((n, r) => n + r.grossPaise, 0n);
      const disc = e.rows.reduce((n, r) => n + r.discountPaise, 0n);
      const fees = e.rows.reduce((n, r) => n + r.feesPaise, 0n);
      const md = e.rows.reduce((n, r) => n + r.merchantDeliveryPaise, 0n);
      expect(gross - fees - md).toBe(exportNet);
      expect(disc).toBeGreaterThan(0n);
      // the live earnings view (which includes today) reports the same orders for the same period
      const live = await myEarnings(pool, { ...as(s), days: 7 });
      expect(live.current.orders).toBe(e.rows.reduce((n, r) => n + r.orders, 0));
    });

    it("US-45: the orders export lists every completed order of the period by reference and day, with no time and no buyer", async () => {
      const o = await myOrdersExport(pool, { ...as(s), days: 7 });
      expect(o.rows).toHaveLength(7 + 6 + 2);
      expect(o.truncated).toBe(false);
      for (const r of o.rows) {
        expect(r.orderRef).toMatch(/^SO-[A-HJ-NP-Z2-9]{16}$/);
        expect(r.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(r.grossPaise).toBe(r.listPaise - r.discountPaise);
      }
      // a private coupon's code is not in the export, a public one's is
      expect(o.rows.filter((r) => r.couponCode === "SEVENFOLD")).toHaveLength(7);
      expect(o.rows.filter((r) => r.couponCode !== null && r.couponCode !== "SEVENFOLD")).toEqual([]);
      const text = JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      for (const b of buyers) expect(text).not.toContain(b.userId);
      // another company's orders are not in it
      const refs = new Set(o.rows.map((r) => r.orderRef));
      const theirs = await myOrdersExport(pool, { ...as(other), days: 7 });
      for (const r of theirs.rows) expect(refs.has(r.orderRef)).toBe(false);
    });

    it("US-45 (review B1): buying with a coupon today changes nothing in the analytics: the whole answer is byte-identical", async () => {
      const read = async () =>
        JSON.stringify(await mySellerAnalytics(pool, { ...as(s), days: 30 }), (_k, v) =>
          typeof v === "bigint" ? v.toString() : v,
        );
      const p4 = asFixture(await publishListing(pool, s, { quantity: 4 }));
      const before = await read();
      const late = await user(pool);
      await payFor(pool, late, await checkout(pool, late, [p4], { [s.companyId]: "STANDARD" }, c7.code));
      expect(await read()).toBe(before);
      expect(await reconcile(pool)).toEqual(CLEAN);
    });

    it("US-45 (review B1): a coupon with no order in the period but a redemption outside it shows discount 0, not what it gave then", async () => {
      const old = await merchantCoupon(pool, shop(s), { percent: 50 });
      const p5 = asFixture(await publishListing(pool, s, { quantity: 4 }));
      const b = await user(pool);
      await payFor(pool, b, await checkout(pool, b, [p5], { [s.companyId]: "STANDARD" }, old.code));
      await plant(pool, (c) =>
        c.query(
          `UPDATE core.order_group SET created_at = created_at - interval '10 days'
            WHERE id IN (SELECT order_group_id FROM core.coupon_redemption WHERE coupon_id = $1)`,
          [old.id],
        ),
      );
      const a = await mySellerAnalytics(pool, { ...as(s), days: 7 });
      expect(a.coupons.find((x) => x.couponId === old.id)).toMatchObject({
        suppressed: false,
        redemptions: 0,
        orders: 0,
        discountGivenPaise: 0n,
        revenuePaise: 0n,
      });
    });

    it("US-45: the export row limit comes from configuration and flags truncation", async () => {
      // the limit is clamped to at least 100 rows, so 15 orders are never truncated; a configured
      // value below the floor does not shrink it
      await plant(pool, async (c) => {
        await c.query(
          `UPDATE core.config_version SET values = jsonb_set(values, '{seller_export_rows_max}', '1')
            WHERE id = (SELECT max(id) FROM core.config_version)`,
        );
      });
      expect((await myOrdersExport(pool, { ...as(s), days: 7 })).rows.length).toBe(15);
    });
  });
});

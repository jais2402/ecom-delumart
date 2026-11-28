import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as analytics from "../src/app/api/v1/studio/analytics/route";
import * as exportEarnings from "../src/app/api/v1/studio/exports/earnings/route";
import * as exportOrders from "../src/app/api/v1/studio/exports/orders/route";
import { startTestApp, type TestApp } from "./helpers/app";
import { arr, Browser, type CallResult, str } from "./helpers/browser";
import { player, R } from "./helpers/flows";
import { aDayLater, publishedListing, type Seller, seller } from "./helpers/studio";

/** Seller analytics and CSV exports through the routes (migration 0120, decisions.md #23). */
let app: TestApp;
let s: Seller;
let productId = "";

beforeAll(async () => {
  app = await startTestApp({ env: { RATE_LIMIT_MULTIPLIER: "20" } });
  s = await seller(app);
  productId = await publishedListing(s.b, { quantity: 6 });
});
afterAll(async () => {
  await app.stop();
});

const analyticsOf = (b: Browser, qs = "") => b.call(analytics.GET, "GET", `/api/v1/studio/analytics${qs}`);
const earningsCsv = (b: Browser, qs = "") =>
  b.call(exportEarnings.GET, "GET", `/api/v1/studio/exports/earnings${qs}`);
const ordersCsv = (b: Browser, qs = "") =>
  b.call(exportOrders.GET, "GET", `/api/v1/studio/exports/orders${qs}`);
const expectPrivate = (res: CallResult) => expect(res.headers.get("cache-control")).toBe("private, no-store");

async function buy(b: Browser, speed = "STANDARD") {
  const quote = await b.call(R.checkoutSessions.POST, "POST", "/api/v1/checkout-sessions", {
    body: { lines: [{ productId }], speedBySeller: { [s.companyId]: speed } },
    idempotencyKey: true,
  });
  expect(quote.status).toBe(201);
  const sessionId = str(quote.json.id);
  const attempt = await b.call(R.attempts.POST, "POST", `/api/v1/checkout-sessions/${sessionId}/attempts`, {
    params: { id: sessionId },
    body: { method: "BALANCE" },
  });
  const paid = await b.call(R.pay.POST, "POST", `/api/v1/checkout-sessions/${sessionId}/pay`, {
    params: { id: sessionId },
    body: { attemptId: str(attempt.json.id) },
    idempotencyKey: true,
  });
  expect(paid.status).toBe(200);
}

describe("US-45: seller analytics routes", () => {
  const routes: [string, (b: Browser) => Promise<CallResult>][] = [
    ["GET studio/analytics", (b) => analyticsOf(b)],
    ["GET studio/exports/earnings", (b) => earningsCsv(b)],
    ["GET studio/exports/orders", (b) => ordersCsv(b)],
  ];

  it("401 AUTH_REQUIRED without a sign-in session, private and no-store", async () => {
    const b = new Browser();
    b.csrfToken = str((await b.call(R.csrf.GET, "GET", "/api/v1/auth/csrf")).json.csrfToken);
    for (const [name, call] of routes) {
      const res = await call(b);
      expect(res.status, name).toBe(401);
      expect(res.json.error?.code, name).toBe("AUTH_REQUIRED");
      expectPrivate(res);
    }
  });

  it("a player without a company gets 403 COMPANY_FEE_REQUIRED (the owner's reads only)", async () => {
    const { b } = await player({ pin: false });
    for (const [name, call] of routes) {
      const res = await call(b);
      expect(res.status, name).toBe(403);
      expect(res.json.error?.code, name).toBe("COMPANY_FEE_REQUIRED");
    }
  });

  it("the owner reads whole-day analytics: no buyer, no time, an unknown period refused", async () => {
    const buyer = (await player({ pin: false })).b;
    await buy(buyer);
    await aDayLater(app);
    const res = await analyticsOf(s.b, "?days=7");
    expect(res.status).toBe(200);
    expectPrivate(res);
    expect(res.json.periodDays).toBe(7);
    expect(arr(res.json.speedMix).map((x) => x.speed)).toEqual(["STANDARD", "EXPRESS", "ZAP"]);
    // one order only: below the minimum cell size, so Standard shows no figure
    const standard = arr(res.json.speedMix).find((x) => str(x.speed) === "STANDARD");
    expect(standard).toMatchObject({ suppressed: true, orders: null, revenuePaise: null });
    expect(res.text).not.toMatch(/\d{2}:\d{2}/);
    expect((await analyticsOf(s.b, "?days=0")).status).toBe(400);
    expect((await analyticsOf(s.b, "?days=abc")).status).toBe(400);
    expect((await analyticsOf(s.b, "?days=400")).json.periodDays).toBe(90);
  });

  it("the CSV exports are text/csv attachments, private, uncached and not sniffable", async () => {
    for (const call of [earningsCsv, ordersCsv]) {
      const res = await call(s.b, "?days=7");
      expect(res.status).toBe(200);
      expectPrivate(res);
      expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="[a-z0-9-]+\.csv"$/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    const earnings = await earningsCsv(s.b, "?days=7");
    const lines = earnings.text.split("\r\n");
    expect(lines[0]).toBe(
      "date,orders,gross_rupees,discount_given_rupees,fees_rupees,merchant_delivery_rupees,net_rupees",
    );
    expect(lines.filter((l) => l.length > 0)).toHaveLength(1 + 7);
    const orders = await ordersCsv(s.b, "?days=7");
    const rows = orders.text.split("\r\n").filter((l) => l.length > 0);
    expect(rows.length).toBe(2);
    expect(rows[1]).toMatch(/^SO-[A-HJ-NP-Z2-9]{16},\d{4}-\d{2}-\d{2},STANDARD,,[0-9.]+,/);
    expect(orders.headers.get("x-export-truncated")).toBe("0");
  });

  it("another company's owner cannot read this store's figures", async () => {
    const other = await seller(app);
    const res = await ordersCsv(other.b, "?days=7");
    expect(res.status).toBe(200);
    expect(res.text.split("\r\n").filter((l) => l.length > 0)).toHaveLength(1);
    expect(res.text).not.toContain("SO-");
    const a = await analyticsOf(other.b, "?days=7");
    expect(a.json.coupons).toEqual([]);
  });
});

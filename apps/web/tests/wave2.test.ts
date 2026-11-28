import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as cancelRoute from "../src/app/api/v1/admin/actions/[id]/cancel/route";
import * as handledRoute from "../src/app/api/v1/admin/messages/[id]/handled/route";
import * as revealRoute from "../src/app/api/v1/admin/messages/[id]/reveal-email/route";
import * as messageRoute from "../src/app/api/v1/admin/messages/[id]/route";
import * as messagesRoute from "../src/app/api/v1/admin/messages/route";
import * as clearRoute from "../src/app/api/v1/admin/store-news/clear/route";
import * as storeNewsRoute from "../src/app/api/v1/admin/store-news/route";
import * as announcementsRoute from "../src/app/api/v1/announcements/route";
import * as departmentsRoute from "../src/app/api/v1/catalog/departments/route";
import * as catalogRoute from "../src/app/api/v1/catalog/route";
import * as contactRoute from "../src/app/api/v1/contact/route";
import * as subCategoryRoute from "../src/app/api/v1/studio/products/[id]/sub-category/route";
import * as studioProducts from "../src/app/api/v1/studio/products/route";
import { PUBLIC_CACHE, PUBLIC_SHORT_CACHE } from "../src/server/http";
import { startTestApp, type TestApp } from "./helpers/app";
import { arr, Browser, type CallResult, str } from "./helpers/browser";
import { player, R } from "./helpers/flows";
import { draftBody, makeAdmin, publishedListing, runJobs, type Seller, seller } from "./helpers/studio";

/**
 * Wave 2 through the routes (docs/decisions.md #27): sub-categories in the catalogue and the studio,
 * the Super Admin's store news through the delayed queue, and the "Contact us" form with the
 * Messages console.
 */
let app: TestApp;
let admin: Browser;
let shop: Seller;
const REASON = "Telling shoppers about the winter rails";
const EMAIL = "fake.contact@example.test";

beforeAll(async () => {
  app = await startTestApp();
  admin = (await player({ pin: false })).b;
  await makeAdmin(app, admin);
  shop = await seller(app);
}, 240_000);

afterAll(async () => {
  await app.stop();
});

async function anonymous(): Promise<Browser> {
  const b = new Browser();
  b.csrfToken = str((await b.call(R.csrf.GET, "GET", "/api/v1/auth/csrf")).json.csrfToken);
  return b;
}

function expectError(res: CallResult, status: number, code: string): void {
  expect(res.status).toBe(status);
  expect(res.json.error?.code).toBe(code);
}

describe("sub-categories", () => {
  let listing = "";

  beforeAll(async () => {
    listing = await publishedListing(shop.b, { subCategory: "getting-around", name: "Hover Thunder Kite" });
  }, 120_000);

  it("wave 2: a draft takes a sub-category of its category; another category's is refused", async () => {
    const ok = await shop.b.call(studioProducts.POST, "POST", "/api/v1/studio/products", {
      body: draftBody({ subCategory: "weather-machines" }),
    });
    expect(ok.status).toBe(201);
    expect(ok.json.product?.subCategory).toBe("weather-machines");
    const bad = await shop.b.call(studioProducts.POST, "POST", "/api/v1/studio/products", {
      body: draftBody({ subCategory: "street-food" }),
    });
    expectError(bad, 422, "VALIDATION_FAILED");
  });

  it("wave 2: the owner moves a live listing to another sub-category; another player cannot", async () => {
    const moved = await shop.b.call(
      subCategoryRoute.POST,
      "POST",
      `/api/v1/studio/products/${listing}/sub-category`,
      {
        params: { id: listing },
        body: { subCategory: "smart-home" },
      },
    );
    expect(moved.status).toBe(200);
    expect(moved.json.product?.subCategory).toBe("smart-home");
    const stranger = (await player({ pin: false })).b;
    const refused = await stranger.call(
      subCategoryRoute.POST,
      "POST",
      `/api/v1/studio/products/${listing}/sub-category`,
      { params: { id: listing }, body: { subCategory: "getting-around" } },
    );
    expect(refused.status).toBeGreaterThanOrEqual(400);
    await shop.b.call(subCategoryRoute.POST, "POST", `/api/v1/studio/products/${listing}/sub-category`, {
      params: { id: listing },
      body: { subCategory: "getting-around" },
    });
  });

  it("wave 2: the public catalogue carries the sub-category and filters by ?sub on the server", async () => {
    const anon = new Browser();
    const all = await anon.call(catalogRoute.GET, "GET", "/api/v1/catalog?category=impossible-tech&limit=50");
    expect(all.status).toBe(200);
    const mine = arr(all.json.items).find((p) => p.id === (listing as unknown));
    expect(mine?.subCategory).toEqual({ slug: "getting-around", name: "Getting Around" });
    const only = await anon.call(
      catalogRoute.GET,
      "GET",
      "/api/v1/catalog?category=impossible-tech&sub=getting-around&limit=50",
    );
    expect(only.headers.get("cache-control")).toBe(PUBLIC_CACHE);
    const items = arr(only.json.items);
    expect(items.map((p) => p.id)).toContain(listing);
    expect(items.every((p) => p.subCategory?.slug === ("getting-around" as unknown))).toBe(true);
    const other = await anon.call(
      catalogRoute.GET,
      "GET",
      "/api/v1/catalog?category=impossible-tech&sub=street-food",
    );
    expect(arr(other.json.items)).toEqual([]);
    expectError(
      await anon.call(catalogRoute.GET, "GET", "/api/v1/catalog?sub=Not%20A%20Slug"),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("wave 2: the departments read is public, cacheable, the same with or without a session, and carries counts but no time", async () => {
    const anon = await new Browser().call(departmentsRoute.GET, "GET", "/api/v1/catalog/departments");
    const signed = await shop.b.call(departmentsRoute.GET, "GET", "/api/v1/catalog/departments");
    expect(anon.status).toBe(200);
    expect(anon.headers.get("cache-control")).toBe(PUBLIC_CACHE);
    expect(signed.text).toBe(anon.text);
    const depts = arr(anon.json.items);
    expect(depts.map((d) => d.slug).sort()).toEqual(
      [
        "absurd-luxury",
        "cosmic-collectibles",
        "everyday-magic",
        "food-fantasies",
        "imaginary-experiences",
        "impossible-tech",
      ].sort(),
    );
    const tech = depts.find((d) => d.slug === ("impossible-tech" as unknown));
    const around = arr(tech?.subCategories).find((s) => s.slug === ("getting-around" as unknown));
    expect(Number(around?.count)).toBeGreaterThanOrEqual(1);
    expect(anon.text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});

describe("store news", () => {
  const publish = (body: Record<string, unknown>, b = admin) =>
    b.call(storeNewsRoute.POST, "POST", "/api/v1/admin/store-news", { body: { reason: REASON, ...body } });
  const makeDue = (id: string) =>
    app.db.pool.query(
      "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
      [id],
    );
  const announcements = () => new Browser().call(announcementsRoute.GET, "GET", "/api/v1/announcements");

  it("wave 2: a player is FORBIDDEN; the Super Admin's proposal waits in the queue and is private", async () => {
    expectError(await publish({ text: "Hello shoppers" }, shop.b), 403, "FORBIDDEN");
    expectError(await shop.b.call(storeNewsRoute.GET, "GET", "/api/v1/admin/store-news"), 403, "FORBIDDEN");
    const res = await publish({ text: "Winter rails every morning.", link: "/deals" });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.json.action).toMatchObject({ kind: "store_news.publish", state: "QUEUED", canCancel: true });
    expect((await announcements()).json.news).toBeNull();
    const id = str(res.json.action?.id);
    const cancelled = await admin.call(cancelRoute.POST, "POST", `/api/v1/admin/actions/${id}/cancel`, {
      params: { id },
      body: { reason: "Not this week after all" },
    });
    expect(cancelled.json.action?.state).toBe("CANCELLED");
  });

  it("wave 2: text that is not screened OK, an external link or an end date too soon is refused with codes and no text echoed", async () => {
    for (const [body, field] of [
      [{ text: "Write to news@example.com" }, "text"],
      [{ text: "ALL CAPS SHOUTING FOR EVERYONE" }, "text"],
      [{ text: "Fine text", link: "https://example.com" }, "link"],
      [{ text: "Fine text", endsAt: new Date(Date.now() + 3_600_000).toISOString() }, "endsAt"],
    ] as const) {
      const res = await publish(body);
      expectError(res, 422, "VALIDATION_FAILED");
      expect(arr(res.json.error?.details?.reasons).map((r) => r.field)).toContain(field);
      expect(res.text).not.toContain(body.text === "Fine text" ? "example.com" : body.text);
    }
  });

  it("wave 2: once run, the announcement bar's public read carries only the live text and link, beside the fee notices; a clear removes it", async () => {
    const res = await publish({ text: "Winter rails every morning.", link: "/deals" });
    const id = str(res.json.action?.id);
    await makeDue(id);
    expect(await runJobs()).toBe(200);
    const pub = await announcements();
    expect(pub.headers.get("cache-control")).toBe(PUBLIC_SHORT_CACHE);
    expect(pub.json.news).toEqual({ text: "Winter rails every morning.", link: "/deals" });
    expect(Array.isArray(pub.json.items)).toBe(true);
    expect(pub.text).not.toContain(REASON);
    const overview = await admin.call(storeNewsRoute.GET, "GET", "/api/v1/admin/store-news");
    expect(overview.json.current).toMatchObject({ text: "Winter rails every morning.", link: "/deals" });
    const clear = await admin.call(clearRoute.POST, "POST", "/api/v1/admin/store-news/clear", {
      body: { reason: REASON },
    });
    expect(clear.status).toBe(201);
    await makeDue(str(clear.json.action?.id));
    expect(await runJobs()).toBe(200);
    expect((await announcements()).json.news).toBeNull();
  });
});

describe("contact messages", () => {
  const send = (b: Browser, body: Record<string, unknown>) =>
    b.call(contactRoute.POST, "POST", "/api/v1/contact", { body: { topic: "ORDER", ...body } });

  it("wave 2: a signed-out visitor sends a message with a reply address; the database holds ciphertext only", async () => {
    const b = await anonymous();
    const res = await send(b, { message: "Where is my moon lamp?", replyEmail: EMAIL });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(Object.keys(res.json)).toEqual(["id"]);
    const { rows } = await app.db.pool.query<{ reply_email_enc: Buffer; user_id: string | null }>(
      "SELECT reply_email_enc, user_id FROM private.contact_message WHERE id = $1",
      [str(res.json.id)],
    );
    expect(rows[0]?.user_id).toBeNull();
    expect(rows[0]?.reply_email_enc.includes(Buffer.from(EMAIL))).toBe(false);
    expect(rows[0]?.reply_email_enc.toString("latin1")).not.toContain("example.test");
  });

  it("wave 2: signed in, the message is linked to the account and a reply address is refused", async () => {
    const { b } = await player({ pin: false });
    const ok = await send(b, { message: "The card page is sleepy.", topic: "BUG" });
    expect(ok.status).toBe(201);
    const withEmail = await send(b, { message: "Reply here", replyEmail: EMAIL });
    expectError(withEmail, 422, "VALIDATION_FAILED");
    expect(withEmail.text).not.toContain(EMAIL);
  });

  it("wave 2: contact details or a card number in the message are refused with codes, never echoed; an unknown topic is a 400", async () => {
    const b = await anonymous();
    for (const message of [
      "Call me on 98765 43210",
      "card 4111 1111 1111 1111",
      "mail me at a@example.com",
      // wave 2 review M1/m1
      "card 4111,1111,1111,1111",
      "call 98765_43210",
      "my cvv 123",
      "e v i l . c o m",
    ]) {
      const res = await send(await anonymous(), { message }); // a fresh address each: the per-address limit is 5 an hour
      expectError(res, 422, "VALIDATION_FAILED");
      expect(res.text).not.toContain(message);
    }
    expectError(await send(b, { topic: "SPAM", message: "hello" }), 400, "VALIDATION_FAILED");
    expectError(
      await send(b, { message: "hello", cardNumber: "4111111111111111" }),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("wave 2: messages are limited per client address", async () => {
    const b = await anonymous();
    let last: CallResult | null = null;
    for (let i = 0; i < 7; i++) last = await send(b, { message: `Rate check ${i}` });
    expect(last?.status).toBe(429);
    expect(last?.json.error?.code).toBe("RATE_LIMITED");
  });

  it("wave 2: the Messages console: list and detail never show the address; reveal needs the Super Admin, is audited, and opens it; mark handled", async () => {
    const b = await anonymous();
    const sent = await send(b, {
      message: "Please write back about my order.",
      replyEmail: EMAIL,
      topic: "ORDER",
    });
    const id = str(sent.json.id);
    expectError(await shop.b.call(messagesRoute.GET, "GET", "/api/v1/admin/messages"), 403, "FORBIDDEN");
    const list = await admin.call(messagesRoute.GET, "GET", "/api/v1/admin/messages?status=OPEN");
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect(arr(list.json.items).find((m) => m.id === (id as unknown))).toMatchObject({
      topic: "ORDER",
      hasReplyEmail: true,
      signedIn: false,
    });
    expect(list.text).not.toContain(EMAIL);
    const detail = await admin.call(messageRoute.GET, "GET", `/api/v1/admin/messages/${id}`, {
      params: { id },
    });
    expect(detail.json.message?.body).toBe("Please write back about my order.");
    expect(detail.text).not.toContain(EMAIL);
    expectError(
      await shop.b.call(revealRoute.POST, "POST", `/api/v1/admin/messages/${id}/reveal-email`, {
        params: { id },
      }),
      403,
      "FORBIDDEN",
    );
    const revealed = await admin.call(revealRoute.POST, "POST", `/api/v1/admin/messages/${id}/reveal-email`, {
      params: { id },
    });
    expect(revealed.status).toBe(200);
    expect(revealed.headers.get("cache-control")).toBe("private, no-store");
    expect(revealed.json).toEqual({ email: EMAIL });
    const audit = await app.db.pool.query(
      "SELECT 1 FROM audit.audit_log WHERE action = 'contact_message.reveal_email' AND target_id = $1",
      [id],
    );
    expect(audit.rowCount).toBe(1);
    const handled = await admin.call(handledRoute.POST, "POST", `/api/v1/admin/messages/${id}/handled`, {
      params: { id },
    });
    expect(handled.json.message?.status).toBe("HANDLED");
    expectError(
      await admin.call(handledRoute.POST, "POST", `/api/v1/admin/messages/${id}/handled`, { params: { id } }),
      409,
      "CONFLICT",
    );
  });

  it("wave 2: a stale sign-in cannot reveal an address (REAUTH_REQUIRED)", async () => {
    const b = await anonymous();
    const id = str((await send(b, { message: "Stale reveal check", replyEmail: EMAIL })).json.id);
    const ids = [...admin.jar.values()].filter((v) => /^[0-9a-f-]{36}$/i.test(v));
    await app.db.pool.query(
      "UPDATE auth.sessions SET created_at = now() - interval '1 hour' WHERE id = ANY($1::uuid[])",
      [ids],
    );
    try {
      const res = await admin.call(revealRoute.POST, "POST", `/api/v1/admin/messages/${id}/reveal-email`, {
        params: { id },
      });
      expectError(res, 401, "REAUTH_REQUIRED");
      expect(res.text).not.toContain(EMAIL);
    } finally {
      await app.db.pool.query("UPDATE auth.sessions SET created_at = now() WHERE id = ANY($1::uuid[])", [
        ids,
      ]);
    }
  });
});

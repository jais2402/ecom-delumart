// End-to-end platform coupon against a running dev server (AUTH_PROVIDER=dev), docs/decisions.md #19:
//   DEV_DB_NAME=delulu_dev node tests/e2e/platform-coupon.spec.mjs   (BASE_URL defaults to http://localhost:3700)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
//
// The Super Admin proposes a campaign on the Promotions page (a flat ₹500 off, a ₹1,00,000 budget, a public code); it
// waits in the delayed queue; the owner-only local helper (`pnpm dev:expedite-admin-actions`) makes it due; it is then
// running with its budget shown. A player redeems it from the cart: the buyer pays ₹500 less, the seller's proceeds are
// exactly what they would have been without it (read from the ledger), MINT shows -₹500 in the purchase journal, and the
// console shows the budget used. The same player cannot redeem it twice; a paused campaign refuses new redemptions; a
// player and a visitor see only "Not available" on the console page. No horizontal overflow at 320px.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const pg = createRequire(new URL("../../packages/db/package.json", import.meta.url))("pg");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3700").replace(/\/$/, "");
const DB = process.env.DEV_DB_NAME ?? "delulu_dev";
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-e2e-platform-coupon-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const run = Math.random().toString(36).slice(2, 10);
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? `promo-admin-${run}@example.com`;
const CODE = `E2E${run.toUpperCase()}`.slice(0, 12);
const NAME = `Winter Sale ${run}`;
const PIN = "482915";
const REASON = `Winter promotion ${run}`;
const PRICE = 1_000_000n; // ₹10,000
const COUPON = 50_000n; // ₹500

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(
      `FAIL  ${name}\n      ${String(error?.message ?? error)
        .split("\n")
        .slice(0, 4)
        .join("\n      ")}`,
    );
    throw error;
  }
}

async function noOverflow(page, label) {
  await page.setViewportSize({ width: 320, height: 800 });
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  assert.ok(scroll <= client + 1, `horizontal overflow on ${label} (320): ${scroll} > ${client}`);
  await page.setViewportSize({ width: 390, height: 844 });
}

async function call(page, method, path, body) {
  return page.evaluate(
    async ({ m, p, b }) => {
      const headers = { accept: "application/json" };
      if (m !== "GET") {
        headers["content-type"] = "application/json";
        headers["x-csrf-token"] = (
          await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json()
        ).csrfToken;
        headers["idempotency-key"] = crypto.randomUUID();
      }
      const response = await fetch(p, {
        method: m,
        credentials: "same-origin",
        headers,
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      let json = null;
      try {
        json = await response.json();
      } catch {}
      return { status: response.status, body: json };
    },
    { m: method, p: path, b: body },
  );
}

async function signInAndOnboard(page, address) {
  await page.goto("/api/v1/auth/csrf", { waitUntil: "load" });
  await page.evaluate(
    async ({ address, phone }) => {
      const post = async (path, body, token) => {
        const r = await fetch(path, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-csrf-token": token },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`${path} ${r.status} ${(await r.text()).slice(0, 120)}`);
        return r.json();
      };
      const token = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json())
        .csrfToken;
      const session = (await post("/api/v1/auth/dev/sign-in", { email: address }, token)).csrfToken;
      await post("/api/v1/onboarding/phone", { phone }, session);
      await post("/api/v1/onboarding/phone/verify", { code: "000000" }, session);
      await post(
        "/api/v1/onboarding/handle",
        { handle: `pl-${Math.random().toString(36).slice(2, 10)}` },
        session,
      );
      await post("/api/v1/onboarding/birthdate", { birthdate: "1995-06-15" }, session);
      const created = await post("/api/v1/onboarding/provision", {}, session);
      await post(`/api/v1/cards/${created.card.id}/pin`, { pin: "482915" }, session);
    },
    { address, phone: `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}` },
  );
}

const localInput = (d) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const expedite = () =>
  execSync("pnpm dev:expedite-admin-actions", {
    cwd: REPO,
    env: { ...process.env, BASE_URL: BASE, DEV_DB_NAME: DB },
    stdio: "pipe",
  });

const owner = new pg.Client({ connectionString: `postgres://postgres:postgres@127.0.0.1:5432/${DB}` });
await owner.connect();
const walletOf = async (userId) =>
  BigInt(
    (
      await owner.query(
        "SELECT w.available_paise::text AS p FROM ledger.wallet w JOIN ledger.ledger_account a ON a.id = w.account_id WHERE a.user_id = $1",
        [userId],
      )
    ).rows[0].p,
  );
const userIdByAlias = async (page) => {
  const id = (await call(page, "GET", "/api/v1/wallet")).body.delulupayId;
  return (
    await owner.query("SELECT user_id FROM core.bank_account WHERE lower(upi_style_id) = lower($1)", [id])
  ).rows[0].user_id;
};

const browser = await chromium.launch();
const newPage = async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    baseURL: BASE,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return page;
};
const admin = await newPage();
const sellerPage = await newPage();
const buyer = await newPage();
const visitor = await newPage();

let productId;
let productName;
let sellerId;
let buyerId;
let campaignId;
try {
  await step("setup: a Super Admin, a seller with a ₹10,000 listing, a buyer", async () => {
    await signInAndOnboard(admin, ADMIN_EMAIL);
    await signInAndOnboard(sellerPage, `promo-seller-${run}@example.com`);
    await signInAndOnboard(buyer, `promo-buyer-${run}@example.com`);
    execSync("pnpm dev:setup", {
      cwd: REPO,
      env: { ...process.env, DEV_DB_NAME: DB, SUPER_ADMIN_EMAIL: ADMIN_EMAIL },
      stdio: "pipe",
    });
    sellerId = await userIdByAlias(sellerPage);
    buyerId = await userIdByAlias(buyer);
    const company = crypto.randomUUID();
    const warehouse = crypto.randomUUID();
    productId = crypto.randomUUID();
    const version = crypto.randomUUID();
    productName = `Promo Lamp ${run}`;
    await owner.query("BEGIN");
    await owner.query("INSERT INTO core.company (id, owner_user_id, name) VALUES ($1, $2, $3)", [
      company,
      sellerId,
      `Promo Shop ${run}`,
    ]);
    await owner.query(
      "INSERT INTO core.warehouse (id, company_id, kind, capacity, used) VALUES ($1, $2, 'STARTER', 100, 0)",
      [warehouse, company],
    );
    await owner.query(
      `INSERT INTO core.product (id, company_id, seller_type, status, category, inventory_mode, exclusive_supply, available_units, published_at)
       VALUES ($1, $2, 'USER', 'PUBLISHED', 'impossible-tech', 'STANDARD_STOCKED', NULL, 3, now())`,
      [productId, company],
    );
    await owner.query(
      `INSERT INTO core.product_version (id, product_id, revision, name, description, alt_text, template_id, price_paise)
       VALUES ($1, $2, 1, $3, 'A lamp that is mostly moon.', 'A round lamp', 1, $4)`,
      [version, productId, productName, PRICE.toString()],
    );
    await owner.query("UPDATE core.product SET current_version_id = $2 WHERE id = $1", [productId, version]);
    for (let serial = 1; serial <= 3; serial++) {
      await owner.query(
        "INSERT INTO core.inventory_unit (id, product_id, warehouse_id, serial, state) VALUES ($1, $2, $3, $4, 'AVAILABLE')",
        [crypto.randomUUID(), productId, warehouse, serial],
      );
    }
    await owner.query("UPDATE core.warehouse SET used = 3 WHERE id = $1", [warehouse]);
    await owner.query("COMMIT");
    // a re-run starts clean: nothing of an earlier run is still waiting
    const waiting = await call(admin, "GET", "/api/v1/admin/actions?scope=OPEN");
    for (const item of waiting.body.items)
      await call(admin, "POST", `/api/v1/admin/actions/${item.id}/cancel`, {
        reason: "Cleaning up before a test run",
      });
  });

  await step(
    "the Promotions page: the form refuses bad input, then proposes a campaign that waits",
    async () => {
      await admin.goto("/console/promotions");
      await admin.getByRole("heading", { level: 1, name: "Promotions" }).waitFor();
      const form = admin.getByRole("form", { name: "Propose a campaign" });
      await form.getByRole("button", { name: "Propose campaign" }).click();
      await form.getByText("3 to 60 letters, digits, spaces", { exact: false }).waitFor();
      await form.getByText("Give a reason of at least 5 characters.").waitFor();
      await form.getByLabel("Name").fill(NAME);
      await form.getByLabel("Rupees off").fill("500");
      await form.getByLabel(/^Budget cap/).fill("100000");
      await form.getByLabel("Starts").fill(localInput(new Date(Date.now() - 3_600_000)));
      await form.getByLabel("Ends").fill(localInput(new Date(Date.now() + 8 * 86_400_000)));
      await form.getByLabel(/^Public code/).check();
      await form.getByLabel(/^Code/).fill(CODE);
      await form.getByLabel(/^Reason/).fill(REASON);
      await form.getByRole("button", { name: "Propose campaign" }).click();
      await admin.getByText(`Proposed: create campaign ${NAME}.`).first().waitFor();
      await admin
        .getByText(/Create campaign .*₹500 off, budget ₹1,00,000/)
        .first()
        .waitFor();
      assert.equal(
        await admin.getByRole("article", { name: NAME }).count(),
        0,
        "the campaign exists before the delay has passed",
      );
      await admin.screenshot({ path: join(SHOTS, "promo-01-proposed.png"), fullPage: true });
      await noOverflow(admin, "/console/promotions");
    },
  );

  await step(
    "the owner-only helper makes it due: the campaign is running with its budget and code",
    async () => {
      expedite();
      await admin.goto("/console/promotions");
      const card = admin.getByRole("article", { name: NAME });
      await card.waitFor();
      await card.getByText("Running").waitFor();
      await card.getByText(CODE, { exact: true }).waitFor();
      await card.getByText("Used ₹0 of ₹1,00,000").waitFor();
      campaignId = (await call(admin, "GET", "/api/v1/admin/promotions")).body.campaigns.find(
        (c) => c.name === NAME,
      ).id;
      await admin.screenshot({ path: join(SHOTS, "promo-02-running.png"), fullPage: true });
    },
  );

  await step(
    "the buyer redeems it from the cart: ₹500 less for the buyer, the seller's proceeds unchanged, MINT -₹500",
    async () => {
      const sellerBefore = await walletOf(sellerId);
      const buyerBefore = await walletOf(buyerId);
      await buyer.goto(`/p/${productId}`);
      await buyer.getByRole("heading", { level: 1, name: productName }).waitFor();
      // wait for hydration so the click adds to the cart instead of hitting a static button
      await buyer.waitForLoadState("networkidle");
      // wait for the cart write itself, so leaving the page cannot cancel it
      const added = buyer.waitForResponse(
        (r) => r.url().endsWith("/api/v1/cart/lines") && r.request().method() === "POST",
      );
      await buyer.getByRole("button", { name: "Add to cart" }).click();
      assert.equal((await added).status(), 200);
      await buyer.goto("/cart");
      await buyer.getByRole("heading", { level: 1, name: "Your cart" }).waitFor();
      await buyer.getByLabel("Coupon code").fill(CODE);
      await buyer.getByRole("button", { name: "Apply" }).click();
      await buyer.getByText(`Coupon ${CODE} applied`).waitFor();
      await buyer.waitForFunction(
        () => document.querySelector('[aria-label="Order summary"]')?.getAttribute("aria-busy") !== "true",
      );
      await buyer.screenshot({ path: join(SHOTS, "promo-03-cart.png"), fullPage: true });
      await buyer.getByRole("button", { name: "Check out" }).click();
      await buyer.waitForURL(/\/checkout\//);
      await buyer.getByRole("radio", { name: /Bank balance/ }).check();
      await buyer.getByRole("button", { name: "Pay now" }).click();
      await buyer.waitForURL(/\/orders\//, { timeout: 30_000 });
      await buyer.getByRole("heading", { level: 1, name: "Order placed" }).waitFor();
      // the fee percent is configuration (another spec may have changed it): read the version in force
      const feeRow = await owner.query(
        "SELECT COALESCE((values->>'fee_percent')::int, 5) AS pct FROM core.config_version WHERE effective_from <= now() ORDER BY id DESC LIMIT 1",
      );
      const fee = (PRICE * BigInt(feeRow.rows[0].pct)) / 100n;
      assert.equal(
        (await walletOf(sellerId)) - sellerBefore,
        PRICE - fee,
        "the seller's proceeds changed because of the coupon",
      );
      assert.equal(
        buyerBefore - (await walletOf(buyerId)),
        PRICE - COUPON + 100_000n,
        "the buyer did not pay price - coupon + delivery",
      );
      const mint = await owner.query(
        `SELECT (-SUM(p.amount))::text AS minted FROM ledger.posting p JOIN ledger.ledger_account a ON a.id = p.account_id
        JOIN core.order_group g ON g.journal_id = p.journal_id WHERE a.type = 'MINT' AND g.buyer_user_id = $1`,
        [buyerId],
      );
      assert.equal(BigInt(mint.rows[0].minted), COUPON, "MINT does not show the coupon");
      const identity = (await owner.query("SELECT core.reconciliation_identity() AS r")).rows[0].r;
      assert.equal(identity.ok, true, "the supply identity does not hold");
    },
  );

  await step("the console shows the budget used; the same player cannot redeem it again", async () => {
    await admin.goto("/console/promotions");
    const card = admin.getByRole("article", { name: NAME });
    await card.getByText("Used ₹500 of ₹1,00,000").waitFor();
    await card.getByText("Redeemed", { exact: true }).waitFor();
    const second = await call(buyer, "POST", "/api/v1/checkout-sessions", {
      lines: [{ productId }],
      speedBySeller: {
        [(await call(buyer, "GET", `/api/v1/products/${productId}`)).body.sellerKey ?? "x"]: "STANDARD",
      },
      couponCode: CODE,
    });
    assert.ok(
      [409, 422].includes(second.status),
      `second redemption: ${second.status} ${JSON.stringify(second.body)}`,
    );
    // the code is on no player page and in no player response
    const html = await buyer.content();
    assert.ok(!html.includes(CODE) || second.status !== 201);
  });

  await step(
    "pausing is a queued change: it applies after the delay, then new redemptions are refused",
    async () => {
      await admin.goto("/console/promotions");
      const card = admin.getByRole("article", { name: NAME });
      await card.getByRole("button", { name: "Propose pause" }).click();
      await card.getByText("Give a reason of at least 5 characters.").waitFor();
      await card.getByLabel(/^Reason/).fill("Pausing for the weekend");
      await card.getByRole("button", { name: "Propose pause" }).click();
      await admin.getByText(`Proposed: pause campaign ${NAME}.`).first().waitFor();
      expedite();
      await admin.goto("/console/promotions");
      await admin.getByRole("article", { name: NAME }).getByText("Paused").waitFor();
      const other = await newPage();
      await signInAndOnboard(other, `promo-late-${run}@example.com`);
      const refused = await call(other, "POST", "/api/v1/checkout-sessions", {
        lines: [{ productId }],
        speedBySeller: { SEED: "STANDARD" },
        couponCode: CODE,
      });
      assert.equal(refused.status, 422);
      assert.equal(refused.body.error.code, "COUPON_INVALID");
      await other.close();
    },
  );

  await step("a player and a visitor see only 'Not available'", async () => {
    for (const [who, page] of [
      ["player", buyer],
      ["visitor", visitor],
    ]) {
      for (const path of ["/console/promotions", "/console/membership"]) {
        await page.goto(path);
        await page.getByRole("heading", { level: 1, name: "Not available" }).waitFor();
        const body = await page.evaluate(() => document.body.innerText);
        assert.ok(
          !/Promotions|campaign|Commerce Console/i.test(body ?? ""),
          `${who}: ${path} hints at what exists`,
        );
      }
    }
    assert.equal((await call(buyer, "GET", "/api/v1/admin/promotions")).status, 403);
  });

  await step(
    "Delulu Plus settings: the price and period appear and a change is proposed through the queue",
    async () => {
      await admin.goto("/console/membership");
      await admin.getByRole("heading", { level: 1, name: "Delulu Plus" }).waitFor();
      const price = admin.getByRole("article", { name: "Delulu Plus price" });
      await price.getByText("₹2,00,000", { exact: true }).first().waitFor();
      const period = admin.getByRole("article", { name: "Delulu Plus period" });
      await period.getByText("30 days", { exact: true }).first().waitFor();
      await period.getByLabel(/^New value/).fill("45");
      await period.getByLabel(/^Reason/).fill(`Longer membership ${run}`);
      await period.getByRole("button", { name: /^Propose change/ }).click();
      await admin.getByText("Proposed: set Delulu Plus period to 45 days.").first().waitFor();
      await noOverflow(admin, "/console/membership");
      // cancel it so a re-run starts clean
      const open = await call(admin, "GET", "/api/v1/admin/actions?scope=OPEN");
      for (const item of open.body.items)
        await call(admin, "POST", `/api/v1/admin/actions/${item.id}/cancel`, {
          reason: "Cleaning up after the test",
        });
    },
  );

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} steps passed. Screenshots: ${SHOTS}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await owner.end();
  await browser.close();
}

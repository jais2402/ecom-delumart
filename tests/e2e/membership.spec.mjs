// End-to-end Delulu Plus against a running dev server (AUTH_PROVIDER=dev), docs/decisions.md #18:
//   node tests/e2e/membership.spec.mjs            (BASE_URL defaults to http://localhost:3700)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
//
// A visitor sees the public Membership page (price, period, benefits, delivery fees) with no status and an
// invitation to sign in. A new player sees "Not a member", no badge, and a Standard delivery fee at checkout; buys
// Delulu Plus from the bank balance (exactly the price leaves the wallet), sees the status, the badge and free
// Standard delivery at checkout, and cannot buy again until the renewal opens. A second player pays with the card
// and the game PIN (a wrong PIN first: nothing is charged). No horizontal overflow at 320px.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL ?? "http://localhost:3700").replace(/\/$/, "");
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-e2e-membership-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const PIN = "482915";
const WRONG_PIN = "135790";
const run = Math.random().toString(36).slice(2, 10);
const PRICE = 20_000_000n; // ₹2 lakh
const FEE = 100_000n; // the Standard delivery fee, ₹1,000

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
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const { scroll, client } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    assert.ok(scroll <= client + 1, `horizontal overflow on ${label} (${width}): ${scroll} > ${client}`);
  }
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

async function signUp(page, email) {
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: /Email me a sign-in link|Sign in locally/ }).click();
  await page.waitForURL(/\/onboarding\/phone/);
  await page
    .getByLabel("Mobile number (India)")
    .fill(`9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`);
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.waitForURL(/\/onboarding\/verify/);
  await page.getByLabel("6-digit verification code").fill("000000");
  await page.getByRole("button", { name: "Verify code" }).click();
  await page.waitForURL(/\/onboarding\/handle/);
  await page.getByLabel("Username").fill(`pl-${Math.random().toString(36).slice(2, 10)}`);
  await page.getByText(/is available\./).waitFor();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL(/\/onboarding\/birthdate/);
  await page.getByLabel("Day").selectOption("15");
  await page.getByLabel("Month").selectOption({ label: "June" });
  await page.getByLabel("Year").selectOption("1995");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL(/\/onboarding\/pin/);
  await page.getByLabel("Game PIN", { exact: true }).fill(PIN);
  await page.getByLabel("Confirm game PIN").fill(PIN);
  await page.getByRole("button", { name: "Save PIN" }).click();
  await page.waitForURL(/\/onboarding\/done/);
}

const balanceOf = async (page) => BigInt((await call(page, "GET", "/api/v1/wallet")).body.balancePaise);
const formatRupees = (paise) => `₹${(paise / 100n).toLocaleString("en-IN")}`;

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
const visitor = await newPage();
const alice = await newPage();
const bob = await newPage();

let product;
try {
  await step(
    "a visitor sees the public plan: price, period, benefits, fees; no status; an invitation to sign in",
    async () => {
      const res = await fetch(`${BASE}/api/v1/catalog?limit=10`);
      product = (await res.json()).items[0];
      assert.ok(product, "catalog is empty (run pnpm dev:setup)");
      await visitor.goto("/membership");
      await visitor.getByRole("heading", { level: 1, name: "Delulu Plus" }).waitFor();
      await visitor.getByText("₹2,00,000", { exact: false }).first().waitFor();
      await visitor.getByText("30 days", { exact: false }).first().waitFor();
      for (const title of [
        "Free Standard delivery",
        "Free Express delivery",
        "Half-price Zap delivery",
        "A profile badge",
      ]) {
        await visitor.getByText(title, { exact: true }).waitFor();
      }
      await visitor.getByRole("table").getByText("Standard", { exact: true }).waitFor();
      await visitor.getByRole("link", { name: "Sign in" }).first().waitFor();
      await visitor.getByText("Fictional money", { exact: false }).first().waitFor();
      const html = await (await fetch(`${BASE}/membership`)).text();
      assert.ok(!/Not a member|days left/.test(html), "the public HTML carries someone's status");
      const plan = await fetch(`${BASE}/api/v1/membership-plan`);
      assert.equal(plan.status, 200);
      assert.match(plan.headers.get("cache-control") ?? "", /^public, s-maxage=30$/);
      await noOverflow(visitor, "/membership (visitor)");
      await visitor.screenshot({ path: join(SHOTS, "membership-01-public.png"), fullPage: true });
    },
  );

  await step("a new player: not a member, no badge, and a Standard delivery fee at checkout", async () => {
    await signUp(alice, `plus-a-${run}@example.com`);
    await alice.goto("/account/profile");
    await alice.getByRole("heading", { level: 1, name: "Profile" }).waitFor();
    await alice.waitForTimeout(500);
    assert.equal(await alice.getByLabel("Delulu Plus member").count(), 0, "a non-member shows the badge");
    const quote = await call(alice, "POST", "/api/v1/checkout-sessions", {
      lines: [{ productId: product.id }],
      speedBySeller: { [product.sellerKey ?? "SEED"]: "STANDARD" },
    });
    assert.equal(quote.status, 201, JSON.stringify(quote.body));
    const seller = quote.body.sellers[0];
    assert.equal(BigInt(seller.deliveryFeePaise), FEE, "a non-member pays the Standard fee");
    await alice.goto("/membership");
    await alice.getByText("You are not a Delulu Plus member yet.").waitFor();
    await alice.getByRole("link", { name: "Get Delulu Plus" }).waitFor();
  });

  let before;
  await step(
    "buying with the bank balance: exactly the price leaves the wallet; the page shows the receipt",
    async () => {
      await alice.goto("/account/membership");
      await alice.getByRole("heading", { level: 1, name: "Delulu Plus" }).waitFor();
      await alice.getByText("Not a member").first().waitFor();
      const buy = alice.getByRole("region", { name: "Get Delulu Plus" });
      await buy.waitFor();
      await noOverflow(alice, "/account/membership (buy)");
      await alice.screenshot({ path: join(SHOTS, "membership-02-buy.png"), fullPage: true });
      before = await balanceOf(alice);
      await buy.getByRole("radio", { name: /Bank balance/ }).check();
      await buy.getByRole("button", { name: /^Pay .*get Delulu Plus$/ }).click();
      await alice.getByText("Welcome to Delulu Plus", { exact: true }).waitFor();
      await alice.getByText(/Payment reference DLP-/).waitFor();
      assert.equal(
        before - (await balanceOf(alice)),
        PRICE,
        "the wallet did not go down by exactly the price",
      );
      await alice.getByText("Active until", { exact: false }).first().waitFor();
      await alice.getByText("30 days left", { exact: false }).first().waitFor();
      // the purchase form is gone: one membership at a time
      assert.equal(await alice.getByRole("region", { name: "Get Delulu Plus" }).count(), 0);
      await alice.screenshot({ path: join(SHOTS, "membership-03-active.png"), fullPage: true });
    },
  );

  await step(
    "the Membership page and the profile show the status and the badge; a second purchase is refused",
    async () => {
      await alice.goto("/membership");
      await alice.getByText("Active", { exact: true }).first().waitFor();
      await alice.getByRole("link", { name: "Open your membership" }).waitFor();
      await alice.goto("/account/profile");
      await alice.getByLabel("Delulu Plus member").waitFor();
      await alice.goto("/account");
      await alice.getByLabel("Delulu Plus member").waitFor();
      const again = await call(alice, "POST", "/api/v1/memberships/quote");
      assert.equal(again.status, 409);
      assert.equal(again.body.error.code, "MEMBERSHIP_ACTIVE");
      await alice.goto("/account/membership");
      await alice.getByText(/Renewal opens on/).waitFor();
      await noOverflow(alice, "/account/membership (active)");
      const status = await call(alice, "GET", "/api/v1/memberships");
      assert.equal(status.body.state, "ACTIVE");
      assert.equal(status.body.member, true);
    },
  );

  await step(
    "a member pays no Standard delivery fee at checkout, and a first look at the cart shows it",
    async () => {
      const quote = await call(alice, "POST", "/api/v1/checkout-sessions", {
        lines: [{ productId: product.id }],
        speedBySeller: { [product.sellerKey ?? "SEED"]: "STANDARD" },
      });
      assert.equal(quote.status, 201, JSON.stringify(quote.body));
      assert.equal(
        BigInt(quote.body.sellers[0].deliveryFeePaise),
        0n,
        "a member still pays the Standard fee",
      );
      await alice.goto(`/p/${product.id}`);
      await alice.getByRole("heading", { level: 1, name: product.name }).waitFor();
      await alice.getByRole("button", { name: "Buy now" }).click();
      await alice.waitForURL(/\/checkout\//);
      await alice.getByRole("heading", { level: 2, name: "Delivery", exact: true }).waitFor();
      const standard = alice.getByRole("radio", { name: /Standard/ });
      await standard.waitFor();
      const label = await standard.evaluate((el) => el.closest("label")?.textContent ?? "");
      assert.match(label, /Free/, `Standard is not shown as free: ${label}`);
      await alice.screenshot({ path: join(SHOTS, "membership-04-free-delivery.png"), fullPage: true });
    },
  );

  await step("card payment: a wrong PIN charges nothing, the right PIN buys Delulu Plus", async () => {
    await signUp(bob, `plus-b-${run}@example.com`);
    await bob.goto("/account/membership");
    const buy = bob.getByRole("region", { name: "Get Delulu Plus" });
    await buy.waitFor();
    await buy.getByRole("radio", { name: /Delulu Card/ }).check();
    const start = await balanceOf(bob);
    await buy.getByRole("button", { name: /^Pay .*get Delulu Plus$/ }).click();
    await bob.getByLabel("Delulu PIN (game only)").waitFor();
    await bob.getByLabel("Delulu PIN (game only)").fill(WRONG_PIN);
    await bob.getByRole("button", { name: "Pay", exact: true }).click();
    await bob.getByText(/That PIN is not right/).waitFor();
    assert.equal(await balanceOf(bob), start, "a wrong PIN charged something");
    await bob.getByLabel("Delulu PIN (game only)").fill(PIN);
    await bob.getByRole("button", { name: "Pay", exact: true }).click();
    await bob.getByText("Welcome to Delulu Plus", { exact: true }).waitFor();
    assert.equal(start - (await balanceOf(bob)), PRICE);
    await noOverflow(bob, "/account/membership (after card)");
  });

  await step(
    "a membership is no sale: Alice's wallet statement shows one payment, and no order exists",
    async () => {
      const orders = await call(alice, "GET", "/api/v1/orders");
      assert.equal(orders.body.items.length, 0, "buying Plus created an order");
      const statement = await call(alice, "GET", "/api/v1/statement");
      const paid = statement.body.items.filter((i) => i.amountPaise === `-${PRICE}`);
      assert.equal(paid.length, 1, "exactly one ₹2 lakh payment expected");
      assert.ok(!JSON.stringify(statement.body).includes("@"), "the statement carries an email");
    },
  );

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} steps passed. Screenshots: ${SHOTS}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}

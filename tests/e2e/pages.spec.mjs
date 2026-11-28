// Every-page sweep against a running dev server (AUTH_PROVIDER=dev):
//   node tests/e2e/pages.spec.mjs          (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner.
//
// Prerequisites: a fresh dev database (`pnpm dev:setup`) and `pnpm dev` running with
// RATE_LIMIT_MULTIPLIER=50. The spec makes its own accounts through the dev sign-in and onboarding
// API (a buyer, a seller with a shop and a listing, a newcomer who is mid-onboarding) and a Super
// Admin (E2E_ADMIN_EMAIL, or a fresh address, then `SUPER_ADMIN_EMAIL=<it> pnpm dev:setup`, which
// uses DEV_DB_NAME like the other specs). Listings are published by the job runner (see team.spec).
//
// What it does
//  1. Route inventory: reads apps/web/src/app/**/page.tsx and FAILS when a page route is missing from
//     the lists below (a new page must be added here) or a listed route no longer exists.
//  2. Sweeps every listed page at 1280x900 and 390x844, grouped by who may see it:
//       public (visitor), signed-in buyer, newcomer (mid-onboarding), seller (/studio), Super Admin
//       (/console), and the "Not available" view of /console for a player and for a visitor.
//  3. For each page and viewport it checks:
//       - HTTP status < 400 (the deliberate not-found pages must be 404) and no Next.js error
//         overlay or boundary text ("Application error", "Unhandled Runtime Error", "Something went wrong");
//       - an h1 exists (and its text where the page has a fixed one);
//       - no uncaught page errors and no console errors, except the documented noise in KNOWN_NOISE;
//       - no horizontal overflow (scrollWidth <= innerWidth + 1);
//       - no broken images (every visible img complete with naturalWidth > 0);
//       - no same-origin response with status >= 500;
//       - focus: a heading or main focused on load (tabindex -1) shows no outline; the first Tab
//         lands on a control with a visible focus indicator (outline or box-shadow ring);
//       - private pages answer with Cache-Control containing no-store (the document response).
//  4. Prints one PASS/FAIL line per page and viewport, a total, and saves a screenshot of each into
//     SHOT_DIR. Exit code 1 on any failure.
//
// A failing page does not stop the sweep: every page is visited, then the failures are listed.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APP_DIR = join(REPO, "apps/web/src/app");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-pages-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const VIEWPORTS = [
  { name: "1280x900", width: 1280, height: 900 },
  { name: "390x844", width: 390, height: 844 },
];

// Letters only: random digits can trip text screening.
const letters = (n) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const tag = letters(8);
const phone = () => `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const email = (who) => `${who}-${tag}@example.com`;
const HANDLE = `lamps-${tag}`;
const SHOP_NAME = `Lamp Shop ${tag}`;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? email("admin");
const PIN = "482915";

// Console messages that are known, harmless noise. Anything else is a failure. Each entry says why.
// Same-origin responses with status >= 500 are checked separately and never allowed.
const KNOWN_NOISE = [
  {
    pattern: /Failed to load resource: the server responded with a status of (401|403|404)\b/,
    why: "Chromium logs every 4xx subresource or API answer. 401 is a visitor asking for /api/v1/me or a private read; 403 and 404 are the deliberate answers of an admin API to a non-admin (console pages then show Not available) and the 404 of the not-found pages themselves.",
  },
];
const noiseSeen = new Map(); // message -> { count, why }

// ---------------------------------------------------------------------------------------------
// Route inventory

/** Every app route that has a page.tsx, e.g. "/c/[category]" ("(group)" folders do not count). */
function routesOnDisk() {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "page.tsx") {
        const segments = relative(APP_DIR, dirname(full))
          .split(sep)
          .filter((s) => s !== "" && !(s.startsWith("(") && s.endsWith(")")));
        found.push(`/${segments.join("/")}`);
      }
    }
  };
  walk(APP_DIR);
  return found.sort();
}

// ---------------------------------------------------------------------------------------------
// The page lists. `route` is the page.tsx route; `path` is the address visited (a function when it
// needs data made during setup). `private` pages must answer Cache-Control: private, no-store.
// `status: 404` marks a deliberate not-found page. `h1` is a pattern the first h1 must match;
// `notH1` one it must not (a Super Admin must never see "Not available").

const PUBLIC = [
  { route: "/", path: "/", label: "home" },
  { route: "/c/[category]", path: (s) => `/c/${s.category}`, label: "category" },
  {
    route: "/c/[category]",
    path: (s) => `/c/${s.category}?sub=more-${s.category}`,
    label: "category, one sub-category (decision #27)",
  },
  { route: "/p/[id]", path: (s) => `/p/${s.product.id}`, label: "product" },
  {
    route: "/search",
    path: (s) => `/search?q=${encodeURIComponent(s.searchTerm)}`,
    label: "search with results",
  },
  { route: "/search", path: "/search?q=zzqxjvkw", label: "search without results" },
  { route: "/search", path: "/search", label: "search without a query" },
  { route: "/deals", path: "/deals", label: "deals" },
  { route: "/help", path: "/help", label: "help" },
  // decision #27: the "Contact us" form (public; the page reads the session in the browser only)
  { route: "/contact", path: "/contact", label: "contact us" },
  { route: "/legal/terms", path: "/legal/terms", label: "terms" },
  { route: "/legal/privacy", path: "/legal/privacy", label: "privacy" },
  { route: "/legal/research", path: "/legal/research", label: "research notice" },
  { route: "/design-system", path: "/design-system", label: "design system" },
  { route: "/sign-in", path: "/sign-in", private: true, label: "sign in" },
  { route: "/sign-in/confirm", path: "/sign-in/confirm", private: true, label: "sign in: finish (no link)" },
  {
    route: "/sign-in/continue",
    path: "/sign-in/continue",
    private: true,
    settles: true,
    label: "sign in: continue",
  },
  { route: "/sell", path: "/sell", private: true, label: "sell, signed out" },
  { route: "/store/[handle]", path: (s) => `/store/${s.handle}`, label: "store page" },
  { route: "/membership", path: "/membership", label: "membership, signed out" },
  {
    route: "/p/[id]",
    path: "/p/00000000-0000-4000-8000-000000000000",
    status: 404,
    label: "product not found",
  },
  { route: "/c/[category]", path: "/c/no-such-department", status: 404, label: "category not found" },
  { route: "/store/[handle]", path: "/store/no-such-shop-anywhere", status: 404, label: "store not found" },
  { route: "/no-such-page", path: "/no-such-page", status: 404, label: "not-found page" },
];

const BUYER = [
  { route: "/account", path: "/account", private: true },
  { route: "/account/addresses", path: "/account/addresses", private: true },
  {
    route: "/account/addresses",
    path: "/account/addresses?add=1",
    private: true,
    label: "addresses: add form",
  },
  { route: "/account/bank-inbox", path: "/account/bank-inbox", private: true },
  { route: "/account/blocks", path: "/account/blocks", private: true },
  { route: "/account/cards", path: "/account/cards", private: true },
  { route: "/account/collection", path: "/account/collection", private: true },
  { route: "/account/membership", path: "/account/membership", private: true },
  { route: "/account/orders", path: "/account/orders", private: true },
  { route: "/account/payments", path: "/account/payments", private: true },
  { route: "/account/profile", path: "/account/profile", private: true },
  { route: "/account/reports", path: "/account/reports", private: true },
  { route: "/account/saved", path: "/account/saved", private: true },
  { route: "/account/team", path: "/account/team", private: true },
  { route: "/account/wallet", path: "/account/wallet", private: true },
  { route: "/cart", path: "/cart", private: true, label: "cart with items" },
  // a quote lives five minutes: a fresh checkout session is made for each visit
  {
    route: "/checkout/[sessionId]",
    path: (s) => s.freshCheckoutPath(),
    private: true,
    label: "checkout session",
  },
  {
    route: "/orders/[id]",
    path: (s) => `/orders/${s.orderId}`,
    private: true,
    label: "order after a balance purchase",
  },
  // /workspace is a signed-in page (a worker's drafts); it is not in PRIVATE_PAGE_PREFIXES, see the report
  { route: "/workspace", path: "/workspace", private: true, label: "workspace (not on a team)" },
  { route: "/membership", path: "/membership", label: "membership, signed in" },
  { route: "/sell", path: "/sell", private: true, label: "sell, signed in" },
  { route: "/sell/passport", path: "/sell/passport", private: true },
  { route: "/sell/register", path: "/sell/register", private: true },
  { route: "/sell/shop", path: "/sell/shop", private: true, label: "shop home, no shop yet" },
];

// A signed-in account that has not finished onboarding: each step's page is visited in the state in
// which it is shown, then `after` moves the account to the next step through the API.
const NEWCOMER = [
  { route: "/onboarding/phone", path: "/onboarding/phone", private: true, after: "phone" },
  { route: "/onboarding/verify", path: "/onboarding/verify", private: true, after: "verify" },
  { route: "/onboarding/handle", path: "/onboarding/handle", private: true, after: "handle" },
  { route: "/onboarding/birthdate", path: "/onboarding/birthdate", private: true, after: "birthdate" },
  { route: "/onboarding/pin", path: "/onboarding/pin", private: true, after: "pin" },
  { route: "/onboarding/done", path: "/onboarding/done", private: true },
];

const SELLER = [
  { route: "/studio", path: "/studio", private: true },
  { route: "/studio/new", path: "/studio/new", private: true },
  {
    route: "/studio/[id]",
    path: (s) => `/studio/${s.liveId}`,
    private: true,
    label: "studio listing (published)",
  },
  {
    route: "/studio/[id]",
    path: (s) => `/studio/${s.draftId}`,
    private: true,
    label: "studio listing (draft)",
  },
  { route: "/studio/analytics", path: "/studio/analytics", private: true },
  { route: "/studio/appeals", path: "/studio/appeals", private: true },
  { route: "/studio/coupons", path: "/studio/coupons", private: true },
  { route: "/studio/earnings", path: "/studio/earnings", private: true },
  { route: "/studio/inventory", path: "/studio/inventory", private: true },
  { route: "/studio/orders", path: "/studio/orders", private: true },
  {
    route: "/studio/orders/[id]",
    path: (s) => `/studio/orders/${s.sellerOrderRef}`,
    private: true,
    label: "studio order",
  },
  { route: "/studio/overview", path: "/studio/overview", private: true },
  { route: "/studio/pricing", path: "/studio/pricing", private: true },
  { route: "/studio/products", path: "/studio/products", private: true },
  { route: "/studio/shipping", path: "/studio/shipping", private: true },
  { route: "/studio/team", path: "/studio/team", private: true },
  { route: "/sell", path: "/sell", private: true, label: "sell, shop owner" },
  { route: "/sell/shop", path: "/sell/shop", private: true, label: "shop home, shop owner" },
];

const CONSOLE_PAGES = [
  "/console/actions",
  "/console/analytics",
  "/console/analytics/places",
  "/console/analytics/top",
  "/console/configuration",
  "/console/membership",
  "/console/messages",
  "/console/moderation",
  "/console/payment-methods",
  "/console/promotions",
  "/console/reconciliation",
  "/console/reports",
  "/console/reviews",
  "/console/store-news",
];
const NOT_AVAILABLE = /^Not available$/i;
const ADMIN = CONSOLE_PAGES.map((p) => ({ route: p, path: p, private: true, notH1: NOT_AVAILABLE }));
const PLAYER_CONSOLE = CONSOLE_PAGES.map((p) => ({
  route: p,
  path: p,
  private: true,
  h1: NOT_AVAILABLE,
  label: `${p} (player: not available)`,
}));
const VISITOR_CONSOLE = CONSOLE_PAGES.map((p) => ({
  route: p,
  path: p,
  private: true,
  h1: NOT_AVAILABLE,
  label: `${p} (visitor: not available)`,
}));

const GROUPS = [
  { name: "public", who: "visitor", entries: PUBLIC },
  { name: "signed-in buyer", who: "buyer", entries: BUYER },
  { name: "newcomer (mid-onboarding)", who: "newcomer", entries: NEWCOMER },
  { name: "seller (/studio)", who: "seller", entries: SELLER },
  { name: "Super Admin (/console)", who: "admin", entries: ADMIN },
  { name: "console, player", who: "buyer", entries: PLAYER_CONSOLE },
  { name: "console, visitor", who: "visitor", entries: VISITOR_CONSOLE },
];

// ---------------------------------------------------------------------------------------------
// Results

const results = []; // { name, ok }
const shots = [];
const failures = [];

function record(name, issues) {
  const ok = issues.length === 0;
  results.push({ name, ok });
  if (ok) console.log(`PASS  ${name}`);
  else {
    console.log(`FAIL  ${name}`);
    for (const issue of issues) console.log(`      - ${issue}`);
    failures.push({ name, issues });
  }
}

// ---------------------------------------------------------------------------------------------
// Browser helpers (conventions of team.spec.mjs: calls are made from the page so the cookies apply)

async function ensureOrigin(page) {
  if (!page.url().startsWith(BASE)) await page.goto("/api/v1/auth/csrf", { waitUntil: "load" });
}

async function call(page, method, path, body, extraHeaders = {}) {
  await ensureOrigin(page);
  return page.evaluate(
    async ({ m, p, b, h }) => {
      const headers = { accept: "application/json", ...h };
      if (m !== "GET") {
        headers["content-type"] = "application/json";
        headers["x-csrf-token"] = (
          await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json()
        ).csrfToken;
      }
      const response = await fetch(p, {
        method: m,
        credentials: "same-origin",
        headers,
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      const text = await response.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {}
      return { status: response.status, body: json, text };
    },
    { m: method, p: path, b: body, h: extraHeaders },
  );
}

const withKey = () => ({ "idempotency-key": globalThis.crypto.randomUUID() });

/** Dev sign-in only (the account may be new, or already finished). */
async function signIn(page, address) {
  await page.goto("/api/v1/auth/csrf", { waitUntil: "load" });
  await page.evaluate(async (who) => {
    const token = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json()).csrfToken;
    const r = await fetch("/api/v1/auth/dev/sign-in", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "x-csrf-token": token },
      body: JSON.stringify({ email: who }),
    });
    if (!r.ok) throw new Error(`sign-in ${r.status}`);
  }, address);
}

/** Sign in and finish onboarding through the API; an account that is already finished is left alone. */
async function signInAndOnboard(page, address, username = `pl-${letters(8)}`) {
  await signIn(page, address);
  const me = await call(page, "GET", "/api/v1/me");
  if (me.body?.onboarding?.pinSet) return;
  const steps = [
    ["/api/v1/onboarding/phone", { phone: phone() }],
    ["/api/v1/onboarding/phone/verify", { code: "000000" }],
    ["/api/v1/onboarding/handle", { handle: username }],
    ["/api/v1/onboarding/birthdate", { birthdate: "1995-06-15" }],
  ];
  for (const [path, body] of steps) {
    const r = await call(page, "POST", path, body);
    assert.ok(r.status < 300, `${path} answered ${r.status} ${r.text.slice(0, 120)}`);
  }
  const created = await call(page, "POST", "/api/v1/onboarding/provision", {});
  assert.ok(created.status < 300, `provision answered ${created.status}`);
  const pin = await call(page, "POST", `/api/v1/cards/${created.body.card.id}/pin`, { pin: PIN });
  assert.ok(pin.status < 300, `card pin answered ${pin.status}`);
}

async function until(fn, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

const listingBody = (name, priceRupees, quantity) => ({
  category: "impossible-tech",
  templateId: 120,
  altText: "A drawing of the product",
  priceRupees,
  inventoryMode: "STANDARD_STOCKED",
  quantity,
  name,
  description: "A small friendly thing that follows you around and does exactly one helpful trick.",
});

async function makeDraft(page, name, priceRupees, quantity) {
  const created = await call(
    page,
    "POST",
    "/api/v1/studio/products",
    listingBody(name, priceRupees, quantity),
  );
  assert.ok(created.status < 300, `create listing ${created.status} ${created.text.slice(0, 160)}`);
  return created.body.product.id;
}

async function makeListing(page, name, priceRupees, quantity) {
  const id = await makeDraft(page, name, priceRupees, quantity);
  const submitted = await call(page, "POST", `/api/v1/studio/products/${id}/submit`, {});
  assert.ok(submitted.status < 300, `submit listing ${submitted.status} ${submitted.text.slice(0, 160)}`);
  await until(
    async () =>
      (await call(page, "GET", `/api/v1/studio/products/${id}`)).body.product.status === "PUBLISHED",
    `${name} to be published (are DATABASE_URL_JOBS and JOBS_SIGNING_KEY in apps/web/.env.local?)`,
    60_000,
  );
  return id;
}

/** Opens a shop through the API flow of team.spec.mjs: passport quiz, saves, concept, quote, pay. */
async function openShop(page, products) {
  await call(page, "POST", "/api/v1/passport/quiz", {
    answers: { "q-money": "opt-money-play", "q-delivery": "opt-delivery-sim", "q-buyers": "opt-buyers-sim" },
  });
  for (const p of products.slice(0, 3)) await call(page, "POST", "/api/v1/saves", { productId: p.id });
  await call(page, "POST", "/api/v1/passport/concept", {
    concept: "A kettle that boils moonlight into tea.",
  });
  const quote = await call(page, "POST", "/api/v1/company/quote", {
    handle: HANDLE,
    displayName: SHOP_NAME,
    description: "A shop made by the every-page sweep.",
  });
  assert.equal(quote.status, 201, quote.text.slice(0, 160));
  const attempt = await call(page, "POST", `/api/v1/checkout-sessions/${quote.body.sessionId}/attempts`, {
    method: "BALANCE",
  });
  assert.equal(attempt.status, 201, attempt.text.slice(0, 160));
  const paid = await call(
    page,
    "POST",
    "/api/v1/company/register",
    { sessionId: quote.body.sessionId, attemptId: attempt.body.id },
    withKey(),
  );
  assert.ok(paid.status < 300, `register ${paid.status} ${paid.text.slice(0, 160)}`);
}

/** Pays for one product from the bank balance; returns the order group id. */
async function buyWithBalance(page, product) {
  const quote = await call(
    page,
    "POST",
    "/api/v1/checkout-sessions",
    { lines: [{ productId: product.id }], speedBySeller: { [product.sellerKey]: "STANDARD" } },
    withKey(),
  );
  assert.equal(quote.status, 201, `quote ${quote.status} ${quote.text.slice(0, 160)}`);
  const attempt = await call(page, "POST", `/api/v1/checkout-sessions/${quote.body.id}/attempts`, {
    method: "BALANCE",
  });
  assert.equal(attempt.status, 201, `attempt ${attempt.status} ${attempt.text.slice(0, 160)}`);
  const paid = await call(
    page,
    "POST",
    `/api/v1/checkout-sessions/${quote.body.id}/pay`,
    { attemptId: attempt.body.id },
    withKey(),
  );
  assert.ok(paid.status < 300, `pay ${paid.status} ${paid.text.slice(0, 160)}`);
  return paid.body.orderId;
}

// ---------------------------------------------------------------------------------------------
// The page check

/** Runs in the page: everything that can be read from the DOM in one go. */
function inspectPage() {
  const rect = (el) => el.getBoundingClientRect();
  const images = [...document.querySelectorAll("img")]
    .filter((img) => {
      const r = rect(img);
      const s = getComputedStyle(img);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    })
    .filter((img) => !(img.complete && img.naturalWidth > 0))
    .map((img) => (img.currentSrc || img.src || "(no src)").slice(0, 100));
  const overlays = [...document.querySelectorAll("nextjs-portal")]
    .map((p) => p.shadowRoot?.textContent ?? "")
    .join(" ");
  const scrolling = document.scrollingElement ?? document.documentElement;
  return {
    h1: document.querySelector("h1")?.textContent?.trim() ?? null,
    scrollWidth: scrolling.scrollWidth,
    innerWidth: window.innerWidth,
    brokenImages: images,
    text: `${document.body.textContent}\n${overlays}`,
  };
}

/** Runs in the page: the focused element, and whether it shows a focus ring. */
function describeFocus() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const s = getComputedStyle(el);
  const ring = (st) =>
    (st.outlineStyle !== "none" && Number.parseFloat(st.outlineWidth) > 0) ||
    (st.boxShadow && st.boxShadow !== "none");
  const article = el.closest("article");
  return {
    tag: el.tagName,
    tabindex: el.getAttribute("tabindex"),
    name: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40),
    ring: ring(s) || (article ? ring(getComputedStyle(article)) : false),
  };
}

const ERROR_TEXT = /Application error|Unhandled Runtime Error|Something went wrong/i;

/** Visits the page as `actor` at `viewport` and returns the list of problems (empty = pass). */
async function checkPage(actor, entry, viewport, state, index) {
  const issues = [];
  const { page } = actor;
  const col = { console: [], pageErrors: [], serverErrors: [] };
  actor.col = col;
  await page.setViewportSize({ width: viewport.width, height: viewport.height });

  const path = typeof entry.path === "function" ? await entry.path(state) : entry.path;
  let response = null;
  try {
    response = await page.goto(path, { waitUntil: "load" });
  } catch (error) {
    issues.push(`navigation failed: ${String(error?.message ?? error).split("\n")[0]}`);
  }

  // status and cache header of the document response
  if (response) {
    const wanted = entry.status ?? null;
    const status = response.status();
    if (wanted !== null ? status !== wanted : status >= 400) {
      issues.push(`HTTP ${status}, expected ${wanted ?? "< 400"}`);
    }
    if (entry.private) {
      const cache = response.headers()["cache-control"] ?? "(none)";
      if (!/no-store/i.test(cache)) issues.push(`private page without no-store: Cache-Control ${cache}`);
    }
  }

  // an h1 (client screens fill in after the first paint)
  let h1Found = true;
  await page
    .locator("h1")
    .first()
    .waitFor({ state: "attached", timeout: 20_000 })
    .catch(() => {
      h1Found = false;
    });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  if (entry.settles) await page.waitForTimeout(1500);
  if (h1Found && (entry.h1 || entry.notH1)) {
    // a console page decides in the browser whether the person may see it
    if (entry.h1) {
      await page
        .waitForFunction(
          ({ source }) =>
            new RegExp(source, "i").test(document.querySelector("h1")?.textContent?.trim() ?? ""),
          { source: entry.h1.source },
          { timeout: 15_000 },
        )
        .catch(() => {});
    }
  }

  // focus on load, before anything is clicked or scrolled
  const onLoad = await page.evaluate(describeFocus).catch(() => null);
  if (
    onLoad &&
    (/^H[1-6]$/.test(onLoad.tag) || onLoad.tag === "MAIN") &&
    onLoad.tabindex === "-1" &&
    onLoad.ring
  ) {
    issues.push(`<${onLoad.tag.toLowerCase()} tabindex=-1> focused on load shows a focus outline`);
  }

  // scroll through the page so lazy images load, then back to the top
  await page
    .evaluate(async () => {
      const step = Math.max(300, window.innerHeight - 100);
      const el = document.scrollingElement ?? document.documentElement;
      for (let y = 0; y < el.scrollHeight && y < 40_000; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 60));
      }
      window.scrollTo(0, 0);
    })
    .catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});

  const info = await page.evaluate(inspectPage).catch(() => null);
  if (!info) issues.push("page could not be inspected (navigated away?)");
  else {
    if (!h1Found || info.h1 === null) issues.push("no h1");
    else if (info.h1 === "") issues.push("the h1 is empty");
    if (entry.h1 && !entry.h1.test(info.h1 ?? "")) issues.push(`h1 is "${info.h1}", expected ${entry.h1}`);
    if (entry.notH1?.test(info.h1 ?? "")) issues.push(`h1 is "${info.h1}", which this role must not see`);
    if (!entry.allowErrorText && ERROR_TEXT.test(info.text)) {
      issues.push(`error text on the page: "${info.text.match(ERROR_TEXT)?.[0]}"`);
    }
    if (info.scrollWidth > info.innerWidth + 1) {
      issues.push(`horizontal overflow: scrollWidth ${info.scrollWidth} > innerWidth ${info.innerWidth}`);
    }
    for (const src of info.brokenImages) issues.push(`broken image: ${src}`);
  }

  // screenshot before the Tab press adds a focus ring to it
  const file = `${String(index).padStart(3, "0")}-${actor.name}-${path
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)}-${viewport.name}.png`;
  await page.screenshot({ path: join(SHOTS, file), fullPage: true }).catch(() => {});
  shots.push(join(SHOTS, file));

  // the first Tab press lands on a control with a visible focus indicator
  await page
    .evaluate(() => {
      const b = document.body;
      b.tabIndex = -1;
      b.focus();
      b.blur();
      b.removeAttribute("tabindex");
      window.scrollTo(0, 0);
    })
    .catch(() => {});
  await page.keyboard.press("Tab");
  const tabbed = await page.evaluate(describeFocus).catch(() => null);
  if (!tabbed) issues.push("Tab focused nothing");
  else if (tabbed.tag !== "NEXTJS-PORTAL" && !tabbed.ring) {
    issues.push(`Tab focused <${tabbed.tag.toLowerCase()}> "${tabbed.name}" with no visible focus outline`);
  }

  // console and network problems collected while the page loaded
  for (const message of col.console) {
    const known = KNOWN_NOISE.find((k) => k.pattern.test(message));
    if (known) {
      const seen = noiseSeen.get(message) ?? { count: 0, why: known.why };
      seen.count += 1;
      noiseSeen.set(message, seen);
    } else issues.push(`console error: ${message.slice(0, 200)}`);
  }
  for (const message of col.pageErrors) issues.push(`uncaught page error: ${message.slice(0, 200)}`);
  for (const url of col.serverErrors) issues.push(`same-origin response >= 500: ${url}`);
  return issues;
}

function watch(actor) {
  const { page } = actor;
  actor.col = { console: [], pageErrors: [], serverErrors: [] };
  page.on("console", (m) => {
    if (m.type() === "error") actor.col.console.push(m.text());
  });
  page.on("pageerror", (e) => actor.col.pageErrors.push(String(e?.message ?? e)));
  page.on("response", (r) => {
    if (r.status() >= 500 && r.url().startsWith(BASE))
      actor.col.serverErrors.push(`${r.status()} ${r.url()}`);
  });
}

// ---------------------------------------------------------------------------------------------
// Run

const listedRoutes = [...new Set(GROUPS.flatMap((g) => g.entries.map((e) => e.route)))].sort();
const diskRoutes = routesOnDisk();

record("every page.tsx route is in the sweep lists (new pages must be added to pages.spec.mjs)", [
  ...diskRoutes
    .filter((r) => !listedRoutes.includes(r))
    .map((r) => `route ${r} has a page.tsx but is not in the sweep lists`),
  ...listedRoutes
    .filter(
      (r) =>
        !diskRoutes.includes(r) &&
        !PUBLIC.some(
          (e) => e.route === r && e.status === 404 && typeof e.path === "string" && !e.path.includes("["),
        ),
    )
    .map((r) => `route ${r} is in the sweep lists but has no page.tsx (remove or fix it)`),
]);
console.log(`      ${diskRoutes.length} page routes on disk, ${listedRoutes.length} in the lists`);

const browser = await chromium.launch();
const actors = {};
const makeActor = async (name) => {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
    baseURL: BASE,
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  const actor = { name, ctx, page, col: null };
  watch(actor);
  actors[name] = actor;
  return actor;
};

const state = { freshCheckoutPath: null };
let setupOk = true;

try {
  for (const name of ["visitor", "buyer", "newcomer", "seller", "admin"]) await makeActor(name);
  const [buyer, seller, admin, newcomer] = [actors.buyer, actors.seller, actors.admin, actors.newcomer];

  // ---- setup (a failed step is reported; pages that need its data then fail with a clear reason)
  let catalog = [];
  try {
    const response = await fetch(`${BASE}/api/v1/catalog?limit=50`);
    assert.equal(response.status, 200, "GET /api/v1/catalog");
    catalog = (await response.json()).items.filter((p) => p.available && p.sellerKey === "SEED");
    assert.ok(catalog.length >= 6, "need six platform products (run pnpm dev:setup)");
    state.product = catalog[0];
    state.category = catalog[0].category ?? "impossible-tech";
    state.searchTerm = catalog[0].name?.split(/\s+/).find((w) => /^[A-Za-z]{4,}$/.test(w)) ?? "jar";
    record("setup: platform catalogue", []);
  } catch (error) {
    setupOk = false;
    record("setup: platform catalogue", [String(error?.message ?? error)]);
  }

  if (setupOk) {
    try {
      await signInAndOnboard(buyer.page, email("buyer"));
      await call(buyer.page, "POST", "/api/v1/cart/lines", { productId: catalog[1].id });
      await call(buyer.page, "POST", "/api/v1/cart/lines", { productId: catalog[2].id });
      await call(buyer.page, "POST", "/api/v1/saves", { productId: catalog[3].id });
      state.orderId = await buyWithBalance(buyer.page, catalog[4]);
      state.freshCheckoutPath = async () => {
        const quote = await call(
          buyer.page,
          "POST",
          "/api/v1/checkout-sessions",
          { lines: [{ productId: catalog[5].id }], speedBySeller: { [catalog[5].sellerKey]: "STANDARD" } },
          withKey(),
        );
        assert.equal(quote.status, 201, `checkout session ${quote.status} ${quote.text.slice(0, 160)}`);
        return `/checkout/${quote.body.id}`;
      };
      record("setup: buyer with a cart, a saved item, a balance order and a checkout session", []);
    } catch (error) {
      record("setup: buyer", [String(error?.message ?? error)]);
    }

    try {
      await signInAndOnboard(seller.page, email("seller"), `owner-${letters(8)}`);
      await openShop(seller.page, catalog);
      state.handle = HANDLE;
      state.draftId = await makeDraft(seller.page, `Folding Rainbow ${letters(6)}`, 1000, 4);
      state.liveId = await makeListing(seller.page, `Pocket Thundercloud ${letters(6)}`, 2500, 5);
      state.handle = HANDLE;
      record("setup: seller with a shop, a published listing and a draft", []);
    } catch (error) {
      record("setup: seller", [String(error?.message ?? error)]);
    }

    // a player buys the seller's listing so the studio has an order to open
    try {
      const listed = (await (await fetch(`${BASE}/api/v1/catalog?limit=50`)).json()).items.find(
        (p) => p.id === state.liveId,
      );
      assert.ok(listed?.sellerKey && listed.sellerKey !== "SEED", "the live listing is not in the catalogue");
      await buyWithBalance(buyer.page, listed);
      // a seller sees an order once the minute it was placed in has ended
      await until(
        async () => {
          const list = await call(seller.page, "GET", "/api/v1/studio/orders?limit=10");
          state.sellerOrderRef = list.body?.items?.[0]?.id;
          return Boolean(state.sellerOrderRef);
        },
        "the seller's first order to be listed (up to a minute)",
        120_000,
      );
      record("setup: a player's order in the seller's studio", []);
    } catch (error) {
      record("setup: seller order", [String(error?.message ?? error)]);
    }

    try {
      await signInAndOnboard(admin.page, ADMIN_EMAIL);
      execSync("pnpm dev:setup", {
        cwd: REPO,
        env: { ...process.env, SUPER_ADMIN_EMAIL: ADMIN_EMAIL },
        stdio: "pipe",
      });
      record("setup: Super Admin", []);
    } catch (error) {
      record("setup: Super Admin", [String(error?.message ?? error).split("\n")[0]]);
    }

    try {
      await signIn(newcomer.page, email("newcomer"));
      record("setup: newcomer signed in, not onboarded", []);
    } catch (error) {
      record("setup: newcomer", [String(error?.message ?? error)]);
    }
  }

  // moves the newcomer to the next onboarding step through the API
  const advance = async (step) => {
    const api = (method, path, body) => call(newcomer.page, method, path, body);
    if (step === "phone") await api("POST", "/api/v1/onboarding/phone", { phone: phone() });
    if (step === "verify") await api("POST", "/api/v1/onboarding/phone/verify", { code: "000000" });
    if (step === "handle") await api("POST", "/api/v1/onboarding/handle", { handle: `new-${letters(8)}` });
    if (step === "birthdate") {
      await api("POST", "/api/v1/onboarding/birthdate", { birthdate: "1995-06-15" });
      state.newcomerCard = (await api("POST", "/api/v1/onboarding/provision", {})).body?.card?.id;
    }
    if (step === "pin" && state.newcomerCard) {
      await api("POST", `/api/v1/cards/${state.newcomerCard}/pin`, { pin: PIN });
    }
  };

  // ---- the sweep
  let index = 0;
  for (const group of GROUPS) {
    console.log(`\n== ${group.name} (${group.entries.length} pages x ${VIEWPORTS.length} viewports)`);
    const actor = actors[group.who];
    for (const entry of group.entries) {
      for (const viewport of VIEWPORTS) {
        index += 1;
        const label = `${entry.label ? `${entry.route} (${entry.label})` : entry.route === "/" ? "/" : entry.path} @${viewport.name} [${group.who}]`;
        let issues;
        try {
          issues = await checkPage(actor, entry, viewport, state, index);
        } catch (error) {
          issues = [`could not run the check: ${String(error?.message ?? error).split("\n")[0]}`];
        }
        record(label, issues);
      }
      if (entry.after) await advance(entry.after).catch(() => {});
    }
  }
} finally {
  await browser.close();
}

// ---------------------------------------------------------------------------------------------
// Summary

console.log("\nConsole noise allowed (known and documented in KNOWN_NOISE):");
if (noiseSeen.size === 0) console.log("  none seen");
for (const [message, { count, why }] of noiseSeen) console.log(`  ${count} x ${message}\n      why: ${why}`);

const failed = results.filter((r) => !r.ok).length;
console.log(
  `\n${results.length - failed}/${results.length} steps passed${failed ? `, ${failed} failed` : ""}`,
);
if (failed) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  ${f.name}\n      ${f.issues.join("\n      ")}`);
}
console.log(`\nScreenshots (${shots.length}) in ${SHOTS}`);
if (failed) process.exitCode = 1;

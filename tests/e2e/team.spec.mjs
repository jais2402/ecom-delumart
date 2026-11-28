// End-to-end shop team journey against a running dev server (AUTH_PROVIDER=dev):
//   node tests/e2e/team.spec.mjs          (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
// Owner O (shop opened through the API, one published listing, one draft) invites worker W by public
// handle on /studio/team. W accepts in their own account (/account/team) and opens /workspace, which
// shows only the draft O assigns. W proposes a price; O approves it on the Team page and the draft's
// price changes (the live listing's price does not). W cannot reach the portal or any owner read, and
// cannot change the live price. O removes W: W loses the workspace, appears under former workers, and
// still cannot buy from O's shop (an excluded former worker). O's Analytics page loads and the CSV
// exports download. No horizontal overflow at 320px on the new pages.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-team-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

// Letters only: random digits can trip text screening.
const letters = (n) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const tag = letters(8);
const phone = () => `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const email = (who) => `${who}-${tag}@example.com`;
const HANDLE = `shop${tag}`;
const SHOP_NAME = `Shop ${tag}`;
const WORKER_HANDLE = `worker-${letters(8)}`;
const OWNER_USERNAME = `owner-${letters(8)}`;
const LIVE_NAME = `Pocket Thundercloud ${letters(6)}`;
const DRAFT_NAME = `Folding Rainbow ${letters(6)}`;
const OTHER_DRAFT_NAME = `Quiet Lantern ${letters(6)}`;

const results = [];
const shots = [];

async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    for (const [who, p] of Object.entries({ owner, worker })) {
      await p.screenshot({ path: join(SHOTS, `failed-${who}.png`), fullPage: true }).catch(() => {});
      console.log(`      (${who} was at ${p.url()})`);
    }
    console.log(
      `FAIL  ${name}\n      ${String(error?.message ?? error)
        .split("\n")
        .slice(0, 4)
        .join("\n      ")}`,
    );
    throw error;
  }
}

async function noOverflowAt320(page, label) {
  await page.setViewportSize({ width: 320, height: 800 });
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  assert.ok(scroll <= client + 1, `horizontal overflow on ${label} (320): ${scroll} > ${client}`);
  await page.setViewportSize({ width: 390, height: 844 });
}

async function shot(page, name) {
  const path = join(SHOTS, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  shots.push(path);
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
      return { status: response.status, body: json, text, type: response.headers.get("content-type") };
    },
    { m: method, p: path, b: body },
  );
}

async function signInAndOnboard(page, address, username) {
  await page.goto("/api/v1/auth/csrf", { waitUntil: "load" });
  await page.evaluate(
    async ({ address, phone, username }) => {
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
      await post("/api/v1/onboarding/handle", { handle: username }, session);
      await post("/api/v1/onboarding/birthdate", { birthdate: "1995-06-15" }, session);
      const created = await post("/api/v1/onboarding/provision", {}, session);
      await post(`/api/v1/cards/${created.card.id}/pin`, { pin: "482915" }, session);
    },
    { address, phone: phone(), username },
  );
}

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
    description: "A shop made by the team journey test.",
  });
  assert.equal(quote.status, 201, JSON.stringify(quote.body));
  const attempt = await call(page, "POST", `/api/v1/checkout-sessions/${quote.body.sessionId}/attempts`, {
    method: "BALANCE",
  });
  assert.equal(attempt.status, 201, JSON.stringify(attempt.body));
  const paid = await page.evaluate(
    async ({ sessionId, attemptId }) => {
      const token = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json())
        .csrfToken;
      const r = await fetch("/api/v1/company/register", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": token,
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({ sessionId, attemptId }),
      });
      return { status: r.status, body: await r.json() };
    },
    { sessionId: quote.body.sessionId, attemptId: attempt.body.id },
  );
  assert.ok(paid.status < 300, JSON.stringify(paid.body));
}

async function until(fn, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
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
  assert.ok(created.status < 300, JSON.stringify(created.body));
  return created.body.product.id;
}

async function makeListing(page, name, priceRupees, quantity) {
  const id = await makeDraft(page, name, priceRupees, quantity);
  const submitted = await call(page, "POST", `/api/v1/studio/products/${id}/submit`, {});
  assert.ok(submitted.status < 300, JSON.stringify(submitted.body));
  await until(
    async () =>
      (await call(page, "GET", `/api/v1/studio/products/${id}`)).body.product.status === "PUBLISHED",
    `${name} to be published (are DATABASE_URL_JOBS and JOBS_SIGNING_KEY in apps/web/.env.local?)`,
    60_000,
  );
  return id;
}

const browser = await chromium.launch();
const newContext = () =>
  browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", baseURL: BASE });
const ownerCtx = await newContext();
const workerCtx = await newContext();
const owner = await ownerCtx.newPage();
const worker = await workerCtx.newPage();
for (const p of [owner, worker]) p.setDefaultTimeout(30_000);

let catalog = [];
let liveId;
let draftId;
let otherDraftId;
const priceOf = async (id) => (await call(owner, "GET", `/api/v1/studio/products/${id}`)).body.product;

try {
  await step(
    "setup: O has a shop, a live listing and two drafts; W signs up and sets a public handle",
    async () => {
      const response = await fetch(`${BASE}/api/v1/catalog?limit=50`);
      assert.equal(response.status, 200);
      catalog = (await response.json()).items.filter((p) => p.available && p.sellerKey === "SEED");
      assert.ok(catalog.length >= 4, "need platform products (run pnpm dev:setup)");
      await signInAndOnboard(owner, email("owner"), OWNER_USERNAME);
      await openShop(owner, catalog);
      liveId = await makeListing(owner, LIVE_NAME, 2500, 5);
      draftId = await makeDraft(owner, DRAFT_NAME, 1000, 4);
      otherDraftId = await makeDraft(owner, OTHER_DRAFT_NAME, 700, 2);
      // the worker's public handle is the username chosen at sign-up
      await signInAndOnboard(worker, email("worker"), WORKER_HANDLE);
    },
  );

  await step("O invites W by public handle on the Team page; the invitation is waiting", async () => {
    await owner.goto("/studio/team");
    await owner.getByRole("heading", { level: 1, name: "Team" }).waitFor();
    await owner.getByRole("textbox", { name: /Public handle/ }).fill(WORKER_HANDLE);
    await owner.getByRole("button", { name: "Send invitation" }).click();
    await owner.getByText(`Invitation sent to ${WORKER_HANDLE}`).waitFor();
    await owner
      .getByRole("region", { name: "Invitations waiting for an answer" })
      .getByText(WORKER_HANDLE)
      .waitFor();
    // an unknown handle gets the very same answer (it reaches no one)
    const ghost = `nobody-${letters(5)}`;
    await owner.getByRole("textbox", { name: /Public handle/ }).fill(ghost);
    await owner.getByRole("button", { name: "Send invitation" }).click();
    await owner.getByText(`Invitation sent to ${ghost}`).waitFor();
    await owner.getByRole("button", { name: `Withdraw the invitation to ${ghost}` }).click();
    await owner.getByRole("button", { name: "Withdraw", exact: true }).last().click();
    await owner.getByText(`The invitation to ${ghost} was withdrawn.`).waitFor();
    await shot(owner, "01-team-invited");
    await noOverflowAt320(owner, "/studio/team");
  });

  await step("W accepts in their own account", async () => {
    await worker.goto("/account/team");
    await worker.getByRole("heading", { level: 1, name: "Shop team" }).waitFor();
    await worker.getByRole("list", { name: "Invitations" }).getByText(SHOP_NAME).waitFor();
    await worker.getByRole("button", { name: `Accept the invitation from ${SHOP_NAME}` }).click();
    await worker.getByText(/You joined the team/).waitFor();
    await worker.getByRole("heading", { level: 2, name: "Your place on a team" }).waitFor();
    await shot(worker, "02-worker-accepted");
    await noOverflowAt320(worker, "/account/team");
  });

  await step("O sees W on the team and assigns one draft", async () => {
    await owner.goto("/studio/team");
    await owner.getByRole("region", { name: "People on your team" }).getByText(WORKER_HANDLE).waitFor();
    await owner.getByLabel(`Assign ${DRAFT_NAME} to`).selectOption({ label: WORKER_HANDLE });
    await owner.getByText("The draft was assigned.").waitFor();
    await shot(owner, "03-team-assigned");
  });

  await step("W's workspace shows only the assigned draft", async () => {
    await worker.goto("/workspace");
    await worker.getByRole("heading", { level: 1, name: "My drafts" }).waitFor();
    await worker.getByRole("heading", { level: 2, name: DRAFT_NAME }).waitFor();
    const text = await worker.locator("body").textContent();
    assert.ok(!text.includes(OTHER_DRAFT_NAME), "an unassigned draft is visible to the worker");
    assert.ok(!text.includes(LIVE_NAME), "a live listing is visible to the worker");
    await worker.getByText("Supports Zap delivery").first().waitFor();
    await shot(worker, "04-workspace");
    await noOverflowAt320(worker, "/workspace");
  });

  await step("W proposes a price; it changes nothing until O approves", async () => {
    await worker.getByRole("textbox", { name: new RegExp(`Propose a price for ${DRAFT_NAME}`) }).fill("800");
    await worker.getByRole("button", { name: "Send proposal" }).click();
    await worker.getByText("Your proposal was sent to the owner.").waitFor();
    await worker.getByText(/Waiting for the owner/).waitFor();
    assert.equal((await priceOf(draftId)).current.pricePaise, "100000");
  });

  await step(
    "O approves the proposal on the Team page: the draft's price changes, the live listing's does not",
    async () => {
      await owner.goto("/studio/team");
      await owner.getByRole("button", { name: `Approve the proposed price for ${DRAFT_NAME}` }).click();
      await owner.getByText("The price is now on the draft.").waitFor();
      await until(async () => (await priceOf(draftId)).current.pricePaise === "80000", "the approved price");
      assert.equal((await priceOf(liveId)).live.pricePaise, "250000");
      await owner
        .getByRole("region", { name: "Recent team activity" })
        .getByText(/approved a price proposal from/)
        .waitFor();
      await shot(owner, "05-team-approved");
    },
  );

  await step("W cannot reach the portal or any owner read, and cannot change the live price", async () => {
    await worker.goto("/studio");
    await worker.waitForURL(/\/sell/);
    for (const path of [
      "/api/v1/studio/team",
      "/api/v1/studio/orders",
      "/api/v1/studio/earnings",
      "/api/v1/studio/analytics",
      "/api/v1/studio/coupons",
      "/api/v1/studio/exports/orders",
    ]) {
      const r = await call(worker, "GET", path);
      assert.ok(r.status === 403, `${path} answered ${r.status} for a worker`);
    }
    const price = await call(worker, "POST", `/api/v1/studio/products/${liveId}/price`, { priceRupees: 100 });
    assert.ok(price.status >= 400 && price.status < 500, `live price change answered ${price.status}`);
    const coupon = await call(worker, "POST", "/api/v1/studio/coupons", {
      kind: "PERCENT",
      value: 10,
      isPublic: false,
    });
    assert.ok(coupon.status >= 400 && coupon.status < 500, `coupon creation answered ${coupon.status}`);
    const proposal = await call(worker, "PUT", `/api/v1/workspace/drafts/${otherDraftId}/proposal`, {
      priceRupees: 500,
    });
    assert.equal(proposal.status, 404, "a proposal on an unassigned draft");
    assert.equal((await priceOf(liveId)).live.pricePaise, "250000");
  });

  await step("O's Analytics page loads and the CSV exports download", async () => {
    await owner.goto("/studio/analytics");
    await owner.getByRole("heading", { level: 1, name: "Analytics" }).waitFor();
    await owner.getByRole("heading", { level: 2, name: "Coupon performance" }).waitFor();
    await owner.getByRole("heading", { level: 2, name: "Delivery speed mix" }).waitFor();
    await owner.getByRole("link", { name: "Download earnings (CSV)" }).waitFor();
    const earnings = await call(owner, "GET", "/api/v1/studio/exports/earnings?days=7");
    assert.equal(earnings.status, 200);
    assert.match(earnings.type, /^text\/csv/);
    assert.match(earnings.text, /^date,orders,gross_rupees/);
    const orders = await call(owner, "GET", "/api/v1/studio/exports/orders?days=7");
    assert.equal(orders.status, 200);
    assert.match(orders.text, /^order_ref,date,speed/);
    await shot(owner, "06-analytics");
    await noOverflowAt320(owner, "/studio/analytics");
  });

  await step("O removes W: W loses the workspace and is listed as a former worker", async () => {
    await owner.goto("/studio/team");
    await owner.getByRole("button", { name: `Remove ${WORKER_HANDLE} from the team` }).click();
    await owner.getByRole("button", { name: "Remove", exact: true }).last().click();
    await owner.getByText(`${WORKER_HANDLE} was removed from your team.`).waitFor();
    await owner.getByRole("region", { name: "Former workers" }).getByText(WORKER_HANDLE).waitFor();
    await worker.goto("/workspace");
    await worker.getByText("You are not on a shop team").waitFor();
    await shot(owner, "07-team-removed");
  });

  await step("an excluded former worker still cannot buy from O's shop", async () => {
    const quote = await worker.evaluate(
      async ({ productId, companyId }) => {
        const token = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json())
          .csrfToken;
        const r = await fetch("/api/v1/checkout-sessions", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": token,
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify({ lines: [{ productId }], speedBySeller: { [companyId]: "STANDARD" } }),
        });
        return { status: r.status, body: await r.json() };
      },
      { productId: liveId, companyId: await companyIdOf() },
    );
    assert.ok(quote.status >= 400, `a former worker's quote answered ${quote.status}`);
    assert.equal(quote.body.error?.code, "SELF_PURCHASE");
    const add = await call(worker, "POST", "/api/v1/cart/lines", { productId: liveId });
    assert.equal(add.body?.error?.code, "SELF_PURCHASE", `cart add answered ${add.status}`);
  });
} catch {
  process.exitCode = 1;
} finally {
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\n${results.length - failed} of ${results.length} steps passed${failed ? `, ${failed} failed` : ""}`,
  );
  console.log("Screenshots:");
  for (const path of shots) console.log(`  ${path}`);
}

async function companyIdOf() {
  const listed = (await (await fetch(`${BASE}/api/v1/catalog?limit=50`)).json()).items.find(
    (p) => p.id === liveId,
  );
  assert.ok(listed?.sellerKey && listed.sellerKey !== "SEED", "the live listing is in the catalogue");
  return listed.sellerKey;
}

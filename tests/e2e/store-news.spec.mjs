// End-to-end check of the Super Admin's store news (docs/decisions.md #27) against a running dev
// server (AUTH_PROVIDER=dev):
//   node tests/e2e/store-news.spec.mjs   (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
//
// The Super Admin opens Store news, the form refuses a link to another site and text with an email
// address, proposes an announcement with a link to /deals, sees it waiting, cancels it, proposes it
// again, and the owner-only local helper (`pnpm dev:expedite-admin-actions`) makes it due and runs the
// signed jobs endpoint: a signed-out visitor sees the text and the link in the storefront's Store news
// bar, and the public answer carries only the text and the link. Clearing goes through the same queue
// and removes it. A player and a visitor see only "Not available" on the console page. No horizontal
// overflow at 320px.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-store-news-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const letters = (n) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const tag = letters(8);
const phone = () => `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const email = (who) => `${who}-${tag}@example.com`;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? email("admin");
const REASON = `Winter rails note ${tag}`;
const NEWS = `Winter rails land every morning this week ${tag}`;

const results = [];
const shots = [];

async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    for (const [who, p] of Object.entries({ admin, other, visitor })) {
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
    { address, phone: phone() },
  );
}

function expedite() {
  for (let i = 0; i < 2; i++) {
    execSync("pnpm dev:expedite-admin-actions", {
      cwd: REPO,
      env: { ...process.env, BASE_URL: BASE },
      stdio: "pipe",
    });
  }
}

// ---------------------------------------------------------------- run

const browser = await chromium.launch();
const newContext = () =>
  browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", baseURL: BASE });
const admin = await (await newContext()).newPage();
const other = await (await newContext()).newPage();
const visitor = await (await newContext()).newPage();
for (const p of [admin, other, visitor]) p.setDefaultTimeout(30_000);

try {
  await step("setup: the admin is Super Admin; nothing of an earlier run is waiting or live", async () => {
    await signInAndOnboard(admin, ADMIN_EMAIL);
    await signInAndOnboard(other, email("other"));
    execSync("pnpm dev:setup", {
      cwd: REPO,
      env: { ...process.env, SUPER_ADMIN_EMAIL: ADMIN_EMAIL },
      stdio: "pipe",
    });
    const waiting = await call(admin, "GET", "/api/v1/admin/actions?scope=OPEN");
    for (const item of waiting.body.items) {
      await call(admin, "POST", `/api/v1/admin/actions/${item.id}/cancel`, {
        reason: "Cleaning up before a test run",
      });
    }
    const overview = await call(admin, "GET", "/api/v1/admin/store-news");
    assert.equal(overview.status, 200);
    if (overview.body.current !== null) {
      const cleared = await call(admin, "POST", "/api/v1/admin/store-news/clear", {
        reason: "Cleaning up before a test run",
      });
      assert.equal(cleared.status, 201);
      expedite();
    }
  });

  await step(
    "Store news shows nothing live and the form refuses an external link and an email in the text",
    async () => {
      await admin.goto("/console/store-news");
      await admin.getByRole("heading", { level: 1, name: "Store news" }).waitFor();
      await admin.getByText("Nothing. Shoppers see only the automatic fee notices.").waitFor();
      const form = admin.getByRole("form", { name: "Publish store news" });
      await form.getByRole("button", { name: "Propose store news" }).click();
      await form.getByText("Write the announcement.").waitFor();
      await form.getByLabel(/^Announcement/).fill("Write to news@example.com for details");
      await form.getByLabel(/^Link/).fill("https://example.com");
      await form.getByLabel(/^Reason/).fill(REASON);
      await form.getByText("Use a page of this site, such as /deals.").waitFor();
      await form.getByLabel(/^Link/).fill("/deals");
      await form.getByRole("button", { name: "Propose store news" }).click();
      await form
        .getByRole("alert")
        .or(form.getByText(/needs changes|Some fields/i))
        .first()
        .waitFor();
      await shot(admin, "store-news-01-refused");
      await noOverflowAt320(admin, "store news");
    },
  );

  await step(
    "a proposal waits 24 hours and can be cancelled; nothing shows on the storefront meanwhile",
    async () => {
      const form = admin.getByRole("form", { name: "Publish store news" });
      await form.getByLabel(/^Announcement/).fill(NEWS);
      await form.getByRole("button", { name: "Propose store news" }).click();
      await admin
        .getByText(/Proposed: publish the store news/)
        .last()
        .waitFor();
      await admin.getByRole("heading", { level: 2, name: "Waiting" }).waitFor();
      await admin
        .getByText(/Applies in 2[34] h/)
        .last()
        .waitFor();
      await shot(admin, "store-news-02-waiting");
      await visitor.goto("/", { waitUntil: "load" }); // a same-origin page for the API call
      const pub = await call(visitor, "GET", "/api/v1/announcements");
      assert.equal(pub.body.news, null);
      await admin
        .getByLabel(/^Reason/)
        .first()
        .fill("Not this week after all");
      await admin.getByRole("button", { name: "Cancel this change" }).click();
      await admin
        .getByText(/^Cancelled:/)
        .last()
        .waitFor();
      await admin.getByRole("form", { name: "Publish store news" }).waitFor();
    },
  );

  await step(
    "once run, a visitor sees the text and the link in the Store news bar; the public answer is text and link only",
    async () => {
      const form = admin.getByRole("form", { name: "Publish store news" });
      await form.getByLabel(/^Announcement/).fill(NEWS);
      await form.getByLabel(/^Link/).fill("/deals");
      await form.getByLabel(/^Reason/).fill(REASON);
      await form.getByRole("button", { name: "Propose store news" }).click();
      await admin
        .getByText(/Proposed: publish the store news/)
        .last()
        .waitFor();
      expedite();
      const pub = await call(visitor, "GET", "/api/v1/announcements");
      assert.deepEqual(pub.body.news, { text: NEWS, link: "/deals" });
      assert.ok(!JSON.stringify(pub.body).includes(REASON), "the reason is public");
      await visitor.goto("/", { waitUntil: "load" });
      await visitor.getByText(NEWS).waitFor();
      const more = visitor.getByRole("link", { name: "Find out more" });
      assert.equal(await more.getAttribute("href"), "/deals");
      await shot(visitor, "store-news-03-storefront");
      await noOverflowAt320(visitor, "storefront with store news");
      await admin.goto("/console/store-news");
      await admin.getByText(NEWS).waitFor();
    },
  );

  await step("clearing goes through the queue and removes the bar's text", async () => {
    await admin.getByLabel(/^Reason for clearing/).fill(REASON);
    await admin.getByRole("button", { name: "Propose clearing" }).click();
    await admin
      .getByText(/Proposed: clear the store news/)
      .last()
      .waitFor();
    expedite();
    const pub = await call(visitor, "GET", "/api/v1/announcements");
    assert.equal(pub.body.news, null);
    await visitor.goto("/", { waitUntil: "load" });
    await visitor.waitForTimeout(1_000);
    assert.equal(await visitor.getByText(NEWS).count(), 0);
  });

  await step("a player and a visitor see only 'Not available'; the API refuses them", async () => {
    for (const page of [other, visitor]) {
      await page.goto("/console/store-news");
      await page.getByRole("heading", { level: 1, name: "Not available" }).waitFor();
    }
    assert.equal(
      (await call(other, "POST", "/api/v1/admin/store-news", { text: "Hi", reason: REASON })).status,
      403,
    );
    assert.equal((await call(visitor, "GET", "/api/v1/admin/store-news")).status, 401);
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

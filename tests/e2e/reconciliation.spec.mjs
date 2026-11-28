// End-to-end check of the daily reconciliation and the automatic purchase switch-off against a running
// dev server (AUTH_PROVIDER=dev), docs/decisions.md #22:
//   DEV_DB_NAME=delulu_dev node tests/e2e/reconciliation.spec.mjs   (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
//
// The Super Admin opens Reconciliation (empty), the signed jobs endpoint runs (through the owner-only local helper
// `pnpm dev:expedite-admin-actions`, which refuses any non-local database) and a Balanced run appears with purchases
// On. A mismatch is then planted as the database owner (a starting-grant record sized one paise differently, with
// triggers off: impossible through the app), the jobs run again, and the page shows the banner "Purchases are off",
// the run as a Mismatch naming the identity in plain words and "Yes, by this run"; the Moderation page shows the same
// banner and the health route says mismatch. Turning purchases back on needs a reason; while the books are still
// wrong the next jobs run switches them off again; after the repair and a turn-on the next run is Balanced and
// purchases stay on. A signed-in non-admin and a visitor see only "Not available". No horizontal overflow at 320px.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const pg = createRequire(resolve(dirname(fileURLToPath(import.meta.url)), "../../packages/db/package.json"))(
  "pg",
);

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const DB_NAME = process.env.DEV_DB_NAME ?? "delulu_dev";
const ADMIN_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-reconciliation-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const letters = (n) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const tag = letters(8);
const phone = () => `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const email = (who) => `${who}-${tag}@example.com`;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? email("admin");

const results = [];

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
        { handle: `rc-${Math.random().toString(36).slice(2, 10)}` },
        session,
      );
      await post("/api/v1/onboarding/birthdate", { birthdate: "1995-06-15" }, session);
      const created = await post("/api/v1/onboarding/provision", {}, session);
      await post(`/api/v1/cards/${created.card.id}/pin`, { pin: "482915" }, session);
    },
    { address, phone: phone() },
  );
}

/** Runs the signed jobs endpoint and the reconciliation route once (the owner-only local helper; nothing is waiting, so the jobs only run their steps). */
function runJobs() {
  execSync("pnpm dev:expedite-admin-actions", {
    cwd: REPO,
    env: { ...process.env, BASE_URL: BASE },
    stdio: "pipe",
  });
}

/** SQL as the database owner on the dev database; `impossible` turns triggers off, like a planted fault. */
async function owner(sql, params = [], impossible = false) {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${DB_NAME}`;
  const client = new pg.Client({ connectionString: u.toString() });
  await client.connect();
  try {
    await client.query("BEGIN");
    if (impossible) await client.query("SET LOCAL session_replication_role = replica");
    const r = await client.query(sql, params);
    await client.query("COMMIT");
    return r;
  } finally {
    await client.end();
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

let grantId = "";
let planted = false;

try {
  await step("setup: the admin is Super Admin; a second player exists; every call checks again", async () => {
    await signInAndOnboard(admin, ADMIN_EMAIL);
    await signInAndOnboard(other, email("other"));
    execSync("pnpm dev:setup", {
      cwd: REPO,
      env: { ...process.env, SUPER_ADMIN_EMAIL: ADMIN_EMAIL },
      stdio: "pipe",
    });
    // purchases are on at the start; a clean run is not skipped for an hour in this test
    await owner(
      `INSERT INTO core.config_version (values, effective_from, note)
       SELECT values || '{"reconciliation_min_interval_seconds":"0"}'::jsonb, now() - interval '1 second', 'e2e: reconcile on every call'
         FROM core.config_version ORDER BY id DESC LIMIT 1`,
    );
    await owner(
      "UPDATE core.system_switch SET enabled = true, updated_at = clock_timestamp() WHERE name = 'purchases'",
    );
    const { rows } = await owner(
      "SELECT id FROM ledger.grant_record WHERE type = 'STARTER' ORDER BY id LIMIT 1",
    );
    grantId = rows[0].id;
  });

  await step("a visitor and a signed-in player see only 'Not available'", async () => {
    for (const page of [visitor, other]) {
      await page.goto("/console/reconciliation");
      await page.getByRole("heading", { level: 1, name: "Not available" }).waitFor();
    }
    const refused = await call(other, "GET", "/api/v1/admin/reconciliation");
    assert.equal(refused.status, 403);
  });

  await step("Reconciliation opens, and a jobs run adds a Balanced run with purchases On", async () => {
    await admin.goto("/console/reconciliation");
    await admin.getByRole("heading", { level: 1, name: "Reconciliation" }).waitFor();
    runJobs();
    await admin.reload();
    const table = admin.getByRole("table", { name: "Daily reconciliation runs, newest first" });
    await table.getByText("Balanced").first().waitFor();
    await admin.getByText("On", { exact: true }).first().waitFor();
    assert.equal(
      await admin.getByRole("alert").filter({ hasText: "Purchases are off" }).count(),
      0,
      "no banner while the books balance",
    );
    const health = await call(admin, "GET", "/api/v1/admin/health");
    assert.equal(health.body.reconciliation.status, "ok");
    await admin.screenshot({ path: join(SHOTS, "reconciliation-01-balanced.png"), fullPage: true });
  });

  await step("a planted mismatch: the next run switches purchases off and names the identity", async () => {
    await owner("UPDATE ledger.grant_record SET amount = amount + 1 WHERE id = $1", [grantId], true);
    planted = true;
    runJobs();
    await admin.goto("/console/reconciliation");
    await admin.getByRole("heading", { level: 1, name: "Reconciliation" }).waitFor();
    const banner = admin.getByRole("alert").filter({ hasText: "Purchases are off" });
    await banner.waitFor();
    await banner.getByText(/switched off because the daily reconciliation found a mismatch/).waitFor();
    const table = admin.getByRole("table", { name: "Daily reconciliation runs, newest first" });
    await table.getByText("Mismatch").first().waitFor();
    await table.getByText("Starting and relief grants minted equal the grant records").first().waitFor();
    await table.getByText("Yes, by this run").first().waitFor();
    await admin.screenshot({ path: join(SHOTS, "reconciliation-02-mismatch.png"), fullPage: true });
    await noOverflowAt320(admin, "/console/reconciliation");
    const health = await call(admin, "GET", "/api/v1/admin/health");
    assert.equal(health.body.reconciliation.status, "mismatch");
    assert.deepEqual(health.body.reconciliation.failingTerms, ["GRANTS", "JOURNAL_LEGS_MATCH_RECORDS"]);
    assert.equal(health.body.reconciliation.purchasesEnabled, false);
  });

  await step("the Moderation page shows the same banner", async () => {
    await admin.goto("/console/moderation");
    await admin.getByRole("heading", { level: 1, name: "Moderation" }).waitFor();
    await admin
      .getByRole("alert")
      .filter({ hasText: "Purchases are off" })
      .getByRole("link", { name: "See the reconciliation" })
      .waitFor();
  });

  await step(
    "turning purchases on needs a reason; while the books are wrong the next run switches them off again",
    async () => {
      await admin.goto("/console/reconciliation");
      const form = admin.getByRole("form", { name: "Turn purchases back on" });
      await form.getByRole("button", { name: /Turn purchases on/ }).click();
      await form.getByText("Give a reason of at least 5 characters.").waitFor();
      await form.getByLabel(/^Reason/).fill(`Trying purchases again ${tag}`);
      await form.getByRole("button", { name: /Turn purchases on/ }).click();
      await admin
        .getByText(/Purchases are back on/)
        .first()
        .waitFor();
      const on = await call(admin, "GET", "/api/v1/admin/reconciliation");
      assert.equal(on.body.purchases.enabled, true);
      runJobs();
      const off = await call(admin, "GET", "/api/v1/admin/reconciliation");
      assert.equal(off.body.purchases.enabled, false);
      assert.equal(off.body.purchases.offByReconciliation, true);
    },
  );

  await step("after the repair and a turn-on the next run is Balanced and purchases stay on", async () => {
    await owner("UPDATE ledger.grant_record SET amount = amount - 1 WHERE id = $1", [grantId], true);
    planted = false;
    await admin.goto("/console/reconciliation");
    const form = admin.getByRole("form", { name: "Turn purchases back on" });
    await form.getByLabel(/^Reason/).fill(`The grant record was repaired ${tag}`);
    await form.getByRole("button", { name: /Turn purchases on/ }).click();
    await admin
      .getByText(/Purchases are back on/)
      .first()
      .waitFor();
    runJobs();
    await admin.reload();
    const table = admin.getByRole("table", { name: "Daily reconciliation runs, newest first" });
    await table.getByText("Balanced").first().waitFor();
    assert.equal(
      await admin.getByRole("alert").filter({ hasText: "Purchases are off" }).count(),
      0,
      "no banner once the books balance",
    );
    const view = await call(admin, "GET", "/api/v1/admin/reconciliation");
    assert.equal(view.body.purchases.enabled, true);
    assert.equal(view.body.runs[0].ok, true);
    await admin.screenshot({ path: join(SHOTS, "reconciliation-03-repaired.png"), fullPage: true });
  });
} finally {
  // leave the books as they were whatever happened
  if (planted) {
    await owner("UPDATE ledger.grant_record SET amount = amount - 1 WHERE id = $1", [grantId], true).catch(
      () => {},
    );
  }
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed. Screenshots: ${SHOTS}`);
process.exit(failed.length === 0 ? 0 : 1);

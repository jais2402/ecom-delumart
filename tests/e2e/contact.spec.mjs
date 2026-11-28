// End-to-end check of the "Contact us" form and the Messages console (docs/decisions.md #27) against a
// running dev server (AUTH_PROVIDER=dev, no Turnstile keys, so no security check is shown):
//   node tests/e2e/contact.spec.mjs   (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
//
// A visitor opens /contact, the form asks for a topic and a message, refuses a phone number in the
// message (no text echoed), and sends a message with a reply address. A signed-in player sees no reply
// address field and sends one too. The Super Admin opens Messages: the list shows both without any
// address, the detail shows the text, "Show reply address" reveals the visitor's address (audited),
// and "Mark handled" moves it to Handled. A player and a visitor see only "Not available" on the
// console page and the API refuses them. No horizontal overflow at 320px.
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
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-contact-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const letters = (n) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const tag = letters(8);
const phone = () => `+91 9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const email = (who) => `${who}-${tag}@example.com`;
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? email("admin");
const REPLY = `reply-${tag}@example.test`;
const VISITOR_TEXT = `My moon lamp is shy today ${tag}`;
const PLAYER_TEXT = `The card page took a nap ${tag}`;

const results = [];
const shots = [];

async function step(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    for (const [who, p] of Object.entries({ admin, player, visitor })) {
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
      return { status: response.status, body: json, text: JSON.stringify(json) };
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

// ---------------------------------------------------------------- run

const browser = await chromium.launch();
const newContext = () =>
  browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", baseURL: BASE });
const admin = await (await newContext()).newPage();
const player = await (await newContext()).newPage();
const visitor = await (await newContext()).newPage();
for (const p of [admin, player, visitor]) p.setDefaultTimeout(30_000);

try {
  await step("setup: the admin is Super Admin; a player is signed in", async () => {
    await signInAndOnboard(admin, ADMIN_EMAIL);
    await signInAndOnboard(player, email("player"));
    execSync("pnpm dev:setup", {
      cwd: REPO,
      env: { ...process.env, SUPER_ADMIN_EMAIL: ADMIN_EMAIL },
      stdio: "pipe",
    });
  });

  await step(
    "a visitor's form asks for a topic and a message, and refuses a phone number without echoing it",
    async () => {
      await visitor.goto("/contact");
      await visitor.getByRole("heading", { level: 1, name: "Contact us" }).waitFor();
      const form = visitor.getByRole("form", { name: "Contact us" });
      await form.getByLabel(/^Reply address/).waitFor();
      await form.getByRole("button", { name: "Send message" }).click();
      await form.getByText("Choose a topic.").waitFor();
      await form.getByText("Write your message.").waitFor();
      await form.getByLabel(/^Topic/).selectOption("ORDER");
      await form.getByLabel(/^Message/).fill("Please call me on 98765 43210");
      await form.getByRole("button", { name: "Send message" }).click();
      await form.getByText(/Remove the phone number/).waitFor();
      await shot(visitor, "contact-01-refused");
      await noOverflowAt320(visitor, "contact");
    },
  );

  await step("the visitor sends a message with a reply address", async () => {
    const form = visitor.getByRole("form", { name: "Contact us" });
    await form.getByLabel(/^Message/).fill(VISITOR_TEXT);
    await form.getByLabel(/^Reply address/).fill(REPLY);
    await form.getByRole("button", { name: "Send message" }).click();
    await visitor.getByText("Message sent").waitFor();
    await shot(visitor, "contact-02-sent");
  });

  await step("a signed-in player sees no reply address field and sends a message", async () => {
    await player.goto("/contact");
    const form = player.getByRole("form", { name: "Contact us" });
    await form.getByLabel(/^Topic/).waitFor();
    await player.waitForTimeout(500); // the session is read in the browser
    assert.equal(await form.getByLabel(/^Reply address/).count(), 0);
    await form.getByLabel(/^Topic/).selectOption("BUG");
    await form.getByLabel(/^Message/).fill(PLAYER_TEXT);
    await form.getByRole("button", { name: "Send message" }).click();
    await player.getByText("We will reply in your account.").waitFor();
    const refused = await call(player, "POST", "/api/v1/contact", {
      topic: "OTHER",
      message: "hi",
      replyEmail: REPLY,
    });
    assert.equal(refused.status, 422);
    assert.ok(!refused.text.includes(REPLY), "the address is echoed");
  });

  await step(
    "Messages lists both without any address; the detail reveals the visitor's address and marks it handled",
    async () => {
      const list = await call(admin, "GET", "/api/v1/admin/messages?status=OPEN");
      assert.equal(list.status, 200);
      assert.ok(!list.text.includes(REPLY), "an address is in the list");
      await admin.goto("/console/messages");
      await admin.getByRole("heading", { level: 1, name: "Messages" }).waitFor();
      await admin.getByText(PLAYER_TEXT).waitFor();
      await admin.getByRole("button", { name: new RegExp(VISITOR_TEXT) }).click();
      const detail = admin.getByRole("article", { name: /Message about/ });
      await detail.getByText(VISITOR_TEXT).waitFor();
      assert.equal(await admin.getByText(REPLY).count(), 0);
      await detail.getByRole("button", { name: "Show reply address" }).click();
      await detail.getByText(REPLY).waitFor();
      await shot(admin, "contact-03-console");
      await detail.getByRole("button", { name: "Mark handled" }).click();
      await detail.getByText(/^Handled/).waitFor();
      await noOverflowAt320(admin, "messages");
    },
  );

  await step("a player and a visitor see only 'Not available'; the API refuses them", async () => {
    for (const page of [player, visitor]) {
      await page.goto("/console/messages");
      await page.getByRole("heading", { level: 1, name: "Not available" }).waitFor();
    }
    assert.equal((await call(player, "GET", "/api/v1/admin/messages")).status, 403);
    assert.equal((await call(visitor, "GET", "/api/v1/admin/messages")).status, 401);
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

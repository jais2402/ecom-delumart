// End-to-end "choose your username" onboarding step against a running dev server (AUTH_PROVIDER=dev):
//   node tests/e2e/handle.spec.mjs            (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner. 390px viewport.
// A first player holds a handle (API). A second player signs in and verifies a phone number, lands
// on /onboarding/handle (progress shows Username), sees what a username is and some suggestions, types
// the first player's handle and is told it is taken (and Continue does not move on), tries a
// reserved name and a look-alike and is told they are not allowed, then picks a free suggestion,
// continues, finishes birthdate and PIN, and the account shows that handle. A third player going
// straight to /onboarding/birthdate is sent back to the handle step. No horizontal overflow at 320px.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SHOTS = process.env.SHOT_DIR ?? join("/tmp", `delulu-handle-${Date.now()}`);
mkdirSync(SHOTS, { recursive: true });

const PIN = "482915";
const CODE = "000000";
const run = Math.random().toString(36).slice(2, 10);
const phone = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const HOLDER_HANDLE = `pl-${run}`;

const results = [];
const shots = [];
let current = "";

async function step(name, fn) {
  current = name;
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAIL  ${name}\n      ${String(error?.message ?? error).split("\n")[0]}`);
    throw error;
  }
}

async function noOverflow(page, label) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  assert.ok(scroll <= client + 1, `horizontal overflow on ${label}: ${scroll} > ${client}`);
}

async function shot(page, name) {
  const path = join(SHOTS, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  shots.push(path);
}

async function getJson(page, path) {
  return page.evaluate(async (p) => {
    const response = await fetch(p, { credentials: "same-origin" });
    return { status: response.status, body: await response.json() };
  }, path);
}

// Signs in and verifies a phone number through the screens, stopping on the handle page.
async function toHandleStep(page, email) {
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: /Sign in locally|Email me a sign-in link/ }).click();
  await page.waitForURL(/\/onboarding\/phone/);
  await page.getByLabel("Mobile number (India)").fill(phone());
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.waitForURL(/\/onboarding\/verify/);
  await page.getByLabel("6-digit verification code").fill(CODE);
  await page.getByRole("button", { name: "Verify code" }).click();
  await page.waitForURL(/\/onboarding\/handle/);
}

const browser = await chromium.launch();
const newContext = (width = 390) =>
  browser.newContext({ viewport: { width, height: 844 }, reducedMotion: "reduce", baseURL: BASE });

let chosen = "";

try {
  await step("a first player holds a handle (through the API)", async () => {
    const context = await newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await toHandleStep(page, `handle-a-${run}@example.com`);
    const saved = await page.evaluate(async (handle) => {
      const csrf = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json())
        .csrfToken;
      const response = await fetch("/api/v1/onboarding/handle", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrf },
        body: JSON.stringify({ handle }),
      });
      return response.status;
    }, HOLDER_HANDLE);
    assert.equal(saved, 200);
    await context.close();
  });

  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);

  await step("the username step follows the phone step; progress shows Username", async () => {
    await toHandleStep(page, `handle-b-${run}@example.com`);
    await page.getByRole("heading", { level: 1, name: "Choose your username" }).waitFor();
    const progress = page.getByRole("navigation", { name: "Sign-up progress" });
    await progress.getByText("Username").waitFor();
    assert.equal(
      (await progress.getByRole("listitem").allTextContents())
        .map((t) => t.replace(/\d|\(completed\)/g, "").trim())
        .join(","),
      "Sign in,Phone,Username,Birthdate,PIN,Done",
    );
    assert.match(
      (await progress.locator('[aria-current="step"]').textContent()) ?? "",
      /Username/,
      "Username is not the current step",
    );
    await noOverflow(page, "/onboarding/handle (390)");
    await shot(page, "handle-01-step");
  });

  await step("one line says what a handle is; suggestions are offered and look impersonal", async () => {
    await page.getByText(/public name on reviews, your shop and your profile/).waitFor();
    await page.getByText(/never your email or phone/).waitFor();
    const group = page.getByRole("group", { name: "Suggested usernames" });
    await group.waitFor();
    const names = await group
      .getByRole("button", { name: /^Use / })
      .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    assert.ok(names.length >= 1 && names.length <= 3, `expected 1 to 3 suggestions, got ${names.length}`);
    for (const name of names) {
      assert.match(name ?? "", /^Use [a-z]+-[0-9]{2,3}$/, `suggestion ${name} is not a word and a number`);
      assert.ok(!(name ?? "").includes(run), "a suggestion contains part of the email");
    }
  });

  await step(
    "a taken handle is refused with the reason as the player types, and Continue does not move on",
    async () => {
      await page.getByLabel("Username").fill(HOLDER_HANDLE);
      await page.getByText("That username is taken. Try another one.").waitFor();
      assert.equal(await page.getByLabel("Username").getAttribute("aria-invalid"), "true");
      await shot(page, "handle-02-taken");
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.waitForTimeout(500);
      assert.match(page.url(), /\/onboarding\/handle/);
    },
  );

  await step("a reserved name and a look-alike are refused as not allowed", async () => {
    await page.getByLabel("Username").fill("admin");
    await page.getByText("That username is not allowed. Try another one.").waitFor();
    await page.getByLabel("Username").fill("de1ulumart");
    await page.getByText("That username is not allowed. Try another one.").waitFor();
    await page.getByLabel("Username").fill("lamp--x");
    await page.getByText(/single hyphens/).waitFor();
  });

  await step(
    "suggestions follow what is typed: the typed text plus a short number, checked free",
    async () => {
      const typed = `lunar-${run}`.slice(0, 16);
      await page.getByLabel("Username").fill(typed);
      const group = page.getByRole("group", { name: "Suggested usernames" });
      await group
        .getByRole("button", { name: new RegExp(`^Use ${typed}-?[0-9]{1,2}$`) })
        .first()
        .waitFor();
      const labels = await group
        .getByRole("button", { name: /^Use / })
        .evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
      assert.ok(labels.length <= 5, `too many suggestions: ${labels.length}`);
      const email = `handle-b-${run}`;
      for (const label of labels)
        assert.ok(!(label ?? "").includes(email), "a suggestion contains part of the email");
    },
  );

  await step("a free suggestion is checked live, saved and moves on to the birthdate", async () => {
    const group = page.getByRole("group", { name: "Suggested usernames" });
    const label = await group.getByRole("button", { name: /^Use / }).first().getAttribute("aria-label");
    chosen = (label ?? "").replace(/^Use /, "");
    assert.ok(chosen, "no suggestion to use");
    await group.getByRole("button", { name: label ?? "" }).click();
    assert.equal(await page.getByLabel("Username").inputValue(), chosen);
    await page.getByText(`${chosen} is available.`).waitFor();
    await shot(page, "handle-03-available");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL(/\/onboarding\/birthdate/);
    await page.getByRole("heading", { level: 1, name: "When were you born?" }).waitFor();
  });

  await step("birthdate and PIN finish onboarding; the account shows the chosen handle", async () => {
    await page.getByLabel("Day").selectOption("15");
    await page.getByLabel("Month").selectOption({ label: "June" });
    await page.getByLabel("Year").selectOption("1995");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL(/\/onboarding\/pin/);
    await page.getByLabel("Game PIN", { exact: true }).fill(PIN);
    await page.getByLabel("Confirm game PIN").fill(PIN);
    await page.getByRole("button", { name: "Save PIN" }).click();
    await page.waitForURL(/\/onboarding\/done/);
    const me = await getJson(page, "/api/v1/me");
    assert.equal(me.body.profile.handle, chosen);
    assert.deepEqual(
      { hasHandle: me.body.onboarding.hasHandle, handleRequired: me.body.onboarding.handleRequired },
      { hasHandle: true, handleRequired: false },
    );
  });

  await step(
    "the username is read-only afterwards: the profile shows it without an input and the API refuses a change",
    async () => {
      await page.goto("/account/profile");
      await page.getByRole("heading", { level: 2, name: "Your username" }).waitFor();
      assert.equal(await page.getByTestId("username").textContent(), chosen);
      assert.equal(await page.getByRole("textbox", { name: "Username" }).count(), 0);
      const attempt = await page.evaluate(async () => {
        const csrf = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json())
          .csrfToken;
        const response = await fetch("/api/v1/profile", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-csrf-token": csrf },
          body: JSON.stringify({ handle: "some-other-name-1" }),
        });
        return { status: response.status, code: (await response.json()).error?.code };
      });
      assert.deepEqual(attempt, { status: 409, code: "USERNAME_LOCKED" });
      assert.equal((await getJson(page, "/api/v1/me")).body.profile.handle, chosen);
    },
  );

  await step("a player who skips ahead to the birthdate is sent back to the handle step", async () => {
    const skipper = await newContext();
    const skipPage = await skipper.newPage();
    skipPage.setDefaultTimeout(20_000);
    await toHandleStep(skipPage, `handle-c-${run}@example.com`);
    await skipPage.goto("/onboarding/birthdate");
    await skipPage.waitForURL(/\/onboarding\/handle/);
    await skipPage.getByRole("heading", { level: 1, name: "Choose your username" }).waitFor();
    // and the API will not open the account without a handle
    const created = await skipPage.evaluate(async () => {
      const csrf = (await (await fetch("/api/v1/auth/csrf", { credentials: "same-origin" })).json())
        .csrfToken;
      const response = await fetch("/api/v1/onboarding/provision", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-csrf-token": csrf },
        body: "{}",
      });
      return response.status;
    });
    assert.notEqual(created, 201, "an account was opened without a handle");
    await skipper.close();
  });

  await step("no horizontal overflow at 320px on the handle step, with a refusal showing", async () => {
    const narrow = await newContext(320);
    const narrowPage = await narrow.newPage();
    narrowPage.setDefaultTimeout(20_000);
    await toHandleStep(narrowPage, `handle-d-${run}@example.com`);
    await narrowPage.getByLabel("Username").fill(HOLDER_HANDLE);
    await narrowPage.getByText("That username is taken. Try another one.").waitFor();
    await noOverflow(narrowPage, "/onboarding/handle (320)");
    await shot(narrowPage, "handle-04-narrow");
    await narrow.close();
  });
} catch {
  console.log(`\nStopped at: ${current}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} steps passed${process.exitCode ? " (stopped early)" : ""}`);
  console.log("Screenshots:");
  for (const path of shots) console.log(`  ${path}`);
}

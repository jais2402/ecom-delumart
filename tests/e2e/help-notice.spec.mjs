// Help centre FAQ, cookie and storage notice, footer links and the grid or list view, against a running
// dev server (public pages; no account):
//   node tests/e2e/help-notice.spec.mjs          (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner.
// FAQ: grouped accordions, FAQPage JSON-LD that matches the visible questions, the "Search help"
// filter, /help#topic and /help#question anchors that open their item, keyboard toggling.
// Notice: shown once on a first visit, above the tab bar and the quick cart, dismissed with "Got it",
// remembered in localStorage across reloads and pages, links to /legal/privacy#cookies, which lists
// the real items. Footer: Contact us and Help centre, the three promises, no social links.
// View toggle: grid by default, list remembered per browser on category and search results.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const NOTICE_KEY = "dm.notice.cookies.v1";
const VIEW_KEY = "dm.view.v1";
const CART_KEY = "dm.cart.v1";

const results = [];
let current = "";

async function step(name, fn) {
  current = name;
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

async function catalog() {
  const all = [];
  let cursor = null;
  do {
    const url = `${BASE}/api/v1/catalog?limit=50${cursor ? `&cursor=${cursor}` : ""}`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const body = await response.json();
    all.push(...body.items);
    cursor = body.nextCursor;
  } while (cursor);
  return all;
}

const browser = await chromium.launch();
const open = async (width = 390, height = 844) => {
  const context = await browser.newContext({
    viewport: { width, height },
    baseURL: BASE,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  return { context, page };
};
const stored = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const notice = (page) => page.getByRole("region", { name: "Cookies and storage" });
const overflow = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  const items = await catalog();
  assert.ok(items.length > 0, "the public catalogue is empty");
  const product = items[0];
  const category = product.category;

  // ---- cookie and storage notice -------------------------------------------------------------
  const first = await open();
  await step(
    "notice: shown on a first visit, naming what is used, with Got it and a link to the cookies section",
    async () => {
      await first.page.goto("/");
      await notice(first.page).waitFor();
      const text = (await notice(first.page).innerText()).replace(/\s+/g, " ");
      assert.match(text, /only uses what is needed to sign you in, keep your cart and keep the site secure/);
      assert.match(text, /no personal data/);
      assert.match(text, /Do Not Track|Global Privacy Control/);
      const link = notice(first.page).getByRole("link");
      assert.equal(await link.getAttribute("href"), "/legal/privacy#cookies");
      await notice(first.page).getByRole("button", { name: "Got it" }).waitFor();
      assert.equal(
        await stored(first.page, NOTICE_KEY),
        null,
        "something was stored before the visitor chose",
      );
    },
  );

  await step(
    "notice: does not cover the tab bar or the quick cart (390px, with an item in the cart)",
    async () => {
      await first.page.evaluate(
        ([k, id]) => localStorage.setItem(k, JSON.stringify([id])),
        [CART_KEY, product.id],
      );
      await first.page.goto(`/search?q=${encodeURIComponent(product.name.split(" ")[0])}`);
      await first.page.getByRole("region", { name: "Quick cart" }).waitFor();
      await notice(first.page).waitFor();
      const boxes = await first.page.evaluate(() => {
        const box = (s) => {
          const el = document.querySelector(s);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, height: r.height };
        };
        return {
          notice: box("[data-notice-bar]"),
          cart: box("[data-quick-cart]"),
          tabs: box("[data-tab-bar]"),
        };
      });
      assert.ok(boxes.cart && boxes.tabs && boxes.notice, "a bar is missing");
      assert.ok(boxes.notice.bottom <= boxes.cart.top + 1, "the notice overlaps the quick cart");
      assert.ok(boxes.notice.bottom <= boxes.tabs.top + 1, "the notice overlaps the tab bar");
      assert.ok(boxes.notice.height < 422, "the notice takes over half of the screen");
      assert.ok((await overflow(first.page)) <= 0, "the page scrolls sideways");
      await first.page.evaluate((k) => localStorage.removeItem(k), CART_KEY);
    },
  );

  await step(
    "notice: Got it hides it, stores one flag, and it stays gone after a reload and on other pages",
    async () => {
      await first.page.goto("/");
      await notice(first.page).waitFor();
      await notice(first.page).getByRole("button", { name: "Got it" }).click();
      await notice(first.page).waitFor({ state: "detached" });
      assert.equal(await stored(first.page, NOTICE_KEY), "1");
      await first.page.reload();
      await first.page.getByRole("heading", { level: 1 }).first().waitFor();
      await first.page.waitForTimeout(500);
      assert.equal(await notice(first.page).count(), 0, "the notice came back after a reload");
      await first.page.goto("/help");
      await first.page.getByRole("heading", { level: 1, name: "Help centre" }).waitFor();
      await first.page.waitForTimeout(500);
      assert.equal(await notice(first.page).count(), 0, "the notice showed on another page");
    },
  );

  await step("notice: keyboard reachable and dismissed with Enter", async () => {
    const { context, page } = await open();
    await page.goto("/");
    await notice(page).waitFor();
    const button = notice(page).getByRole("button", { name: "Got it" });
    await button.focus();
    assert.ok(await button.evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Enter");
    await notice(page).waitFor({ state: "detached" });
    assert.equal(await stored(page, NOTICE_KEY), "1");
    await context.close();
  });

  await step("notice: without localStorage it still works and simply shows again next visit", async () => {
    const { context, page } = await open();
    await context.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("storage blocked");
        },
      });
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/");
    await notice(page).waitFor();
    await notice(page).getByRole("button", { name: "Got it" }).click();
    await notice(page).waitFor({ state: "detached" });
    assert.deepEqual(errors, [], "storage errors reached the page");
    await context.close();
  });

  await step(
    "notice: the link reaches the draft privacy notice's cookies section with the real items",
    async () => {
      const { context, page } = await open();
      await page.goto("/");
      await notice(page).getByRole("link").click();
      await page.waitForURL(/\/legal\/privacy#cookies$/);
      await page.getByRole("heading", { level: 2, name: "Cookies and browser storage" }).waitFor();
      const section = (await page.locator("#cookies").innerText()).replace(/\s+/g, " ");
      for (const item of [
        "dm_session",
        "dm_csrf",
        "dm_auth_flow",
        CART_KEY,
        "dm.recent.v1",
        VIEW_KEY,
        NOTICE_KEY,
      ]) {
        assert.ok(section.includes(item), `the section does not list ${item}`);
      }
      assert.match(section, /Draft for legal review/);
      assert.ok(
        await page.getByText("Draft for legal review: not yet in force").first().isVisible(),
        "the draft alert is gone",
      );
      await context.close();
    },
  );

  // ---- footer -----------------------------------------------------------------------------------
  await step("footer: Contact us and Help centre links, the three promises, no social links", async () => {
    const { context, page } = await open(1280, 900);
    await page.goto("/");
    const footer = page.getByRole("contentinfo");
    assert.equal(await footer.getByRole("link", { name: "Contact us" }).getAttribute("href"), "/contact");
    assert.equal(await footer.getByRole("link", { name: "Help centre" }).getAttribute("href"), "/help");
    for (const promise of ["Fast delivery", "Secure checkout", "Independent shops"]) {
      assert.ok(await footer.getByText(promise).isVisible(), `missing promise ${promise}`);
    }
    const hrefs = await footer.getByRole("link").evaluateAll((els) => els.map((el) => el.href));
    for (const href of hrefs) {
      assert.ok(
        !/facebook|instagram|twitter|x\.com|youtube|linkedin|tiktok|pinterest/i.test(href),
        `social link ${href}`,
      );
    }
    await footer.getByRole("link", { name: "Contact us" }).click();
    await page.waitForURL(/\/contact$/);
    await page.getByRole("heading", { level: 1, name: "Contact us" }).waitFor();
    await context.close();
  });

  // ---- FAQ ----------------------------------------------------------------------------------------
  const faq = await open();
  await faq.context.addInitScript((k) => {
    try {
      localStorage.setItem(k, "1");
    } catch {}
  }, NOTICE_KEY);
  const page = faq.page;

  await step(
    "FAQ: questions are grouped by topic, collapsed, and each has an accessible button",
    async () => {
      await page.goto("/help");
      await page.getByRole("heading", { level: 1, name: "Help centre" }).waitFor();
      for (const topic of [
        "How DeluluMart works",
        "Buying and paying",
        "Delivery and tracking",
        "Selling on DeluluMart",
        "Reviews",
        "Your account and privacy",
      ]) {
        await page.getByRole("heading", { level: 2, name: topic }).waitFor();
      }
      const buttons = page.locator(":is(h2, h3, h4) > button[aria-expanded]");
      const total = await buttons.count();
      assert.ok(total >= 20, `only ${total} questions`);
      assert.equal(await page.locator('button[aria-expanded="true"]').count(), 0, "a question starts open");
      assert.equal((await overflow(page)) <= 0, true);
    },
  );

  await step("FAQ: Enter and Space open and close a question from the keyboard", async () => {
    const button = page.getByRole("button", { name: "How does my PIN work?" });
    await button.focus();
    await page.keyboard.press("Enter");
    assert.equal(await button.getAttribute("aria-expanded"), "true");
    assert.ok(await page.getByText("six-digit game PIN").isVisible());
    await page.keyboard.press("Space");
    assert.equal(await button.getAttribute("aria-expanded"), "false");
  });

  await step("FAQ: FAQPage JSON-LD lists exactly the visible questions", async () => {
    const data = await page.evaluate(() =>
      [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) =>
        JSON.parse(s.textContent),
      ),
    );
    const faqPage = data.find((d) => d["@type"] === "FAQPage");
    assert.ok(faqPage, "no FAQPage data");
    const visible = await page.locator(":is(h2, h3, h4) > button[aria-expanded] > span").allInnerTexts();
    assert.deepEqual(
      faqPage.mainEntity.map((q) => q.name),
      visible,
    );
    for (const q of faqPage.mainEntity) {
      assert.equal(q.acceptedAnswer["@type"], "Answer");
      assert.ok(q.acceptedAnswer.text.length > 20, `empty answer for ${q.name}`);
      assert.ok(!/[<>]/.test(q.acceptedAnswer.text), `markup in the answer to ${q.name}`);
    }
  });

  await step("FAQ: Search help filters the questions, opens the matches, and says how many", async () => {
    const box = page.getByRole("searchbox", { name: "Search help" });
    await box.fill("six-digit");
    await page
      .getByRole("status")
      .filter({ hasText: /1 question matches/ })
      .waitFor();
    assert.equal(await page.locator(":is(h2, h3, h4) > button[aria-expanded]").count(), 1);
    assert.equal(
      await page.getByRole("button", { name: "How does my PIN work?" }).getAttribute("aria-expanded"),
      "true",
    );
    await box.fill("coupon");
    await page
      .getByRole("status")
      .filter({ hasText: /questions match/ })
      .waitFor();
    assert.ok(await page.getByRole("button", { name: "How do coupons work?" }).count());
    await box.fill("zzqxjvkw");
    await page.getByText("Nothing in the help centre matches").waitFor();
    await page.getByRole("button", { name: "Clear search" }).click();
    assert.equal(await box.inputValue(), "");
    assert.ok((await page.locator(":is(h2, h3, h4) > button[aria-expanded]").count()) >= 20);
  });

  await step("FAQ: /help#delivery and /help#buying-pin open their item and bring it into view", async () => {
    await page.goto("/help#delivery");
    const first = page.locator("#delivery-how button[aria-expanded]");
    await first.waitFor();
    await page.waitForFunction(
      () => document.querySelector("#delivery-how button")?.getAttribute("aria-expanded") === "true",
    );
    await page.waitForTimeout(300);
    const box = await page.locator("#delivery").boundingBox();
    assert.ok(box && box.y >= -1 && box.y < 300, `the delivery topic is not near the top (y=${box?.y})`);
    await page.goto("/help#buying-pin");
    await page.waitForFunction(
      () => document.querySelector("#buying-pin button")?.getAttribute("aria-expanded") === "true",
    );
    assert.ok(await page.getByText("six-digit game PIN").isVisible());
  });

  await step("FAQ: the contents links open their topic too (same page)", async () => {
    await page.goto("/help");
    await page.getByRole("heading", { level: 1, name: "Help centre" }).waitFor();
    await page
      .getByRole("navigation", { name: "On this page" })
      .getByRole("link", { name: "Selling on DeluluMart" })
      .click();
    await page.waitForFunction(
      () => document.querySelector("#selling-access button")?.getAttribute("aria-expanded") === "true",
    );
  });

  await step("FAQ: 320px wide, nothing scrolls sideways with every question open", async () => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/help");
    await page.getByRole("searchbox", { name: "Search help" }).fill("a");
    await page
      .getByRole("status")
      .filter({ hasText: /questions match/ })
      .waitFor();
    assert.ok((await overflow(page)) <= 0, `the page is ${await overflow(page)}px wider than the screen`);
    await page.setViewportSize({ width: 390, height: 844 });
  });

  // ---- grid or list ---------------------------------------------------------------------------
  const pressed = (name) => page.getByRole("button", { name }).getAttribute("aria-pressed");
  const resultList = (label) => page.getByRole("list", { name: label });

  await step("view toggle: grid by default, then list on click, kept in the browser", async () => {
    await page.goto(`/c/${category}`);
    await resultList("Products in this category").waitFor();
    assert.equal(await pressed("Grid view"), "true");
    assert.equal(await pressed("List view"), "false");
    assert.match((await resultList("Products in this category").getAttribute("class")) ?? "", /\bgrid\b/);
    assert.equal(await stored(page, VIEW_KEY), null, "stored before the visitor chose");
    await page.getByRole("button", { name: "List view" }).click();
    assert.equal(await pressed("List view"), "true");
    assert.equal(await pressed("Grid view"), "false");
    assert.doesNotMatch(
      (await resultList("Products in this category").getAttribute("class")) ?? "",
      /\bgrid\b/,
    );
    assert.equal(await stored(page, VIEW_KEY), "list");
    await page.reload();
    await resultList("Products in this category").waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("button[aria-pressed]")].some(
        (b) => b.getAttribute("aria-label") === "List view" && b.getAttribute("aria-pressed") === "true",
      ),
    );
  });

  await step(
    "view toggle: the same choice shows on search results, and every card is still a link",
    async () => {
      await page.goto(`/search?q=${encodeURIComponent(product.name.split(" ")[0])}`);
      await resultList("Search results").waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector('button[aria-label="List view"]')?.getAttribute("aria-pressed") === "true",
      );
      const cards = await resultList("Search results").getByRole("link").count();
      assert.ok(cards > 0, "no product links in the list view");
    },
  );

  await step("view toggle: keyboard switches back to the grid and that is remembered", async () => {
    const grid = page.getByRole("button", { name: "Grid view" });
    await grid.focus();
    await page.keyboard.press("Enter");
    assert.equal(await pressed("Grid view"), "true");
    assert.equal(await stored(page, VIEW_KEY), "grid");
    await page.reload();
    await resultList("Search results").waitFor();
    assert.equal(await pressed("Grid view"), "true");
  });

  await step("view toggle: 320px wide in list view, no sideways scroll and 44px buttons", async () => {
    await page.getByRole("button", { name: "List view" }).click();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`/c/${category}`);
    await resultList("Products in this category").waitFor();
    assert.ok((await overflow(page)) <= 0, `the page is ${await overflow(page)}px wider than the screen`);
    for (const name of ["Grid view", "List view"]) {
      const box = await page.getByRole("button", { name }).boundingBox();
      assert.ok(box && box.width >= 43.5 && box.height >= 43.5, `${name} is ${box?.width}x${box?.height}`);
    }
  });
} catch {
  console.log(`\nStopped at: ${current}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} steps passed${process.exitCode ? " (stopped early)" : ""}`);
}

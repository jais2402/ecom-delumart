// Category and search filters and sort against a running dev server (public pages; no account):
//   node tests/e2e/filters.spec.mjs          (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner.
// The expected counts come from the public catalogue API, so they follow whatever the dev database
// holds. In stock, On sale and Zap change the result count to the expected one and the address
// query (a shared link restores the same filters); Shop is a select of the shops in the results;
// Favourites and On sale first are in the Sort menu and reach the address; the keyboard toggles a
// switch; the search page has the same panel and keeps its `q`; "Clear filters" empties the query.
// There is no "Newest": the public catalogue has no publication date.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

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

async function catalog(category) {
  const all = [];
  let cursor = null;
  do {
    const url = `${BASE}/api/v1/catalog?limit=50${category ? `&category=${category}` : ""}${cursor ? `&cursor=${cursor}` : ""}`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const body = await response.json();
    all.push(...body.items);
    cursor = body.nextCursor;
  } while (cursor);
  return all;
}

const inStock = (p) => p.available && p.stockBand !== "SOLD_OUT";
const onSale = (p) => p.referencePricePaise != null && BigInt(p.referencePricePaise) > BigInt(p.pricePaise);

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: BASE });
const page = await context.newPage();
page.setDefaultTimeout(20_000);

const query = () => new URL(page.url()).searchParams;
const sw = (name) => page.getByRole("form", { name: "Filters" }).getByRole("switch", { name });

async function expectShowing(shown, total) {
  await page.waitForFunction(
    ([s, t]) =>
      [...document.querySelectorAll('[role="status"]')].some((el) =>
        el.textContent?.includes(`Showing ${s} of ${t} products`),
      ),
    [shown, total],
  );
}

let category;
let items;

try {
  await step("pick the category with the most products", async () => {
    const all = await catalog();
    const counts = new Map();
    for (const p of all) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
    category = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    assert.ok(category, "no products (run pnpm dev:setup)");
    items = await catalog(category);
  });

  await step("category page: the panel has In stock, On sale, Shop, Zap and the price range", async () => {
    await page.goto(`/c/${category}`);
    await page.getByRole("form", { name: "Filters" }).waitFor();
    await sw("In stock").waitFor();
    await sw("On sale").waitFor();
    await sw("Zap available").waitFor();
    await page.getByLabel("Minimum price").waitFor();
    await page.getByLabel("Maximum price").waitFor();
    await expectShowing(items.length, items.length);
    const shops = new Set(items.map((p) => p.sellerName ?? "DeluluMart Originals"));
    if (shops.size > 1) {
      const options = await page.getByRole("combobox", { name: "Shop" }).locator("option").allTextContents();
      assert.deepEqual(
        options.slice(1).sort(),
        [...shops].sort(),
        "the Shop select is not the shops in the results",
      );
    } else {
      assert.equal(
        await page.getByRole("combobox", { name: "Shop" }).count(),
        0,
        "a Shop select with one shop",
      );
    }
  });

  await step("In stock narrows to the expected count and is kept in the address", async () => {
    await sw("In stock").click();
    await expectShowing(items.filter(inStock).length, items.length);
    await page.waitForURL((u) => new URL(u).searchParams.get("inStock") === "1");
    assert.equal(await sw("In stock").getAttribute("aria-checked"), "true");
  });

  await step("On sale and Zap combine with it, each to the expected count", async () => {
    await sw("On sale").click();
    await expectShowing(items.filter((p) => inStock(p) && onSale(p)).length, items.length);
    await sw("Zap available").click();
    await expectShowing(items.filter((p) => inStock(p) && onSale(p) && p.zap).length, items.length);
    await page.waitForURL((u) => new URL(u).searchParams.get("onSale") === "1");
    await page.waitForURL((u) => new URL(u).searchParams.get("zap") === "1");
  });

  await step("a shared link restores the same filters", async () => {
    const link = page.url();
    await page.goto("/");
    await page.goto(link);
    await sw("In stock").waitFor();
    assert.equal(await sw("In stock").getAttribute("aria-checked"), "true");
    assert.equal(await sw("On sale").getAttribute("aria-checked"), "true");
    assert.equal(await sw("Zap available").getAttribute("aria-checked"), "true");
  });

  await step("Clear filters empties the query", async () => {
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expectShowing(items.length, items.length);
    assert.equal(query().get("inStock"), null);
    assert.equal(query().get("onSale"), null);
    assert.equal(query().get("zap"), null);
  });

  await step("the keyboard toggles a switch (focus, then Space)", async () => {
    await sw("Zap available").focus();
    await page.keyboard.press("Space");
    await expectShowing(items.filter((p) => p.zap).length, items.length);
    await page.waitForURL((u) => new URL(u).searchParams.get("zap") === "1");
    await page.keyboard.press("Space");
    await expectShowing(items.length, items.length);
  });

  await step("Shop filters to one shop when there are several", async () => {
    const select = page.getByRole("combobox", { name: "Shop" });
    if ((await select.count()) === 0) return; // one shop in this category: nothing to choose
    const name = (await select.locator("option").allTextContents())[1];
    await select.selectOption(name);
    const expected = items.filter((p) => (p.sellerName ?? "DeluluMart Originals") === name).length;
    await expectShowing(expected, items.length);
    assert.equal(query().get("shop"), name);
    await select.selectOption("");
    await expectShowing(items.length, items.length);
  });

  await step(
    "Sort offers Favourites and On sale first (no Newest) and keeps the choice in the address",
    async () => {
      await page.getByRole("button", { name: /^Sort by/ }).click();
      const labels = await page.getByRole("menuitemradio").allTextContents();
      assert.ok(labels.includes("Favourites") && labels.includes("On sale first"), `sort options: ${labels}`);
      assert.ok(!labels.includes("Newest"), "Newest is offered without a public publication date");
      await page.getByRole("menuitemradio", { name: "On sale first" }).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("sort") === "sale-first");
      await page.reload();
      await page.getByRole("button", { name: "Sort by: On sale first" }).waitFor();
      await page.getByRole("button", { name: /^Sort by/ }).click();
      await page.getByRole("menuitemradio", { name: "Favourites" }).click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get("sort") === "favourites");
    },
  );

  await step("search results use the same panel and keep the search text", async () => {
    const word = items[0].name.split(/\s+/)[0];
    await page.goto(`/search?q=${encodeURIComponent(word)}`);
    await page.getByRole("form", { name: "Filters" }).waitFor();
    const all = (await catalog()).filter((p) =>
      `${p.name} ${p.hook ?? ""}`.toLowerCase().includes(word.toLowerCase()),
    );
    await sw("In stock").click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get("inStock") === "1");
    assert.equal(query().get("q"), word, "the search text was lost");
    const expected = all.filter(inStock).length;
    await page.waitForFunction(
      ([n, total]) =>
        [...document.querySelectorAll('[role="status"]')].some((el) =>
          el.textContent?.includes(n === total ? `${total} ` : `Showing ${n} of ${total} products found`),
        ),
      [expected, all.length],
    );
  });

  await step("390px wide: the filters do not make the page scroll sideways", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/c/${category}?inStock=1&onSale=1&sort=favourites`);
    await page.getByRole("form", { name: "Filters" }).waitFor();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.ok(overflow <= 0, `the page is ${overflow}px wider than the screen`);
  });
} catch {
  console.log(`\nStopped at: ${current}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} steps passed${process.exitCode ? " (stopped early)" : ""}`);
}

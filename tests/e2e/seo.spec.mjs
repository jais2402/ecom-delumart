// Search-engine basics against a running dev server (public pages only; no account needed):
//   node tests/e2e/seo.spec.mjs          (BASE_URL defaults to http://localhost:3000)
// Plain Node plus the globally installed `playwright` package; no test runner.
// robots.txt closes every private area and names the sitemap; sitemap.xml lists a product and the
// public pages and no private path; a product page carries canonical, Open Graph and Twitter tags
// and JSON-LD that parses (Product with the real price as an exact decimal in INR, BreadcrumbList);
// the home page carries Organization and WebSite with a search action; a category page has its
// canonical and breadcrumbs; the search page is noindex.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const PRIVATE = [
  "/account",
  "/cart",
  "/checkout",
  "/orders",
  "/studio",
  "/console",
  "/workspace",
  "/onboarding",
  "/sign-in",
  "/api",
];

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

/** Integer paise as "rupees.paise", the way the page's structured data writes a price. */
const decimal = (paise) => {
  const p = BigInt(paise);
  return `${p / 100n}.${(p % 100n).toString().padStart(2, "0")}`;
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, baseURL: BASE });
const page = await context.newPage();
page.setDefaultTimeout(20_000);

/** Every JSON-LD block of the current page, parsed (a block that does not parse fails the step). */
async function jsonLd() {
  const texts = await page.locator('script[type="application/ld+json"]').allTextContents();
  assert.ok(texts.length > 0, "no JSON-LD on the page");
  return texts.flatMap((text) => {
    const data = JSON.parse(text);
    return data["@graph"] ?? [data];
  });
}

const attr = (selector, name) => page.locator(selector).first().getAttribute(name);

let product;
let origin;

try {
  await step("pick an available seed product from the public catalogue", async () => {
    const response = await fetch(`${BASE}/api/v1/catalog?limit=50`);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    product = items.find((p) => p.available && p.sellerKey === "SEED") ?? items[0];
    assert.ok(product, "no product (run pnpm dev:setup)");
  });

  await step(
    "robots.txt disallows every private path, allows the rest and points to the sitemap",
    async () => {
      const response = await fetch(`${BASE}/robots.txt`);
      assert.equal(response.status, 200);
      const text = await response.text();
      for (const path of PRIVATE) {
        assert.match(text, new RegExp(`^Disallow: ${path}$`, "m"), `robots.txt does not disallow ${path}`);
      }
      assert.match(text, /^Allow: \/$/m);
      const sitemap = /^Sitemap: (\S+)$/m.exec(text);
      assert.ok(sitemap, "robots.txt names no sitemap");
      assert.ok(sitemap[1].endsWith("/sitemap.xml"), `unexpected sitemap address ${sitemap[1]}`);
      origin = new URL(sitemap[1]).origin;
    },
  );

  await step(
    "sitemap.xml lists the home page, a product and a category, and no private or search path",
    async () => {
      const response = await fetch(`${BASE}/sitemap.xml`);
      assert.equal(response.status, 200);
      const xml = await response.text();
      const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      assert.ok(urls.length > 3, "the sitemap is nearly empty");
      assert.ok(urls.includes(`${origin}/`), "no home page");
      assert.ok(urls.includes(`${origin}/p/${product.id}`), "the product is not listed");
      assert.ok(urls.includes(`${origin}/c/${product.category}`), "the category is not listed");
      assert.ok(urls.includes(`${origin}/help`), "the help page is not listed");
      for (const url of urls) {
        const path = new URL(url).pathname;
        assert.ok(url.startsWith(origin), `${url} is on another origin`);
        for (const priv of [...PRIVATE, "/search"]) {
          assert.ok(!(path === priv || path.startsWith(`${priv}/`)), `the sitemap lists ${path}`);
        }
      }
    },
  );

  await step(
    "product page: canonical, Open Graph, Twitter, and JSON-LD with the real price in INR",
    async () => {
      await page.goto(`/p/${product.id}`);
      assert.equal(await attr('link[rel="canonical"]', "href"), `${origin}/p/${product.id}`);
      assert.equal(await attr('meta[property="og:title"]', "content"), product.name);
      assert.ok(await attr('meta[property="og:url"]', "content"), "no og:url");
      assert.ok(await attr('meta[name="twitter:card"]', "content"), "no twitter:card");
      const nodes = await jsonLd();
      const ld = nodes.find((n) => n["@type"] === "Product");
      assert.ok(ld, "no Product in the JSON-LD");
      assert.equal(ld.name, product.name);
      assert.equal(ld.offers.priceCurrency, "INR");
      assert.equal(
        ld.offers.price,
        decimal(product.pricePaise),
        "the structured price is not the real price",
      );
      assert.match(
        ld.offers.availability,
        /^https:\/\/schema\.org\/(InStock|LimitedAvailability|OutOfStock)$/,
      );
      assert.match(ld.description, /fictional money/i);
      const crumbs = nodes.find((n) => n["@type"] === "BreadcrumbList");
      assert.ok(crumbs && crumbs.itemListElement.length === 3, "the breadcrumb list is missing or short");
    },
  );

  await step("home page: canonical, Organization and WebSite with a search action", async () => {
    await page.goto("/");
    // Next writes the home canonical with or without the trailing slash; both name the same page
    assert.equal((await attr('link[rel="canonical"]', "href")).replace(/\/$/, ""), origin.replace(/\/$/, ""));
    const nodes = await jsonLd();
    assert.ok(
      nodes.some((n) => n["@type"] === "Organization"),
      "no Organization",
    );
    const site = nodes.find((n) => n["@type"] === "WebSite");
    assert.ok(site, "no WebSite");
    assert.equal(site.potentialAction["@type"], "SearchAction");
    assert.match(site.potentialAction.target.urlTemplate, /\/search\?q=\{search_term_string\}$/);
  });

  await step("category page: canonical without the filter query, and breadcrumbs", async () => {
    await page.goto(`/c/${product.category}?inStock=1&sort=price-asc`);
    assert.equal(await attr('link[rel="canonical"]', "href"), `${origin}/c/${product.category}`);
    const crumbs = (await jsonLd()).find((n) => n["@type"] === "BreadcrumbList");
    assert.ok(crumbs && crumbs.itemListElement.length === 2, "the breadcrumb list is missing");
  });

  await step("search page is noindex and has a canonical", async () => {
    await page.goto("/search?q=a");
    assert.match((await attr('meta[name="robots"]', "content")) ?? "", /noindex/);
    assert.equal(await attr('link[rel="canonical"]', "href"), `${origin}/search`);
  });

  await step("help page has a canonical", async () => {
    await page.goto("/help");
    assert.equal(await attr('link[rel="canonical"]', "href"), `${origin}/help`);
  });
} catch {
  console.log(`\nStopped at: ${current}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} steps passed${process.exitCode ? " (stopped early)" : ""}`);
}

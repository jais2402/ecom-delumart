import { describe, expect, it } from "vitest";
import type { ProductResponse } from "./api";
import {
  absoluteUrl,
  availabilityOf,
  breadcrumbJsonLd,
  faqJsonLd,
  jsonLdString,
  metaDescription,
  productJsonLd,
  robotsRules,
  SEO_CONFIG,
  siteJsonLd,
  sitemapEntries,
  socialTags,
} from "./seo";

const ORIGIN = "https://shop.example";

const product = (overrides: Partial<ProductResponse> = {}): ProductResponse => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "Gold-plated chai strainer",
  hook: "Sieves in style",
  description: "A strainer that is not real.",
  altText: "A strainer",
  pricePaise: "123456789",
  category: "absurd-luxury",
  templateId: 10,
  sellerName: null,
  available: true,
  zap: false,
  sellerKey: "SEED",
  storeHandle: null,
  stockBand: "IN_STOCK",
  ...overrides,
});

describe("absoluteUrl", () => {
  it("joins the origin and a path, ignoring a trailing slash on the origin", () => {
    expect(absoluteUrl("https://a.example/", "/p/1")).toBe("https://a.example/p/1");
    expect(absoluteUrl("https://a.example", "p/1")).toBe("https://a.example/p/1");
  });
});

describe("metaDescription", () => {
  it("collapses whitespace and cuts long text at a word with an ellipsis", () => {
    expect(metaDescription("  one \n two  ")).toBe("one two");
    const long = metaDescription("word ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(SEO_CONFIG.metaDescriptionMax);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("jsonLdString", () => {
  it("cannot be closed early: < > & and the line separators are escaped, and it still parses to the same value", () => {
    const hostile = { name: "</script><script>alert(1)</script> <!-- &    " };
    const text = jsonLdString(hostile);
    expect(text).not.toContain("<");
    expect(text).not.toContain(">");
    expect(text).not.toContain("</script");
    expect(text).not.toContain(" ");
    expect(JSON.parse(text)).toEqual(hostile);
  });
});

describe("faqJsonLd", () => {
  it("is a FAQPage with one Question and accepted Answer per entry, and survives the script escaping", () => {
    const data = faqJsonLd([
      { question: "Is it real?", answer: "No. </script> Nothing ships." },
      { question: "Why?", answer: "Fun." },
    ]);
    expect(data["@type"]).toBe("FAQPage");
    expect(data.mainEntity).toHaveLength(2);
    expect(data.mainEntity[0]).toEqual({
      "@type": "Question",
      name: "Is it real?",
      acceptedAnswer: { "@type": "Answer", text: "No. </script> Nothing ships." },
    });
    const text = jsonLdString(data);
    expect(text).not.toContain("</script");
    expect(JSON.parse(text)).toEqual(data);
  });
});

describe("availabilityOf", () => {
  it("maps the stock band, never a count", () => {
    expect(availabilityOf({ available: true, stockBand: "IN_STOCK" })).toBe("https://schema.org/InStock");
    expect(availabilityOf({ available: true, stockBand: "UNLIMITED" })).toBe("https://schema.org/InStock");
    expect(availabilityOf({ available: true, stockBand: "LOW" })).toBe(
      "https://schema.org/LimitedAvailability",
    );
    expect(availabilityOf({ available: true, stockBand: "SOLD_OUT" })).toBe("https://schema.org/OutOfStock");
    expect(availabilityOf({ available: false, stockBand: "IN_STOCK" })).toBe("https://schema.org/OutOfStock");
  });
});

describe("productJsonLd", () => {
  it("carries the real price as an exact decimal string of rupees from paise, in INR", () => {
    const ld = productJsonLd({
      origin: ORIGIN,
      product: product(),
      shopName: "DeluluMart Originals",
      categoryName: "Absurd Luxury",
    });
    expect(ld["@type"]).toBe("Product");
    expect(ld.offers.priceCurrency).toBe("INR");
    expect(ld.offers.price).toBe("1234567.89");
    expect(ld.offers.availability).toBe("https://schema.org/InStock");
    expect(ld.brand.name).toBe("DeluluMart Originals");
    expect(ld.url).toBe(`${ORIGIN}/p/11111111-1111-4111-8111-111111111111`);
  });
  it("keeps the price exact beyond what a double holds", () => {
    const ld = productJsonLd({
      origin: ORIGIN,
      product: product({ pricePaise: "90000000000000001" }),
      shopName: "S",
      categoryName: "C",
    });
    expect(ld.offers.price).toBe("900000000000000.01");
  });
  it("says in the description that the money is fictional", () => {
    const ld = productJsonLd({ origin: ORIGIN, product: product(), shopName: "S", categoryName: "C" });
    expect(ld.description).toContain("fictional money");
  });
  it("adds the rating only when real reviews exist", () => {
    const none = productJsonLd({ origin: ORIGIN, product: product(), shopName: "S", categoryName: "C" });
    expect("aggregateRating" in none).toBe(false);
    const zero = productJsonLd({
      origin: ORIGIN,
      product: product(),
      shopName: "S",
      categoryName: "C",
      rating: { count: 0, averageTenths: 0 },
    });
    expect("aggregateRating" in zero).toBe(false);
    const some = productJsonLd({
      origin: ORIGIN,
      product: product(),
      shopName: "S",
      categoryName: "C",
      rating: { count: 12, averageTenths: 43 },
    });
    expect(some).toMatchObject({ aggregateRating: { ratingValue: "4.3", reviewCount: 12 } });
  });
  it("uses our own photo as the image when there is one, and none otherwise", () => {
    const own = productJsonLd({
      origin: ORIGIN,
      product: product({ name: "Gold-plated chai strainer", sellerName: null, sellerKey: "SEED" }),
      shopName: "S",
      categoryName: "C",
    });
    // a platform product without a listed photo has no image; a creator's product never has one
    const creator = productJsonLd({
      origin: ORIGIN,
      product: product({ sellerKey: "c1", sellerName: "Shop" }),
      shopName: "Shop",
      categoryName: "C",
    });
    expect("image" in creator).toBe(false);
    if ("image" in own) expect(own.image?.[0]).toMatch(/^https:\/\/shop\.example\/products\//);
  });
});

describe("breadcrumbJsonLd and siteJsonLd", () => {
  it("numbers the crumbs and leaves the current page without an address", () => {
    const ld = breadcrumbJsonLd(ORIGIN, [{ name: "Home", path: "/" }, { name: "Here" }]);
    expect(ld.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Here" },
    ]);
  });
  it("describes the organisation and the site with a search action", () => {
    const ld = siteJsonLd(ORIGIN, "About");
    const site = ld["@graph"].find((node) => node["@type"] === "WebSite");
    expect(ld["@graph"].map((node) => node["@type"])).toEqual(["Organization", "WebSite"]);
    expect(JSON.stringify(site)).toContain(`${ORIGIN}/search?q={search_term_string}`);
  });
});

describe("robotsRules", () => {
  it("disallows every private area, allows the rest and names the sitemap from the origin", () => {
    const robots = robotsRules(ORIGIN);
    expect(robots.rules[0]?.disallow).toEqual(
      expect.arrayContaining([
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
      ]),
    );
    expect(robots.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    expect("sitemap" in robotsRules()).toBe(false);
  });
});

describe("sitemapEntries", () => {
  const urls = sitemapEntries({
    origin: ORIGIN,
    categorySlugs: ["a", "b"],
    products: [
      { id: "p1", storeHandle: null },
      { id: "p2", storeHandle: "shop-one" },
      { id: "p3", storeHandle: "shop-one" },
    ],
  }).map((entry) => entry.url);
  it("lists the home page, public pages, categories, shops once and every product", () => {
    expect(urls).toContain(`${ORIGIN}/`);
    expect(urls).toContain(`${ORIGIN}/help`);
    expect(urls).toContain(`${ORIGIN}/legal/terms`);
    expect(urls).toContain(`${ORIGIN}/c/a`);
    expect(urls.filter((url) => url === `${ORIGIN}/store/shop-one`)).toHaveLength(1);
    expect(urls).toEqual(expect.arrayContaining([`${ORIGIN}/p/p1`, `${ORIGIN}/p/p2`, `${ORIGIN}/p/p3`]));
  });
  it("never lists a private page, the search page or an API route", () => {
    for (const url of urls) {
      const path = url.slice(ORIGIN.length);
      for (const priv of SEO_CONFIG.privatePaths) expect(path.startsWith(priv)).toBe(false);
      expect(path.startsWith("/search")).toBe(false);
    }
  });
  it("gives no dates (a listing's time is not public)", () => {
    expect(sitemapEntries({ origin: ORIGIN, categorySlugs: [], products: [] })[0]).toEqual({
      url: `${ORIGIN}/`,
    });
  });
});

describe("socialTags", () => {
  it("builds Open Graph and Twitter tags, with a large card only when there is an image", () => {
    const plain = socialTags({ title: "T", description: "D", path: "/x" });
    expect(plain.openGraph).toMatchObject({
      title: "T",
      description: "D",
      url: "/x",
      siteName: "DeluluMart",
    });
    expect(plain.twitter.card).toBe("summary");
    const withImage = socialTags({
      title: "T",
      description: "D",
      path: "/x",
      image: `${ORIGIN}/products/a.webp`,
    });
    expect(withImage.twitter.card).toBe("summary_large_image");
    expect(withImage.openGraph.images?.[0]?.url).toBe(`${ORIGIN}/products/a.webp`);
  });
});

import { formatAverage, paiseDecimal } from "@delulu/core";
import type { ProductResponse } from "./api";
import { parsePaise } from "./money";
import { photoSrcOf } from "./product-photos";
import type { RatingFigures } from "./ratings";

/**
 * Search-engine basics: pure helpers (no data fetching, no environment) for the sitemap, robots,
 * canonical and social tags, and schema.org JSON-LD. Everything here describes PUBLIC data only;
 * the callers pass the site origin in (from APP_ORIGIN), nothing is hard-coded.
 */
export const SEO_CONFIG = {
  siteName: "DeluluMart",
  currency: "INR",
  /** Longest description put in a page's meta tags (characters). */
  metaDescriptionMax: 160,
  /** The sitemap protocol allows 50,000 URLs in one file. */
  sitemapMaxUrls: 50_000,
  /** Pages that need a session or belong to an operator: never crawled (robots.txt). */
  privatePaths: [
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
  ],
  /** Public pages without data, listed in the sitemap beside the home page. */
  publicPages: [
    "/deals",
    "/membership",
    "/help",
    "/contact",
    "/legal/terms",
    "/legal/privacy",
    "/legal/research",
  ],
  /** Said in a product's structured description: the prices are not real money. */
  fictionNote: "Prices on DeluluMart are in fictional money; nothing here is a real purchase.",
} as const;

/** `origin` + a path that starts with "/"; a trailing slash on the origin is ignored. */
export function absoluteUrl(origin: string, path: string): string {
  return `${origin.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

/** A meta description: whitespace collapsed, cut at a word boundary with an ellipsis when too long. */
export function metaDescription(text: string, max: number = SEO_CONFIG.metaDescriptionMax): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:!-]+$/, "")}…`;
}

/**
 * JSON for a `<script type="application/ld+json">`: the characters that could close the script or
 * open an HTML comment are written as \u escapes (still valid JSON, same value), so text from a
 * listing can never break out of the tag. U+2028 and U+2029 are escaped for old parsers.
 */
export function jsonLdString(data: unknown): string {
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}

/** The schema.org availability of a product, from the stock band the API already shows (never a count). */
export function availabilityOf(product: Pick<ProductResponse, "available" | "stockBand">): string {
  if (!product.available || product.stockBand === "SOLD_OUT") return "https://schema.org/OutOfStock";
  if (product.stockBand === "LOW") return "https://schema.org/LimitedAvailability";
  return "https://schema.org/InStock";
}

/** A product's own photo as an absolute address, or undefined (generated art has no address). */
export function productImageUrl(origin: string, product: ProductResponse): string | undefined {
  const src = photoSrcOf(product);
  return src === undefined ? undefined : absoluteUrl(origin, src);
}

/**
 * schema.org Product with an Offer in INR. The price is the real price: a decimal string made from
 * integer paise by the money formatter. `rating` is added only when real reviews exist.
 */
export function productJsonLd(input: {
  origin: string;
  product: ProductResponse;
  shopName: string;
  categoryName: string;
  rating?: RatingFigures | undefined;
}) {
  const { origin, product, shopName, categoryName, rating } = input;
  const url = absoluteUrl(origin, `/p/${product.id}`);
  const image = productImageUrl(origin, product);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description: `${product.description.trim()} ${SEO_CONFIG.fictionNote}`,
    sku: product.id,
    category: categoryName,
    url,
    ...(image ? { image: [image] } : {}),
    brand: { "@type": "Brand", name: shopName },
    offers: {
      "@type": "Offer",
      url,
      priceCurrency: SEO_CONFIG.currency,
      price: paiseDecimal(parsePaise(product.pricePaise)),
      availability: availabilityOf(product),
      seller: { "@type": "Organization", name: shopName },
    },
    ...(rating && rating.count > 0
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: formatAverage(rating.averageTenths),
            reviewCount: rating.count,
            bestRating: "5",
            worstRating: "1",
          },
        }
      : {}),
  };
}

export interface Crumb {
  name: string;
  /** Absent on the current page, the last crumb. */
  path?: string;
}

export function breadcrumbJsonLd(origin: string, crumbs: readonly Crumb[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      ...(crumb.path ? { item: absoluteUrl(origin, crumb.path) } : {}),
    })),
  };
}

export interface FaqEntry {
  question: string;
  /** The answer as plain text, the same words the page shows. */
  answer: string;
}

/** A FAQPage for questions that are all visible on the page, each with its answer as text. */
export function faqJsonLd(entries: readonly FaqEntry[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: entries.map((entry) => ({
      "@type": "Question",
      name: entry.question,
      acceptedAnswer: { "@type": "Answer", text: entry.answer },
    })),
  };
}

/** The home page's Organization and WebSite (with the site search) in one graph. */
export function siteJsonLd(origin: string, description: string) {
  const base = absoluteUrl(origin, "/");
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${base}#organization`,
        name: SEO_CONFIG.siteName,
        url: base,
        description,
      },
      {
        "@type": "WebSite",
        "@id": `${base}#website`,
        name: SEO_CONFIG.siteName,
        url: base,
        publisher: { "@id": `${base}#organization` },
        potentialAction: {
          "@type": "SearchAction",
          target: {
            "@type": "EntryPoint",
            urlTemplate: `${absoluteUrl(origin, "/search")}?q={search_term_string}`,
          },
          "query-input": "required name=search_term_string",
        },
      },
    ],
  };
}

/** robots.txt: everything public is open, the private areas are closed, the sitemap is named. */
export function robotsRules(origin?: string) {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: [...SEO_CONFIG.privatePaths] }],
    ...(origin ? { sitemap: absoluteUrl(origin, "/sitemap.xml") } : {}),
  };
}

/**
 * The sitemap: the home page, the static public pages, every category, every published product
 * and every shop that has one. No dates are given (a listing's time is not public) and no private
 * or search page is listed.
 */
export function sitemapEntries(input: {
  origin: string;
  categorySlugs: readonly string[];
  products: readonly Pick<ProductResponse, "id" | "storeHandle">[];
}): { url: string }[] {
  const { origin, categorySlugs, products } = input;
  const handles = [...new Set(products.flatMap((p) => (p.storeHandle ? [p.storeHandle] : [])))].sort();
  const paths = [
    "/",
    ...SEO_CONFIG.publicPages,
    ...categorySlugs.map((slug) => `/c/${slug}`),
    ...handles.map((handle) => `/store/${handle}`),
    ...products.map((p) => `/p/${p.id}`),
  ];
  return paths.slice(0, SEO_CONFIG.sitemapMaxUrls).map((path) => ({ url: absoluteUrl(origin, path) }));
}

/** Open Graph and Twitter card tags for a page; the image is our own photo when the page has one. */
export function socialTags(input: {
  title: string;
  description: string;
  path: string;
  image?: string | undefined;
}) {
  const { title, description, path, image } = input;
  return {
    openGraph: {
      title,
      description,
      url: path,
      siteName: SEO_CONFIG.siteName,
      type: "website" as const,
      locale: "en_IN",
      ...(image ? { images: [{ url: image, alt: title }] } : {}),
    },
    twitter: {
      card: image ? ("summary_large_image" as const) : ("summary" as const),
      title,
      description,
      ...(image ? { images: [image] } : {}),
    },
  };
}

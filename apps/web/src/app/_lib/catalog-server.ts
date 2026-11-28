import {
  catalogDepartments,
  catalogProduct,
  catalogProductPage,
  catalogProducts,
  type Department,
  REVIEW_SUMMARY_MAX,
  reviewSummaries,
  storeProducts,
} from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { productView } from "@/server/views";
import type { ProductResponse } from "./api";
import type { RatingFigures } from "./ratings";

/**
 * Public catalog reads for server components: the same database functions the public
 * /api/v1/catalog and /api/v1/products routes use, with the same response shape. Public data only;
 * nothing here reads a session, so the pages that call it are the same for everyone.
 */
const PAGE = 50;

/**
 * `next build` runs with production settings and no database; pages are rendered per request, so
 * this guard only matters if the build ever evaluates one.
 */
const building = () => process.env.NEXT_PHASE === "phase-production-build";

/** The departments with their sub-categories and published-product counts (decision #27; public). */
export async function loadDepartments(): Promise<Department[]> {
  if (building()) return [];
  return catalogDepartments(webPool());
}

/** Every published product, optionally of one category and one of its sub-categories (filtered by the database). */
export async function loadCatalog(
  category?: string,
  subCategory?: string | null,
): Promise<ProductResponse[]> {
  if (building()) return [];
  const all: ProductResponse[] = [];
  let cursor: string | null = null;
  do {
    const page = await catalogProducts(webPool(), {
      category: category ?? null,
      subCategory: subCategory ?? null,
      cursor,
      pageSize: PAGE,
    });
    all.push(...page.items.map(productView));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return all;
}

export async function loadProduct(id: string): Promise<ProductResponse | null> {
  const product = await catalogProduct(webPool(), id);
  return product === null ? null : productView(product);
}

export type ProductPageView =
  | { status: "AVAILABLE"; product: ProductResponse }
  | { status: "UNAVAILABLE"; id: string };

/** A product page's data: the product, a calm "unavailable" for one that was published and is hidden or archived, or null. */
export async function loadProductPage(id: string): Promise<ProductPageView | null> {
  const page = await catalogProductPage(webPool(), id);
  if (page === null) return null;
  if (page.status === "UNAVAILABLE") return { status: "UNAVAILABLE", id: page.productId };
  return { status: "AVAILABLE", product: productView(page.product) };
}

/** One page of a shop's published products (public data only), with the cursor of the next page. */
export async function loadStoreProducts(
  handle: string,
  cursor: string | null,
): Promise<{ items: ProductResponse[]; nextCursor: string | null }> {
  if (building()) return { items: [], nextCursor: null };
  const page = await storeProducts(webPool(), { handle, cursor, pageSize: 12 });
  return { items: page.items.map(productView), nextCursor: page.nextCursor };
}

/**
 * Public review summaries for many products at once, for cards and rails: one query per
 * REVIEW_SUMMARY_MAX ids (the same read behind /api/v1/review-summaries), never one per product.
 * Products with no public reviews are left out, so a card shows no rating for them.
 */
export async function loadRatings(productIds: readonly string[]): Promise<Record<string, RatingFigures>> {
  if (building()) return {};
  const ids = [...new Set(productIds)];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += REVIEW_SUMMARY_MAX) chunks.push(ids.slice(i, i + REVIEW_SUMMARY_MAX));
  const found = await Promise.all(chunks.map((chunk) => reviewSummaries(webPool(), chunk)));
  const out: Record<string, RatingFigures> = {};
  for (const summary of found.flat()) {
    if (summary.count > 0)
      out[summary.productId] = { count: summary.count, averageTenths: summary.averageTenths };
  }
  return out;
}

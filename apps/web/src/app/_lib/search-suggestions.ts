import type { SearchSuggestion } from "@delulu/ui";
import type { ProductResponse } from "./api";
import { SHOP_CONFIG } from "./shop-config";

type Department = { slug: string; name: string };

/**
 * Suggestions for what the shopper has typed, from the catalogue the browser already holds: the
 * same match the search page uses (the name or hook contains the text, ignoring case), plus the
 * departments whose name contains it. Empty below the minimum length.
 */
export function suggestionsFor(
  query: string,
  products: readonly ProductResponse[],
  categories: readonly Department[],
): SearchSuggestion[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < SHOP_CONFIG.suggest.minChars) return [];
  const departments = categories
    .filter((category) => category.name.toLowerCase().includes(needle))
    .slice(0, SHOP_CONFIG.suggest.maxCategories)
    .map((category) => ({
      id: `c-${category.slug}`,
      label: category.name,
      href: `/c/${category.slug}`,
      kind: "Department",
    }));
  const matches = products
    .filter((product) => `${product.name} ${product.hook ?? ""}`.toLowerCase().includes(needle))
    .slice(0, SHOP_CONFIG.suggest.maxProducts)
    .map((product) => ({
      id: `p-${product.id}`,
      label: product.name,
      href: `/p/${product.id}`,
      kind: "Product",
    }));
  return [...departments, ...matches];
}

/** Edit distance between two strings (insert, delete, replace each cost one). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min((previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
}

function trigramsOf(text: string): Set<string> {
  const padded = `  ${text} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i += 1) out.add(padded.slice(i, i + 3));
  return out;
}

/** 0 to 1: how alike two lowercase words are, by edit distance and by shared trigrams (the better of the two). */
export function similarity(a: string, b: string): number {
  if (a.length === 0 || b.length === 0) return 0;
  const byEdits = 1 - editDistance(a, b) / Math.max(a.length, b.length);
  const x = trigramsOf(a);
  const y = trigramsOf(b);
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared += 1;
  const byTrigrams = (2 * shared) / (x.size + y.size);
  return Math.max(byEdits, byTrigrams);
}

/**
 * The product names closest to what was typed, best first, for the "did you mean" lines. Each
 * name is compared whole and word by word; names below the configured similarity are left out.
 * Computed in the browser over the catalogue it already holds.
 */
export function closestNames(
  query: string,
  products: readonly ProductResponse[],
  limit: number = SHOP_CONFIG.suggest.maxAlternatives,
): ProductResponse[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  return products
    .map((product) => {
      const name = product.name.toLowerCase();
      const words = name.split(/[^a-z0-9]+/).filter((word) => word.length > 0);
      const score = Math.max(similarity(needle, name), ...words.map((word) => similarity(needle, word)));
      return { product, score };
    })
    .filter(({ score }) => score >= SHOP_CONFIG.suggest.minSimilarity)
    .sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
    .slice(0, limit)
    .map(({ product }) => product);
}

export type SuggestionResult = {
  rows: SearchSuggestion[];
  /** "No products found for '<text>'" when the text matches no product; null otherwise. */
  notice: string | null;
};

/**
 * The header's suggestions: matches when there are any; when no product matches, a notice plus up
 * to three closest names and the department links. Nothing below the minimum length, and nothing
 * claimed while the catalogue has not loaded.
 */
export function suggestionResult(
  query: string,
  products: readonly ProductResponse[],
  categories: readonly Department[],
): SuggestionResult {
  const text = query.trim();
  if (text.length < SHOP_CONFIG.suggest.minChars) return { rows: [], notice: null };
  const rows = suggestionsFor(text, products, categories);
  if (rows.some((row) => row.kind === "Product") || products.length === 0) return { rows, notice: null };
  const alternatives = closestNames(text, products).map((product) => ({
    id: `d-${product.id}`,
    label: product.name,
    href: `/search?q=${encodeURIComponent(product.name)}`,
    kind: "Did you mean",
  }));
  const departments = categories.map((category) => ({
    id: `c-${category.slug}`,
    label: category.name,
    href: `/c/${category.slug}`,
    kind: "Department",
  }));
  return { rows: [...alternatives, ...departments], notice: noProductsText(text) };
}

export function noProductsText(text: string): string {
  return `No products found for “${text}”`;
}

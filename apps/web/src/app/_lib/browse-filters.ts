import { rupees } from "@delulu/core";
import type { ProductGridItem } from "@delulu/ui";
import { PRICE_STEPS } from "./price-steps";
import { isSortKey, type SortKey } from "./sort-items";

/**
 * The filters and sort of the category and search pages. They live in the address query so a
 * filtered page can be shared and the back button works: `inStock=1`, `onSale=1`, `zap=1`,
 * `shop=<shop name>`, `min=` and `max=` (a price step in whole rupees), `sort=`. Anything else in
 * the query (such as the search text `q`) is left alone. Values from the address are never
 * trusted: an unknown sort or a price that is not one of the steps reads as "not set".
 */
export interface BrowseFilters {
  inStock: boolean;
  onSale: boolean;
  zap: boolean;
  shop: string;
  min: string;
  max: string;
  sort: SortKey;
}

export const NO_FILTERS: BrowseFilters = {
  inStock: false,
  onSale: false,
  zap: false,
  shop: "",
  min: "",
  max: "",
  sort: "match",
};

/** The longest shop name read from the address (a shop name is at most this long). */
const SHOP_NAME_MAX = 120;

const STEP_VALUES: ReadonlySet<string> = new Set(PRICE_STEPS.map((step) => step.value));

interface ParamReader {
  get(name: string): string | null;
}

export function parseBrowseFilters(params: ParamReader): BrowseFilters {
  const flag = (name: string) => params.get(name) === "1";
  const step = (name: string) => {
    const value = params.get(name) ?? "";
    return STEP_VALUES.has(value) ? value : "";
  };
  const sort = params.get("sort") ?? "";
  const shop = (params.get("shop") ?? "").trim();
  return {
    inStock: flag("inStock"),
    onSale: flag("onSale"),
    zap: flag("zap"),
    shop: shop.length <= SHOP_NAME_MAX ? shop : "",
    min: step("min"),
    max: step("max"),
    sort: isSortKey(sort) ? sort : "match",
  };
}

/** The query string for `filters` on top of `base` (other keys such as `q` are kept; defaults are left out). */
export function browseFiltersToQuery(
  filters: BrowseFilters,
  base: ParamReader & { toString(): string },
): string {
  const next = new URLSearchParams(base.toString());
  for (const key of ["inStock", "onSale", "zap", "shop", "min", "max", "sort"]) next.delete(key);
  if (filters.inStock) next.set("inStock", "1");
  if (filters.onSale) next.set("onSale", "1");
  if (filters.zap) next.set("zap", "1");
  if (filters.shop) next.set("shop", filters.shop);
  if (filters.min) next.set("min", filters.min);
  if (filters.max) next.set("max", filters.max);
  if (filters.sort !== "match") next.set("sort", filters.sort);
  return next.toString();
}

/** How many filters (not the sort) are switched on. */
export function activeFilterCount(filters: BrowseFilters): number {
  return [
    filters.inStock,
    filters.onSale,
    filters.zap,
    filters.shop !== "",
    filters.min !== "",
    filters.max !== "",
  ].filter(Boolean).length;
}

/** The shop names present in `items`, sorted, each once. */
export function shopsOf(items: readonly ProductGridItem[]): string[] {
  return [...new Set(items.map((item) => item.storeName))].sort((a, b) =>
    a.localeCompare(b, "en", { sensitivity: "base" }),
  );
}

/**
 * The items that pass every filter that is on. Prices are compared as bigint paise. A shop that is
 * not among the items (an old shared link) is ignored rather than emptying the page.
 */
export function filterItems(
  items: readonly ProductGridItem[],
  filters: BrowseFilters,
  shops: readonly string[] = shopsOf(items),
): ProductGridItem[] {
  const shop = shops.includes(filters.shop) ? filters.shop : "";
  const min = filters.min ? rupees(BigInt(filters.min)) : null;
  const max = filters.max ? rupees(BigInt(filters.max)) : null;
  return items.filter((item) => {
    if (min !== null && item.pricePaise < min) return false;
    if (max !== null && item.pricePaise > max) return false;
    if (filters.zap && !item.zapEligible) return false;
    if (filters.inStock && item.stock?.state === "sold-out") return false;
    if (
      filters.onSale &&
      !(item.referencePricePaise !== undefined && item.referencePricePaise > item.pricePaise)
    ) {
      return false;
    }
    if (shop && item.storeName !== shop) return false;
    return true;
  });
}

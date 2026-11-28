import type { ProductGridItem } from "@delulu/ui";
import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  type BrowseFilters,
  browseFiltersToQuery,
  filterItems,
  NO_FILTERS,
  parseBrowseFilters,
  shopsOf,
} from "./browse-filters";

const item = (id: string, over: Partial<ProductGridItem> = {}): ProductGridItem =>
  ({
    id,
    name: id,
    href: "/",
    hue: 0,
    storeName: "Alpha",
    pricePaise: 500_000n,
    zapEligible: false,
    stock: { state: "in-stock" },
    ...over,
  }) as ProductGridItem;

const items = [
  item("cheap", { pricePaise: 50_000n }),
  item("sale", { pricePaise: 80_000n, referencePricePaise: 100_000n, storeName: "Beta" }),
  item("zap", { zapEligible: true, storeName: "Beta" }),
  item("gone", { stock: { state: "sold-out" }, pricePaise: 2_000_000n }),
];

const on = (over: Partial<BrowseFilters>): BrowseFilters => ({ ...NO_FILTERS, ...over });
const ids = (list: readonly ProductGridItem[]) => list.map((i) => i.id);

describe("parseBrowseFilters and browseFiltersToQuery", () => {
  it("reads the query and writes it back, keeping other keys and leaving defaults out", () => {
    const params = new URLSearchParams("q=tea&inStock=1&shop=Beta&min=1000&sort=favourites");
    const filters = parseBrowseFilters(params);
    expect(filters).toEqual(on({ inStock: true, shop: "Beta", min: "1000", sort: "favourites" }));
    const query = new URLSearchParams(browseFiltersToQuery(filters, params));
    expect(query.get("q")).toBe("tea");
    expect(query.get("inStock")).toBe("1");
    expect(query.get("onSale")).toBeNull();
    expect(query.get("sort")).toBe("favourites");
    expect(browseFiltersToQuery(NO_FILTERS, new URLSearchParams("q=tea&sort=name&zap=1"))).toBe("q=tea");
  });
  it("does not trust the address: unknown sorts and prices that are not steps read as unset", () => {
    const filters = parseBrowseFilters(
      new URLSearchParams(`sort=hack&min=12345&max=99999999999999999999&zap=yes&shop=${"x".repeat(500)}`),
    );
    expect(filters).toEqual(NO_FILTERS);
  });
  it("round-trips every filter", () => {
    const all = on({
      inStock: true,
      onSale: true,
      zap: true,
      shop: "Dosa & Co",
      min: "1000",
      max: "100000",
      sort: "sale-first",
    });
    const query = browseFiltersToQuery(all, new URLSearchParams());
    expect(parseBrowseFilters(new URLSearchParams(query))).toEqual(all);
  });
});

describe("filterItems", () => {
  it("In stock leaves out sold-out products", () => {
    expect(ids(filterItems(items, on({ inStock: true })))).toEqual(["cheap", "sale", "zap"]);
  });
  it("On sale keeps only a real reference price above the price", () => {
    expect(ids(filterItems(items, on({ onSale: true })))).toEqual(["sale"]);
  });
  it("Zap keeps Zap-eligible products", () => {
    expect(ids(filterItems(items, on({ zap: true })))).toEqual(["zap"]);
  });
  it("Shop keeps one shop; a shop that is not in the results is ignored", () => {
    expect(ids(filterItems(items, on({ shop: "Beta" })))).toEqual(["sale", "zap"]);
    expect(filterItems(items, on({ shop: "Nobody" }))).toHaveLength(4);
  });
  it("price range compares exact paise from whole-rupee steps", () => {
    // 1000 rupees = 100_000 paise
    expect(ids(filterItems(items, on({ min: "1000" })))).toEqual(["zap", "gone"]);
    expect(ids(filterItems(items, on({ max: "1000" })))).toEqual(["cheap", "sale"]);
  });
  it("combines filters", () => {
    expect(ids(filterItems(items, on({ inStock: true, shop: "Beta", onSale: true })))).toEqual(["sale"]);
  });
});

describe("shopsOf and activeFilterCount", () => {
  it("lists each shop once, sorted", () => {
    expect(shopsOf(items)).toEqual(["Alpha", "Beta"]);
  });
  it("counts filters, not the sort", () => {
    expect(activeFilterCount(NO_FILTERS)).toBe(0);
    expect(activeFilterCount(on({ inStock: true, shop: "Beta", sort: "name" }))).toBe(2);
  });
});

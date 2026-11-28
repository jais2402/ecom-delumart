"use client";

import { Heading, NoResults, ProductGrid, SearchBar, SortMenu, ViewToggle } from "@delulu/ui";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef } from "react";
import { CATEGORIES } from "../../data/seed-catalog";
import { BrowseFilterPanel } from "../_components/BrowseFilterPanel";
import { toShopGridItem } from "../_components/shop-items";
import { trackClient } from "../_lib/analytics";
import type { ProductResponse } from "../_lib/api";
import { useBlockedSellerKeys, withoutBlocked } from "../_lib/blocks-store";
import { filterItems, shopsOf } from "../_lib/browse-filters";
import type { RatingsById } from "../_lib/ratings";
import { closestNames } from "../_lib/search-suggestions";
import { isSortKey, SORT_OPTIONS, sortItems } from "../_lib/sort-items";
import { useBrowseFilters } from "../_lib/use-browse-filters";
import { usePublicCatalog } from "../_lib/use-public-catalog";
import { useBrowseView } from "../_lib/view-mode";

export function SearchResults({
  products: initial,
  ratings = {},
}: {
  products: readonly ProductResponse[];
  /** Public review summaries by product id, read by the page in one batch. */
  ratings?: RatingsById;
}) {
  const { products: all } = usePublicCatalog(initial);
  const blocked = useBlockedSellerKeys();
  const products = useMemo(() => withoutBlocked(all, blocked), [all, blocked]);
  const router = useRouter();
  const query = useSearchParams().get("q") ?? "";
  const { filters, change, reset } = useBrowseFilters();
  const [view, setView] = useBrowseView();

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return products
      .filter((product) => `${product.name} ${product.hook ?? ""}`.toLowerCase().includes(needle))
      .map((product) => toShopGridItem(product, ratings[product.id]));
  }, [products, query, ratings]);
  const shops = useMemo(() => shopsOf(results), [results]);
  const shown = useMemo(
    () => sortItems(filterItems(results, filters, shops), filters.sort, ratings),
    [results, filters, shops, ratings],
  );
  // when nothing matches: the closest names (matched in the browser) to try instead
  const alternatives = useMemo(
    () =>
      query.trim() && results.length === 0
        ? closestNames(query, products).map((product) => ({
            label: product.name,
            href: `/search?q=${encodeURIComponent(product.name)}`,
          }))
        : [],
    [query, results.length, products],
  );
  const departments = CATEGORIES.map((category) => ({ label: category.name, href: `/c/${category.slug}` }));

  // one search event per query: its length and result count only, never the query itself
  const tracked = useRef<string | null>(null);
  useEffect(() => {
    const needle = query.trim();
    if (!needle || tracked.current === needle) return;
    tracked.current = needle;
    trackClient("search", { resultCount: results.length, queryLength: needle.length });
  }, [query, results.length]);

  function search(next: string) {
    router.replace(next ? `/search?q=${encodeURIComponent(next)}` : "/search");
  }

  return (
    <div className="flex flex-col gap-4">
      <Heading level={1} size="lg">
        {query ? `Results for “${query}”` : "Search"}
      </Heading>
      <SearchBar
        label="Search products"
        key={query}
        defaultValue={query}
        onSearch={search}
        className="max-w-reading"
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-sm text-fg-muted">
          {query
            ? shown.length === results.length
              ? `${results.length} ${results.length === 1 ? "product" : "products"} found`
              : `Showing ${shown.length} of ${results.length} products found`
            : "Type a name or a hook."}
        </p>
        {query && results.length > 1 ? (
          <div className="flex flex-wrap items-center gap-3">
            <ViewToggle value={view} onChange={setView} />
            <SortMenu
              options={SORT_OPTIONS}
              value={filters.sort}
              onChange={(key) => isSortKey(key) && change({ sort: key })}
            />
          </div>
        ) : null}
      </div>
      {query && results.length === 0 ? (
        <NoResults query={query.trim()} alternatives={alternatives} departments={departments} />
      ) : query ? (
        <div className="grid items-start gap-6 md:grid-cols-[16rem_minmax(0,1fr)]">
          <BrowseFilterPanel filters={filters} shops={shops} onChange={change} onReset={reset} />
          <ProductGrid
            items={shown}
            label="Search results"
            layout={view}
            headingLevel={2}
            emptyTitle="No products match these filters"
            emptyDescription="Clear a filter or widen the price range."
          />
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { ProductGrid, type ProductGridItem, SortMenu, ViewToggle } from "@delulu/ui";
import { useMemo } from "react";
import { BrowseFilterPanel } from "../../_components/BrowseFilterPanel";
import { useBlockedSellerKeys } from "../../_lib/blocks-store";
import { filterItems, shopsOf } from "../../_lib/browse-filters";
import type { RatingsById } from "../../_lib/ratings";
import { isSortKey, SORT_OPTIONS, sortItems } from "../../_lib/sort-items";
import { useBrowseFilters } from "../../_lib/use-browse-filters";
import { useBrowseView } from "../../_lib/view-mode";

/**
 * `sellers` maps a product id to its seller key, so products of shops the viewer blocked can be
 * left out; `ratings` are the public review summaries (for the Favourites sort). The filters and
 * the sort are kept in the address query, so a filtered page can be shared.
 */
export function CategoryBrowser({
  items: all,
  sellers = {},
  ratings = {},
}: {
  items: readonly ProductGridItem[];
  sellers?: Readonly<Record<string, string>>;
  ratings?: RatingsById;
}) {
  const blocked = useBlockedSellerKeys();
  const items = useMemo(
    () => all.filter((item) => !blocked.has(sellers[item.id] ?? "")),
    [all, blocked, sellers],
  );
  const { filters, change, reset } = useBrowseFilters();
  const [view, setView] = useBrowseView();
  const shops = useMemo(() => shopsOf(items), [items]);
  const visible = useMemo(
    () => sortItems(filterItems(items, filters, shops), filters.sort, ratings),
    [items, filters, shops, ratings],
  );

  return (
    <div className="grid items-start gap-6 md:grid-cols-[16rem_minmax(0,1fr)]">
      <BrowseFilterPanel filters={filters} shops={shops} onChange={change} onReset={reset} />
      <div className="min-w-0 rounded-lg bg-surface p-5 md:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-sm text-fg-muted">
            Showing {visible.length} of {items.length} products
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <ViewToggle value={view} onChange={setView} />
            <SortMenu
              options={SORT_OPTIONS}
              value={filters.sort}
              onChange={(key) => isSortKey(key) && change({ sort: key })}
            />
          </div>
        </div>
        <ProductGrid
          items={visible}
          label="Products in this category"
          layout={view}
          headingLevel={2}
          emptyTitle="No products match these filters"
          emptyDescription="Clear a filter or widen the price range."
        />
      </div>
    </div>
  );
}

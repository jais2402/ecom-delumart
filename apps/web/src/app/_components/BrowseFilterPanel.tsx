"use client";

import { FilterPanel } from "@delulu/ui";
import type { BrowseFilters } from "../_lib/browse-filters";
import { PRICE_STEPS } from "../_lib/price-steps";

/**
 * The one filter panel of the category and search pages: price range, In stock, On sale, Shop (from
 * the shops present in the results) and Zap. It only reports changes; the page keeps them in the
 * address (see useBrowseFilters).
 */
export function BrowseFilterPanel({
  filters,
  shops,
  onChange,
  onReset,
  className,
}: {
  filters: BrowseFilters;
  shops: readonly string[];
  onChange: (patch: Partial<BrowseFilters>) => void;
  onReset: () => void;
  className?: string;
}) {
  return (
    <FilterPanel
      {...(className ? { className } : {})}
      priceSteps={PRICE_STEPS}
      minPrice={filters.min}
      maxPrice={filters.max}
      onPriceChange={({ min, max }) => onChange({ min, max })}
      inStockOnly={filters.inStock}
      onInStockOnlyChange={(inStock) => onChange({ inStock })}
      onSaleOnly={filters.onSale}
      onOnSaleOnlyChange={(onSale) => onChange({ onSale })}
      shops={shops}
      shop={shops.includes(filters.shop) ? filters.shop : ""}
      onShopChange={(shop) => onChange({ shop })}
      zapOnly={filters.zap}
      onZapOnlyChange={(zap) => onChange({ zap })}
      onReset={onReset}
    />
  );
}

"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import { type BrowseFilters, browseFiltersToQuery, NO_FILTERS, parseBrowseFilters } from "./browse-filters";

/**
 * The filters and sort of the page, read from and written to the address query (replace, not push,
 * so each tick of a switch does not add a history entry; the page does not scroll to the top).
 */
export function useBrowseFilters(): {
  filters: BrowseFilters;
  change: (patch: Partial<BrowseFilters>) => void;
  reset: () => void;
} {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const filters = useMemo(() => parseBrowseFilters(params), [params]);

  const write = useCallback(
    (next: BrowseFilters) => {
      const query = browseFiltersToQuery(next, params);
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );
  const change = useCallback(
    (patch: Partial<BrowseFilters>) => write({ ...filters, ...patch }),
    [filters, write],
  );
  // "Clear filters" keeps the chosen sort
  const reset = useCallback(() => write({ ...NO_FILTERS, sort: filters.sort }), [filters.sort, write]);
  return { filters, change, reset };
}

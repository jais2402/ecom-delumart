/**
 * Tunable numbers of the product page (CLAUDE.md invariant 10: no literals in feature code).
 */
export const PRODUCT_PAGE_CONFIG = {
  /** Products in "More you might like": the same category, this product left out. */
  relatedCount: 10,
  /** Latest reviews shown in the Reviews card; the full list is in the reviews section below. */
  reviewPreviewCount: 3,
} as const;

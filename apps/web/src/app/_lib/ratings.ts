/**
 * What a card shows of a product's public reviews: the count and the average in tenths (49 is 4.9),
 * as the review summaries route sends them. A product with no public reviews has no entry.
 */
export interface RatingFigures {
  count: number;
  averageTenths: number;
}

/** Ratings by product id, as the server hands them to the pages. */
export type RatingsById = Readonly<Record<string, RatingFigures>>;

/**
 * "Favourites" order: the better average first; a larger review count breaks a tie, and a product
 * with no reviews comes last. Integer tenths and counts only.
 */
export function compareByFavourite(a: RatingFigures | undefined, b: RatingFigures | undefined): number {
  const x = a && a.count > 0 ? a : undefined;
  const y = b && b.count > 0 ? b : undefined;
  if (x === undefined && y === undefined) return 0;
  if (x === undefined) return 1;
  if (y === undefined) return -1;
  if (x.averageTenths !== y.averageTenths) return y.averageTenths - x.averageTenths;
  return y.count - x.count;
}

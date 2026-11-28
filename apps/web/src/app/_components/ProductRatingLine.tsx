"use client";

import { RatingSummary } from "@delulu/ui";
import { useProductReviews } from "../_lib/use-product-reviews";

/** "★ 4.9 (41) reviews" from the real public review summary, linking to the reviews section; nothing when there are none. */
export function ProductRatingLine({ productId }: { productId: string }) {
  const reviews = useProductReviews(productId);
  if (!reviews || reviews.count <= 0) return null;
  return (
    <RatingSummary averageTenths={reviews.averageTenths} count={reviews.count} href="#reviews-heading" />
  );
}

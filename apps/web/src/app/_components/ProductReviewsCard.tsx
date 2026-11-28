"use client";

import { ReviewsPreview } from "@delulu/ui";
import { PRODUCT_PAGE_CONFIG } from "../_lib/product-page-config";
import { formatReviewDay } from "../_lib/reviews";
import { useProductReviews } from "../_lib/use-product-reviews";

/**
 * The latest public reviews of a product in a card with a "See more" link to the full reviews
 * section. Reviews have no id by design (decisions.md #14), so the card keys them by position.
 */
export function ProductReviewsCard({ productId }: { productId: string }) {
  const reviews = useProductReviews(productId);
  if (!reviews || reviews.count <= 0) return null;
  const items = reviews.items.slice(0, PRODUCT_PAGE_CONFIG.reviewPreviewCount).map((review, index) => ({
    id: String(index),
    handle: review.author?.handle ?? null,
    rating: review.rating,
    dateLabel: formatReviewDay(review.createdOn),
    title: review.title,
    body: review.body,
  }));
  return <ReviewsPreview count={reviews.count} items={items} seeMoreHref="#reviews-heading" />;
}

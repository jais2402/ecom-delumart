import type { ComponentPropsWithRef } from "react";
import { StarRating } from "../../atoms/StarRating";
import { cn } from "../../lib/cn";

export type CardRatingProps = Omit<ComponentPropsWithRef<"span">, "children"> & {
  /** The average times ten (49 is 4.9), as the API sends it; never a float. */
  averageTenths: number;
  /** Public reviews behind the average. */
  count: number;
};

/**
 * The rating line of a product card: five stars and the review count in brackets. The stars carry
 * the one accessible name ("4.9 out of 5 stars, 41 reviews"), so the visible count is hidden from
 * screen readers instead of being read twice. Draws nothing without reviews, so a product never
 * shows an invented rating.
 */
export function CardRating({ averageTenths, count, className, ...props }: CardRatingProps) {
  if (count <= 0) return null;
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 font-body text-sm text-fg-muted", className)}
      {...props}
    >
      <StarRating averageTenths={averageTenths} count={count} size="sm" />
      <span aria-hidden="true">({count})</span>
    </span>
  );
}

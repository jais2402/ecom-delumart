import { formatAverage } from "@delulu/core";
import { Star } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type RatingSummaryProps = Omit<ComponentPropsWithRef<"a">, "children" | "href"> & {
  /** The average times ten (49 is 4.9), as the API sends it; never a float. */
  averageTenths: number;
  count: number;
  /** Where "reviews" lead (the reviews section). Without it the summary is plain text. */
  href?: string;
};

/**
 * One line, "★ 4.9 (41) reviews", from a real review summary. Draws nothing when there are no
 * reviews, so a product never shows an invented rating.
 */
export function RatingSummary({ averageTenths, count, href, className, ...props }: RatingSummaryProps) {
  if (count <= 0) return null;
  const body = (
    <>
      <Icon icon={Star} size={16} className="fill-sun stroke-warning" />
      <span className="sr-only">Rated</span>{" "}
      <span className="font-bold text-fg">{formatAverage(averageTenths)}</span> <span>({count})</span>{" "}
      <span>{count === 1 ? "review" : "reviews"}</span>
    </>
  );
  const look = cn("inline-flex items-center gap-1.5 font-body text-sm text-fg-muted", className);
  return href ? (
    <a href={href} className={cn(look, "min-h-touch underline-offset-2 hover:underline")} {...props}>
      {body}
    </a>
  ) : (
    <span className={look}>{body}</span>
  );
}

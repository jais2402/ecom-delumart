import type { ComponentPropsWithRef } from "react";
import { StarRating } from "../../atoms/StarRating";
import { cn } from "../../lib/cn";

export type ReviewCardProps = Omit<ComponentPropsWithRef<"article">, "children" | "title"> & {
  /** The public handle without the @; "Verified owner" is drawn when there is none. */
  handle: string | null;
  /** 1 to 5. */
  rating: number;
  /** Already formatted, e.g. "28 Nov 2026". */
  dateLabel: string;
  title?: string | null;
  body?: string | null;
};

/** One public review: a round initial, the handle, the date, the stars and the words. */
export function ReviewCard({ handle, rating, dateLabel, title, body, className, ...props }: ReviewCardProps) {
  const who = handle ? `@${handle}` : "Verified owner";
  const initial = (handle ?? "V").charAt(0).toUpperCase();
  return (
    <article className={cn("flex gap-3 font-body", className)} {...props}>
      <span
        aria-hidden="true"
        className="inline-flex size-10 shrink-0 items-center justify-center rounded-pill bg-action-soft text-sm font-bold text-fg"
      >
        {initial}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <span className="text-sm font-bold break-all text-fg">{who}</span>
          <span className="text-xs text-fg-muted">{dateLabel}</span>
        </div>
        <StarRating averageTenths={rating * 10} label={`Rated ${rating} out of 5`} size="sm" />
        {title ? <p className="text-sm font-semibold break-words text-fg">{title}</p> : null}
        {body ? <p className="text-sm break-words whitespace-pre-wrap text-fg-muted">{body}</p> : null}
      </div>
    </article>
  );
}

import { type ComponentPropsWithRef, useId } from "react";
import { Heading } from "../../atoms/Heading";
import { cn } from "../../lib/cn";
import { ReviewCard, type ReviewCardProps } from "../../molecules/ReviewCard";

export type ReviewsPreviewProps = Omit<ComponentPropsWithRef<"section">, "children"> & {
  /** How many reviews the product has in all. */
  count: number;
  /** The latest few, newest first. */
  items: readonly (ReviewCardProps & { id: string })[];
  /** Where "See more" goes: the full reviews section. */
  seeMoreHref: string;
};

/** A white card titled "Reviews (n)" with a "See more" link and the latest real reviews. Draws nothing without reviews. */
export function ReviewsPreview({ count, items, seeMoreHref, className, ...props }: ReviewsPreviewProps) {
  const headingId = useId();
  if (count <= 0 || items.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className={cn("flex flex-col gap-4 rounded-lg bg-surface p-4 md:p-5", className)}
      {...props}
    >
      <div className="flex items-center justify-between gap-3">
        <Heading level={2} size="md" id={headingId} className="text-xl">
          Reviews ({count})
        </Heading>
        <a
          href={seeMoreHref}
          aria-label="See more reviews"
          className="inline-flex min-h-touch items-center font-body text-sm font-semibold text-fg underline underline-offset-2 hover:text-action"
        >
          See more
        </a>
      </div>
      <ul className="flex flex-col divide-y divide-border">
        {items.map(({ id, ...review }) => (
          <li key={id} className="py-4 first:pt-0 last:pb-0">
            <ReviewCard {...review} />
          </li>
        ))}
      </ul>
    </section>
  );
}

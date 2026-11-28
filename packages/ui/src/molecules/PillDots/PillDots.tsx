import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";

export type PillDotsProps = Omit<ComponentPropsWithRef<"div">, "children" | "onSelect"> & {
  count: number;
  /** Zero-based index of the current item. */
  current: number;
  onSelect: (index: number) => void;
  /** Names the group, e.g. "Choose a slide". */
  label?: string;
  /** Names one dot. */
  itemLabel?: (index: number, count: number) => string;
};

/**
 * Pill-shaped dot indicators: the current one is a long pill, the rest are round. Each is a button
 * with a 44px touch target; the current one is `aria-current`.
 */
export function PillDots({
  count,
  current,
  onSelect,
  label = "Choose a slide",
  itemLabel = (index, total) => `Show slide ${index + 1} of ${total}`,
  className,
  ...props
}: PillDotsProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields; this is a labelled group of buttons
    <div role="group" aria-label={label} className={cn("flex items-center", className)} {...props}>
      {Array.from({ length: count }, (_, index) => (
        <button
          // biome-ignore lint/suspicious/noArrayIndexKey: dots have no identity beyond their position
          key={index}
          type="button"
          aria-label={itemLabel(index, count)}
          aria-current={index === current ? "true" : undefined}
          onClick={() => onSelect(index)}
          className="group inline-flex min-h-touch min-w-touch items-center justify-center rounded-pill"
        >
          <span
            aria-hidden="true"
            className={cn(
              "block h-2 rounded-pill transition-all duration-base motion-reduce:transition-none",
              index === current ? "w-6 bg-fg" : "w-2 bg-border-strong group-hover:bg-fg-muted",
            )}
          />
        </button>
      ))}
    </div>
  );
}

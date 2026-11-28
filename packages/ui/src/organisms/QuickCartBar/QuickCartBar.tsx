import type { ComponentPropsWithRef } from "react";
import { Button } from "../../atoms/Button";
import { Price } from "../../atoms/Price";
import { cn } from "../../lib/cn";
import { QuickCartChip } from "../../molecules/QuickCartChip";

export type QuickCartBarLine = {
  id: string;
  name: string;
  /** Shown as "2 × Name" when above 1. */
  quantity?: number;
  /** The server's price for the line, in paise. */
  linePricePaise: bigint;
  href?: string;
};

export type QuickCartBarProps = Omit<ComponentPropsWithRef<"section">, "children" | "aria-label"> & {
  lines: readonly QuickCartBarLine[];
  /** How many items the cart holds (can exceed `lines` while lines are still loading). */
  itemCount: number;
  /** The server-priced total in paise; null when the browser has none (signed out). */
  totalPaise: bigint | null;
  /** Said in place of the total when there is none. */
  noTotalNote?: string;
  /** The cart page: where the "+N more" chip and the phone summary go. */
  cartHref: string;
  /** Where the pill button goes. */
  actionHref: string;
  /** "Checkout" only when the button can start checkout; otherwise "View cart". */
  actionLabel: string;
  onRemove: (lineId: string) => void;
  /** Chips shown before "+N more". */
  maxChips?: number;
  /** Hide the bar below 768px (a page with its own sticky purchase bar). */
  hideOnPhone?: boolean;
  /** Sit above the fixed mobile tab bar on phones (default), or at the very bottom. */
  aboveTabBar?: boolean;
};

/**
 * A bar fixed to the bottom of the screen while the cart has items. From 768px: outlined chips for
 * the first lines, a "+N more" chip, the total and the main-action pill. On phones: "N items ·
 * total" (a link to the cart) and the pill. Every amount is passed in as the server priced it.
 * Render it only when the cart is not empty. Its page needs bottom room: the Daydream base styles
 * add it to the body when a `data-quick-cart` element is present.
 */
export function QuickCartBar({
  lines,
  itemCount,
  totalPaise,
  noTotalNote,
  cartHref,
  actionHref,
  actionLabel,
  onRemove,
  maxChips = 3,
  hideOnPhone = false,
  aboveTabBar = true,
  className,
  ...props
}: QuickCartBarProps) {
  const shown = lines.slice(0, maxChips);
  const more = Math.max(itemCount - shown.length, 0);
  const itemsText = `${itemCount} ${itemCount === 1 ? "item" : "items"}`;
  return (
    <section
      aria-label="Quick cart"
      data-quick-cart={hideOnPhone ? "desktop" : "all"}
      className={cn(
        "fixed inset-x-0 z-30 border-t border-border bg-surface shadow-bar md:bottom-0",
        aboveTabBar ? "bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))]" : "bottom-0",
        hideOnPhone && "max-md:hidden",
        className,
      )}
      {...props}
    >
      <div className="mx-auto flex max-w-content items-center gap-3 px-4 py-2 md:gap-4 md:py-3">
        <a
          href={cartHref}
          className="flex min-h-touch min-w-0 flex-1 items-center gap-1 rounded-md text-sm font-semibold text-fg md:hidden"
        >
          <span>{itemsText}</span>
          {totalPaise === null ? null : (
            <>
              <span aria-hidden="true">·</span>
              <Price amountPaise={totalPaise} display="exact" className="text-base font-bold" />
            </>
          )}
        </a>
        <ul className="-m-1 hidden min-w-0 flex-1 items-center gap-2 overflow-hidden p-1 md:flex">
          {shown.map((line) => (
            <QuickCartChip
              key={line.id}
              name={line.name}
              linePricePaise={line.linePricePaise}
              onRemove={() => onRemove(line.id)}
              {...(line.quantity !== undefined ? { quantity: line.quantity } : {})}
              {...(line.href !== undefined ? { href: line.href } : {})}
            />
          ))}
          {more > 0 ? (
            <li className="shrink-0">
              <a
                href={cartHref}
                aria-label={`+${more} more, view cart`}
                className="inline-flex min-h-touch items-center rounded-pill border border-border-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-action-soft"
              >
                +{more} more
              </a>
            </li>
          ) : null}
        </ul>
        <div className="hidden shrink-0 flex-col items-end leading-tight md:flex">
          {totalPaise === null ? (
            noTotalNote ? (
              <span className="max-w-[12rem] text-right text-xs text-fg-muted">{noTotalNote}</span>
            ) : null
          ) : (
            <>
              <span className="text-xs text-fg-muted">Total</span>
              <Price
                amountPaise={totalPaise}
                display="exact"
                data-testid="quick-cart-total"
                className="text-2xl font-bold"
              />
            </>
          )}
        </div>
        <Button asChild variant="cta" size="lg" className="shrink-0 max-md:px-5 max-md:text-base">
          <a href={actionHref}>{actionLabel}</a>
        </Button>
      </div>
    </section>
  );
}

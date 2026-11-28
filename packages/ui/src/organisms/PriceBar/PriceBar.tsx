import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "../../lib/cn";

export type PriceBarProps = Omit<ComponentPropsWithRef<"section">, "children"> & {
  /** The big price (and its struck-through reference price), drawn in light text. */
  price: ReactNode;
  /** Small lines under the price: a badge, a note. */
  meta?: ReactNode;
  /** The purchase buttons. */
  children: ReactNode;
  /** Messages that belong to the purchase (an error, a notice), above the buttons. */
  notice?: ReactNode;
};

/**
 * The dark purchase bar of the product page: the price on the left and the buy buttons on the
 * right. Below 768px it is fixed above the tab bar so the purchase is always in reach; from 768px
 * it sits in the page's right column. The page leaves room under its content for the fixed bar.
 */
export function PriceBar({
  price,
  meta,
  children,
  notice,
  "aria-label": label = "Price and purchase",
  className,
  ...props
}: PriceBarProps) {
  return (
    <section
      aria-label={label}
      data-price-bar=""
      className={cn(
        "fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 flex flex-col gap-3 bg-ink p-3 text-fg-on-ink shadow-overlay",
        "md:static md:rounded-xl md:p-6 md:shadow-none",
        className,
      )}
      {...props}
    >
      {notice ? <div className="flex flex-col gap-2">{notice}</div> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 md:flex-col md:items-stretch">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-2 text-2xl font-bold md:text-4xl">{price}</div>
          {meta ? <div className="hidden flex-wrap items-center gap-2 md:flex">{meta}</div> : null}
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2 md:flex-none md:justify-start">
          {children}
        </div>
      </div>
    </section>
  );
}

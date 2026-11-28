"use client";

import { ChevronDown } from "lucide-react";
import { type ComponentPropsWithRef, type ReactNode, useId, useState } from "react";
import { FictionLabel } from "../../atoms/FictionLabel";
import { Heading } from "../../atoms/Heading";
import { Icon } from "../../atoms/Icon";
import { Price } from "../../atoms/Price";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";
import type { OrderItem } from "../OrderItemsList";

export type CheckoutSummaryProps = Omit<ComponentPropsWithRef<"section">, "children"> & {
  /** How many items are being bought, for "Items (n)". */
  itemCount: number;
  itemsTotalPaise: bigint;
  /** Seller and platform discounts together; 0n or omitted hides the row. */
  discountPaise?: bigint;
  /** Sum of the delivery fees from the server's quote; 0n reads "Free". */
  deliveryFeePaise: bigint;
  /** Computed by the pricing function, never here. */
  totalPaise: bigint;
  /** Between Delivery and Total, e.g. the coupon row. */
  coupon?: ReactNode;
  /** The pay button (and anything that must stay visible while the details are folded on phones). */
  cta: ReactNode;
  items: readonly OrderItem[];
  /** Where "Change cart" goes. */
  changeHref: string;
  changeLabel?: string;
};

function Row({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3", strong && "border-t border-border pt-3")}>
      <dt className={cn("text-fg", strong ? "text-lg font-bold" : "text-fg-muted")}>{label}</dt>
      <dd className={strong ? "text-lg font-bold" : undefined}>{children}</dd>
    </div>
  );
}

/**
 * The checkout's order summary: totals, a coupon slot, the pay button, then the items with photos
 * and a count badge. From 1024px it is one card (the page makes it sticky); on phones the details fold
 * behind a bar that shows the total, and the pay button stays in view under it.
 */
export function CheckoutSummary({
  itemCount,
  itemsTotalPaise,
  discountPaise,
  deliveryFeePaise,
  totalPaise,
  coupon,
  cta,
  items,
  changeHref,
  changeLabel = "Change cart",
  className,
  ...props
}: CheckoutSummaryProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <section
      aria-label="Order summary"
      className={cn("flex min-w-0 flex-col gap-3 rounded-lg bg-surface p-4 font-body md:p-6", className)}
      {...props}
    >
      <Heading level={2} size="sm" className="hidden lg:block">
        Order summary
      </Heading>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-touch w-full items-center justify-between gap-3 rounded-lg border border-border px-4 py-2 text-left font-bold text-fg hover:bg-action-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus lg:hidden"
      >
        <span className="flex items-center gap-2">
          Order summary
          <Icon
            icon={ChevronDown}
            size={18}
            className={cn(
              "transition-transform duration-fast motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </span>
        <Price amountPaise={totalPaise} display="exact" />
      </button>
      <div id={bodyId} className={cn("flex-col gap-3 lg:flex", open ? "flex" : "hidden")}>
        <dl className="flex flex-col gap-2 text-base">
          <Row label={`Items (${itemCount})`}>
            <Price amountPaise={itemsTotalPaise} display="exact" />
          </Row>
          {discountPaise && discountPaise > 0n ? (
            <Row label="Discount">
              <span aria-hidden="true">−</span>
              <Price amountPaise={discountPaise} display="exact" />
            </Row>
          ) : null}
          <Row label="Delivery">
            {deliveryFeePaise > 0n ? (
              <Price amountPaise={deliveryFeePaise} display="exact" />
            ) : (
              <span className="font-semibold text-success">Free</span>
            )}
          </Row>
        </dl>
        {coupon}
        <dl className="text-base">
          <Row label="Total" strong>
            <Price amountPaise={totalPaise} display="exact" className="text-lg font-bold" />
          </Row>
        </dl>
      </div>
      <div className="flex flex-col gap-2">
        {cta}
        <FictionLabel>Fictional money</FictionLabel>
      </div>
      <section
        aria-label="Items"
        className={cn("flex-col gap-3 border-t border-border pt-4 lg:flex", open ? "flex" : "hidden")}
      >
        <div className="flex items-center justify-between gap-3">
          <Heading level={3} size="sm">
            Items
          </Heading>
          <a
            href={changeHref}
            className="inline-flex min-h-touch items-center rounded-sm text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            {changeLabel}
          </a>
        </div>
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-3">
              <span className="relative shrink-0">
                <ProductPicture
                  imageSrc={item.imageSrc}
                  hue={item.hue}
                  seed={item.name}
                  alt=""
                  className="size-14"
                />
                <span
                  aria-hidden="true"
                  className="absolute -right-2 -top-2 flex size-5 items-center justify-center rounded-pill bg-ink text-xs font-semibold text-fg-on-ink"
                >
                  1
                </span>
              </span>
              <div className="min-w-0">
                <p className="break-words text-base text-fg">
                  {item.name}
                  <span className="sr-only">, quantity 1</span>
                </p>
                {item.note ? <p className="break-words text-sm text-fg-muted">{item.note}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}

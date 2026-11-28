"use client";

import { X } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Button } from "../../atoms/Button";
import { Icon } from "../../atoms/Icon";
import { Price } from "../../atoms/Price";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";
import { HeaderPopover } from "../../molecules/HeaderPopover";

export type MiniCartLine = {
  id: string;
  name: string;
  sellerName: string;
  href: string;
  hue: number;
  imageSrc?: string | undefined;
  imageAlt?: string;
  pricePaise: bigint;
  /** The usual price; shown struck through, with the price in the sale colour, only when it is above the price. */
  referencePricePaise?: bigint;
};

export type MiniCartProps = Omit<ComponentPropsWithRef<"div">, "children" | "title"> & {
  /** The trigger's accessible name, e.g. "Cart, 2 items". */
  label: string;
  /** What the trigger shows (the cart icon and its count); decorative. */
  trigger: ReactNode;
  triggerClassName?: string;
  /** The cart page: the trigger's address without JavaScript, and the "View cart" button. */
  cartHref: string;
  /** Where "Checkout" goes (the cart page's check-out step, or sign-in first). */
  checkoutHref: string;
  /** Where the empty state sends people. */
  shopHref: string;
  lines: readonly MiniCartLine[];
  /** The server-priced total in paise; null when the browser does not have one (signed out). */
  totalPaise: bigint | null;
  /** Said under the lines when there is no total. */
  noTotalNote?: string;
  /** Lines are still being read. */
  loading?: boolean;
  /** Every product can be owned once, so a line has no quantity: it is removed whole. */
  onRemove: (lineId: string) => void;
};

/**
 * The cart panel of the header: a "Your cart" panel under the cart icon (a bottom sheet on phones)
 * with one row per product (photo, name, seller, price, a remove button) and no quantity control,
 * the total, then "View cart" and "Checkout". The cart icon stays a link to the cart page.
 */
export function MiniCart({
  label,
  trigger,
  triggerClassName,
  cartHref,
  checkoutHref,
  shopHref,
  lines,
  totalPaise,
  noTotalNote,
  loading = false,
  onRemove,
  className,
  ...props
}: MiniCartProps) {
  return (
    <HeaderPopover
      href={cartHref}
      label={label}
      panelLabel="Your cart"
      trigger={trigger}
      panelClassName="md:w-96"
      {...(triggerClassName ? { triggerClassName } : {})}
      {...(className ? { className } : {})}
      {...props}
    >
      <h2 className="hidden border-b border-border px-4 py-3 font-body text-base font-bold md:block">
        Your cart
      </h2>
      {lines.length === 0 ? (
        <div className="flex flex-col items-start gap-3 px-4 py-6">
          <p className="font-body text-base text-fg-muted">
            {loading ? "Loading your cart…" : "Your cart is empty."}
          </p>
          {loading ? null : (
            <Button asChild variant="cta">
              <a href={shopHref}>Shop DeluluMart</a>
            </Button>
          )}
        </div>
      ) : (
        <>
          <ul aria-label="Items in your cart" className="divide-y divide-border">
            {lines.map((line) => {
              const reduced =
                line.referencePricePaise !== undefined && line.referencePricePaise > line.pricePaise;
              return (
                <li key={line.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="w-14 shrink-0">
                    <ProductPicture
                      imageSrc={line.imageSrc}
                      hue={line.hue}
                      seed={line.name}
                      alt=""
                      className="rounded-md"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <a href={line.href} className="line-clamp-2 font-body text-sm text-fg hover:underline">
                      {line.name}
                    </a>
                    <p className="truncate text-xs text-fg-muted">
                      <span className="sr-only">Sold by </span>
                      {line.sellerName}
                    </p>
                    <p className="flex flex-wrap items-baseline gap-x-2">
                      <Price
                        amountPaise={line.pricePaise}
                        className={cn("text-base font-bold", reduced ? "text-accent" : "text-fg")}
                      />
                      {reduced && line.referencePricePaise !== undefined ? (
                        <span className="text-fg-muted">
                          <span className="sr-only">Was </span>
                          <Price
                            amountPaise={line.referencePricePaise}
                            className="text-xs font-normal text-fg-muted line-through"
                          />
                        </span>
                      ) : null}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${line.name}`}
                    onClick={() => onRemove(line.id)}
                    className="inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center rounded-pill text-fg-muted hover:bg-surface-raised hover:text-fg"
                  >
                    <Icon icon={X} size={18} />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-col gap-3 border-t border-border px-4 py-3">
            {totalPaise !== null ? (
              <p className="flex items-baseline justify-between font-body text-base font-bold">
                <span>Total:</span>
                <Price amountPaise={totalPaise} className="text-lg font-bold" />
              </p>
            ) : noTotalNote ? (
              <p className="text-sm text-fg-muted">{noTotalNote}</p>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <Button asChild variant="secondary">
                <a href={cartHref}>View cart</a>
              </Button>
              <Button asChild variant="cta">
                <a href={checkoutHref}>Checkout</a>
              </Button>
            </div>
          </div>
        </>
      )}
    </HeaderPopover>
  );
}

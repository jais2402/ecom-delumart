"use client";

import { formatInrExact } from "@delulu/core";
import { QuickCartBar, type QuickCartBarLine } from "@delulu/ui";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { onCartAdded, useCart } from "../_lib/cart-store";
import { parsePaise, parsePaiseOrNull } from "../_lib/money";
import { addedAnnouncement, quickCartHiddenOn, quickCartHiddenOnPhoneOn } from "../_lib/quick-cart";
import { useProducts } from "../_lib/use-products";

/**
 * The quick cart bar. Reads the cart store and the path; shows only when the cart has an item and
 * the page is not an operator or flow page. Every amount is what the server returned: line prices
 * from the account cart (or the public product route when signed out) and the total from the cart's
 * server preview. The button goes to /cart, not to checkout: checkout is started there, from the
 * delivery choices and the preview the page holds, so a link from here could not start it safely.
 * "Added to cart" is announced politely once per add, never when a page loads.
 */
export function QuickCart() {
  const pathname = usePathname();
  const cart = useCart();
  const { products } = useProducts(cart.serverMode ? [] : cart.ids);

  const lines: QuickCartBarLine[] = useMemo(() => {
    if (cart.serverMode) {
      return (cart.server?.groups ?? []).flatMap((group) =>
        group.lines.map((line) => ({
          id: line.productId,
          name: line.name,
          linePricePaise: parsePaise(line.pricePaise),
          href: `/p/${line.productId}`,
        })),
      );
    }
    return cart.ids.flatMap((id) => {
      const product = products.get(id);
      return product
        ? [{ id, name: product.name, linePricePaise: parsePaise(product.pricePaise), href: `/p/${id}` }]
        : [];
    });
  }, [cart.serverMode, cart.server, cart.ids, products]);

  // the cart's total as the server priced it; the signed-out cart has none
  const total = cart.serverMode ? parsePaiseOrNull(cart.server?.preview?.totalPaise) : null;

  const hidden = quickCartHiddenOn(pathname);
  const [added, setAdded] = useState(false);
  const [announcement, setAnnouncement] = useState({ n: 0, text: "" });
  useEffect(() => onCartAdded(() => setAdded(true)), []);
  useEffect(() => {
    if (!added || cart.count === 0) return;
    setAdded(false);
    if (hidden) return;
    setAnnouncement((a) => ({
      n: a.n + 1,
      text: addedAnnouncement(cart.count, total === null ? null : formatInrExact(total)),
    }));
  }, [added, cart.count, total, hidden]);

  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        <span key={announcement.n}>{announcement.text}</span>
      </p>
      {cart.count > 0 && !hidden ? (
        <QuickCartBar
          lines={lines}
          itemCount={cart.count}
          totalPaise={total}
          noTotalNote={cart.serverMode ? "See your total in the cart." : "Totals appear after you sign in."}
          cartHref="/cart"
          actionHref="/cart"
          actionLabel="View cart"
          hideOnPhone={quickCartHiddenOnPhoneOn(pathname)}
          onRemove={(id) => void cart.remove(id).catch(() => undefined)}
        />
      ) : null}
    </>
  );
}

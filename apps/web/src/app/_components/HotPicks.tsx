"use client";

import { ProductRail } from "@delulu/ui";
import { useMemo } from "react";
import type { ProductResponse } from "../_lib/api";
import { useBlockedSellerKeys, withoutBlocked } from "../_lib/blocks-store";
import type { RatingsById } from "../_lib/ratings";
import { toShopGridItem } from "./shop-items";

/**
 * "Today's hot picks": the products with a real reduced price, biggest saving first, in a rail with
 * previous and next buttons. The catalogue carries no sale end time, so no countdown is drawn; a
 * deal-countdown chip belongs here only once a real end time is returned. Nothing is drawn without
 * reduced products. Products of shops the viewer blocked are left out.
 */
export function HotPicks({
  products,
  ratings = {},
}: {
  products: readonly ProductResponse[];
  ratings?: RatingsById;
}) {
  const blocked = useBlockedSellerKeys();
  const items = useMemo(
    () => withoutBlocked(products, blocked).map((product) => toShopGridItem(product, ratings[product.id])),
    [products, blocked, ratings],
  );
  if (items.length === 0) return null;
  return (
    <ProductRail
      id="hot-picks"
      title="Today's hot picks"
      lead="Priced below the usual."
      items={items}
      seeAll={{ href: "/deals", label: "All deals" }}
    />
  );
}

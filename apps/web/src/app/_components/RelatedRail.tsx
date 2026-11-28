"use client";

import { ProductRail } from "@delulu/ui";
import { useMemo } from "react";
import type { ProductResponse } from "../_lib/api";
import { useBlockedSellerKeys, withoutBlocked } from "../_lib/blocks-store";
import type { RatingsById } from "../_lib/ratings";
import { toBrowseGridItem } from "./shop-items";

/**
 * "More you might like" under a product: other products of the same department, read by the page
 * on the server from the public catalogue. Products of shops the viewer blocked are left out. The
 * cards carry the save heart only, so the page keeps one "Add to cart" of its own.
 */
export function RelatedRail({
  products,
  ratings = {},
  seeAllHref,
  className,
}: {
  products: readonly ProductResponse[];
  /** Public review summaries by product id, read by the page in one batch. */
  ratings?: RatingsById;
  seeAllHref: string;
  className?: string;
}) {
  const blocked = useBlockedSellerKeys();
  const items = useMemo(
    () => withoutBlocked(products, blocked).map((product) => toBrowseGridItem(product, ratings[product.id])),
    [products, blocked, ratings],
  );
  if (items.length === 0) return null;
  return (
    <ProductRail
      title="More you might like"
      lead="From the same department."
      items={items}
      seeAll={{ href: seeAllHref, label: "View all" }}
      {...(className ? { className } : {})}
    />
  );
}

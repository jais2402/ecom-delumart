"use client";

import { ProductRail } from "@delulu/ui";
import { useMemo, useState } from "react";
import { useBlockedSellerKeys, withoutBlocked } from "../_lib/blocks-store";
import type { HandPickedTab } from "../_lib/home-rails";
import type { RatingsById } from "../_lib/ratings";
import { toShopGridItem } from "./shop-items";

/**
 * "Hand-picked for you": one rail whose tabs switch between sorts of the catalogue the page already
 * has (cheapest, dearest, reduced, Zap). Nothing is fetched and the address does not change.
 * Products of shops the viewer blocked are left out.
 */
export function HandPicked({
  tabs: initial,
  ratings = {},
}: {
  tabs: readonly HandPickedTab[];
  ratings?: RatingsById;
}) {
  const blocked = useBlockedSellerKeys();
  const [chosen, setChosen] = useState("");
  const tabs = useMemo(
    () =>
      initial
        .map((tab) => ({ ...tab, products: withoutBlocked(tab.products, blocked) }))
        .filter((tab) => tab.products.length > 0),
    [initial, blocked],
  );
  const tab = tabs.find((candidate) => candidate.key === chosen) ?? tabs[0];
  const items = useMemo(
    () => tab?.products.map((product) => toShopGridItem(product, ratings[product.id])) ?? [],
    [tab, ratings],
  );
  if (!tab) return null;
  return (
    <ProductRail
      id="hand-picked"
      title="Hand-picked for you"
      lead="Four ways through the whole range."
      items={items}
      filters={{
        label: "Choose how to sort hand-picked products",
        options: tabs.map(({ key, label }) => ({ key, label })),
        value: tab.key,
        onChange: setChosen,
      }}
    />
  );
}

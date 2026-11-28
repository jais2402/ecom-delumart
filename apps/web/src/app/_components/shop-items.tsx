import type { ProductGridItem } from "@delulu/ui";
import type { ProductResponse } from "../_lib/api";
import { toGridItem } from "../_lib/catalog";
import { AddToCartButton } from "./AddToCartButton";
import { SaveToggle } from "./SaveToggle";

/** A catalog card: the save heart on the picture and the "Add to cart" pill under the price. */
export function toShopGridItem(product: ProductResponse): ProductGridItem {
  return {
    ...toGridItem(product),
    save: <SaveToggle productId={product.id} name={product.name} round />,
    actions: (
      <AddToCartButton
        productId={product.id}
        name={product.name}
        available={product.available}
        appearance="filled"
        size="md"
        quietHint
      />
    ),
  };
}

/**
 * A card for a list that sits beside a page's own purchase buttons (the product page's "More you
 * might like"): the heart only, so the page keeps exactly one "Add to cart" for its own product.
 */
export function toBrowseGridItem(product: ProductResponse): ProductGridItem {
  return {
    ...toGridItem(product),
    save: <SaveToggle productId={product.id} name={product.name} round />,
  };
}

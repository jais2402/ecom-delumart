import type { ProductGridItem } from "@delulu/ui";
import type { ProductResponse } from "../_lib/api";
import { toGridItem } from "../_lib/catalog";
import { AddToCartButton } from "./AddToCartButton";
import { SaveToggle } from "./SaveToggle";

/** A catalog card with a square add-to-cart button and the plain save heart in one row under the price. */
export function toShopGridItem(product: ProductResponse): ProductGridItem {
  return {
    ...toGridItem(product),
    actions: (
      <>
        <AddToCartButton
          productId={product.id}
          name={product.name}
          available={product.available}
          appearance="filled"
          size="md"
          quietHint
          compact
        />
        <SaveToggle productId={product.id} name={product.name} plain />
      </>
    ),
  };
}

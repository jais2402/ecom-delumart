import { CardRating, type ProductGridItem } from "@delulu/ui";
import type { ProductResponse } from "../_lib/api";
import { toGridItem } from "../_lib/catalog";
import type { RatingFigures } from "../_lib/ratings";
import { AddToCartButton } from "./AddToCartButton";
import { SaveToggle } from "./SaveToggle";

/** The rating line of a card: stars and the count from the public summary; nothing when there are no reviews. */
function ratingOf(rating: RatingFigures | undefined): Pick<ProductGridItem, "rating"> {
  return rating && rating.count > 0
    ? { rating: <CardRating averageTenths={rating.averageTenths} count={rating.count} /> }
    : {};
}

/**
 * A catalog card: the save heart on the picture and the "Add to cart" pill under the price, and the
 * rating line when the product has public reviews. Call it as `(p) => toShopGridItem(p, ratings[p.id])`,
 * never as a bare `.map` callback (the second argument is the rating, not an index).
 */
export function toShopGridItem(product: ProductResponse, rating?: RatingFigures): ProductGridItem {
  return {
    ...toGridItem(product),
    ...ratingOf(rating),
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
export function toBrowseGridItem(product: ProductResponse, rating?: RatingFigures): ProductGridItem {
  return {
    ...toGridItem(product),
    ...ratingOf(rating),
    save: <SaveToggle productId={product.id} name={product.name} round />,
  };
}

/** A card with no purchase controls and no heart (a shop's own page lists them under its header): picture, price and rating. */
export function toPlainGridItem(product: ProductResponse, rating?: RatingFigures): ProductGridItem {
  return { ...toGridItem(product), ...ratingOf(rating) };
}

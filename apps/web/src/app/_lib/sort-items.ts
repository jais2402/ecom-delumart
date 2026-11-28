import type { ProductGridItem } from "@delulu/ui";
import { compareByFavourite, type RatingsById } from "./ratings";

/**
 * "Newest" is not offered: the public catalogue carries no publication date (only the owner's own
 * listing view does), so a "newest" order would be a guess. docs/decisions.md records why.
 */
export type SortKey = "match" | "price-asc" | "price-desc" | "name" | "favourites" | "sale-first";

export const SORT_OPTIONS: readonly { key: SortKey; label: string }[] = [
  { key: "match", label: "Best match" },
  { key: "price-asc", label: "Price low to high" },
  { key: "price-desc", label: "Price high to low" },
  { key: "name", label: "Name A to Z" },
  { key: "favourites", label: "Favourites" },
  { key: "sale-first", label: "On sale first" },
];

export function isSortKey(value: string): value is SortKey {
  return SORT_OPTIONS.some((option) => option.key === value);
}

const byPrice = (a: ProductGridItem, b: ProductGridItem): number =>
  a.pricePaise < b.pricePaise ? -1 : a.pricePaise > b.pricePaise ? 1 : 0;

/** The saving of a card with a real reference price above the price, else null. */
function savingOf(item: ProductGridItem): { saving: bigint; reference: bigint } | null {
  const reference = item.referencePricePaise;
  if (reference === undefined || reference <= item.pricePaise) return null;
  return { saving: reference - item.pricePaise, reference };
}

/** Bigger share off first, compared by cross-multiplying (exact, no division and no float); a card on sale before one not on sale. */
const bySaleFirst = (a: ProductGridItem, b: ProductGridItem): number => {
  const x = savingOf(a);
  const y = savingOf(b);
  if (x === null && y === null) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  const left = x.saving * y.reference;
  const right = y.saving * x.reference;
  return left > right ? -1 : left < right ? 1 : 0;
};

/**
 * Orders the products already on the page. "Best match" keeps the order given (the catalogue's own
 * for a category, the order of the matches for a search). Prices are compared as bigint paise, never
 * as numbers; ties keep their order because the sort is stable. "Favourites" is the public review
 * average (then the count), unreviewed last: no save counts are public, so reviews are the only
 * signal of what players like.
 */
export function sortItems(
  items: readonly ProductGridItem[],
  key: SortKey,
  ratings: RatingsById = {},
): ProductGridItem[] {
  const copy = [...items];
  if (key === "price-asc") return copy.sort(byPrice);
  if (key === "price-desc") return copy.sort((a, b) => byPrice(b, a));
  if (key === "name") return copy.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  if (key === "favourites") return copy.sort((a, b) => compareByFavourite(ratings[a.id], ratings[b.id]));
  if (key === "sale-first") return copy.sort(bySaleFirst);
  return copy;
}

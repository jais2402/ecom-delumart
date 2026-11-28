import type { ProductGridItem } from "@delulu/ui";
import { describe, expect, it } from "vitest";
import { SORT_OPTIONS, sortItems } from "./sort-items";

const item = (id: string, name: string, pricePaise: bigint) =>
  ({ id, name, pricePaise, href: "/", hue: 0, storeName: "S" }) as ProductGridItem;
// two prices that differ only beyond what a double can hold, to prove the comparison is exact
const items = [
  item("a", "Banana", 90_000_000_000_000_001n),
  item("b", "apple", 90_000_000_000_000_000n),
  item("c", "Cherry", 5n),
];

describe("sortItems", () => {
  it("keeps the given order for Best match, without changing the input", () => {
    expect(sortItems(items, "match").map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(items.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
  it("sorts by price as exact bigint paise, both ways", () => {
    expect(sortItems(items, "price-asc").map((i) => i.id)).toEqual(["c", "b", "a"]);
    expect(sortItems(items, "price-desc").map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
  it("sorts by name A to Z ignoring case", () => {
    expect(sortItems(items, "name").map((i) => i.name)).toEqual(["apple", "Banana", "Cherry"]);
  });
  it("Favourites puts the better average first, then the larger count, unreviewed last", () => {
    const ratings = { a: { count: 2, averageTenths: 40 }, b: { count: 9, averageTenths: 49 } };
    expect(sortItems(items, "favourites", ratings).map((i) => i.id)).toEqual(["b", "a", "c"]);
  });
  it("On sale first orders by the share off using exact integers, then keeps the given order", () => {
    const sale = (id: string, price: bigint, was: bigint) =>
      ({ ...item(id, id, price), referencePricePaise: was }) as ProductGridItem;
    const list = [
      item("plain", "Plain", 100n),
      sale("ten", 90n, 100n),
      sale("half", 50n, 100n),
      sale("same-as-ref", 100n, 100n),
      // 1 paise short of a third off at a size a double cannot tell apart from a third
      sale("big", 60_000_000_000_000_001n, 90_000_000_000_000_000n),
    ];
    expect(sortItems(list, "sale-first").map((i) => i.id)).toEqual([
      "half",
      "big",
      "ten",
      "plain",
      "same-as-ref",
    ]);
  });
  it("offers Favourites and On sale first, and no Newest (no public publication date)", () => {
    expect(SORT_OPTIONS.map((o) => o.label)).toEqual(expect.arrayContaining(["Favourites", "On sale first"]));
    expect(SORT_OPTIONS.map((o) => o.key)).not.toContain("newest");
  });
});

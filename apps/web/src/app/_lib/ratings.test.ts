import { describe, expect, it } from "vitest";
import { compareByFavourite } from "./ratings";

describe("compareByFavourite", () => {
  const order = (entries: Record<string, { count: number; averageTenths: number } | undefined>) =>
    Object.keys(entries).sort((a, b) => compareByFavourite(entries[a], entries[b]));

  it("puts the better average first, then the larger count, and unreviewed products last", () => {
    expect(
      order({
        none: undefined,
        zero: { count: 0, averageTenths: 0 },
        okay: { count: 50, averageTenths: 40 },
        best: { count: 2, averageTenths: 49 },
        bestMore: { count: 30, averageTenths: 49 },
      }),
    ).toEqual(["bestMore", "best", "okay", "none", "zero"]);
  });
  it("treats two unreviewed products as equal", () => {
    expect(compareByFavourite(undefined, { count: 0, averageTenths: 0 })).toBe(0);
  });
});

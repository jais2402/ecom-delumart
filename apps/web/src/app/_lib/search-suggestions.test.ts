import { describe, expect, it } from "vitest";
import type { ProductResponse } from "./api";
import {
  closestNames,
  editDistance,
  noProductsText,
  suggestionResult,
  suggestionsFor,
} from "./search-suggestions";

const product = (id: string, name: string, hook?: string) =>
  ({ id, name, hook }) as unknown as ProductResponse;
const products = [
  product("1", "Monsoon in a Jar", "Rain on demand"),
  product("2", "Moon Crater Snow Globe"),
  product("3", "Gold Chai Strainer"),
];
const categories = [{ slug: "cosmic-collectibles", name: "Cosmic Collectibles" }];

describe("suggestionsFor", () => {
  it("gives nothing below three characters", () => {
    expect(suggestionsFor("m", products, categories)).toEqual([]);
    expect(suggestionsFor("mo", products, categories)).toEqual([]);
  });
  it("matches names and hooks the way the search page does, ignoring case", () => {
    expect(suggestionsFor("MONS", products, categories).map((r) => r.label)).toEqual(["Monsoon in a Jar"]);
    expect(suggestionsFor("moon", products, categories).map((r) => r.label)).toEqual([
      "Moon Crater Snow Globe",
    ]);
    expect(suggestionsFor("demand", products, categories).map((r) => r.href)).toEqual(["/p/1"]);
  });
  it("lists matching departments first, linked to their pages", () => {
    const result = suggestionsFor("cosmic", products, categories);
    expect(result[0]).toMatchObject({ kind: "Department", href: "/c/cosmic-collectibles" });
  });
});

describe("closest names and the no-match result", () => {
  it("measures edit distance", () => {
    expect(editDistance("monsoon", "monsoom")).toBe(1);
    expect(editDistance("", "abc")).toBe(3);
  });
  it("finds up to three close names for a typo, best first, and none for nonsense", () => {
    expect(closestNames("monsoom", products).map((p) => p.name)[0]).toBe("Monsoon in a Jar");
    expect(closestNames("zzzzqq", products)).toEqual([]);
    expect(
      closestNames("moon", [
        ...products,
        product("4", "Moonlight"),
        product("5", "Moonwalk"),
        product("6", "Moonbeam"),
      ]).length,
    ).toBeLessThanOrEqual(3);
  });
  it("gives the plain rows while a product matches and no notice", () => {
    const result = suggestionResult("mons", products, categories);
    expect(result.notice).toBeNull();
    expect(result.rows.map((r) => r.label)).toEqual(["Monsoon in a Jar"]);
  });
  it("says no products were found, with alternatives and every department, when nothing matches", () => {
    const result = suggestionResult("monsoom", products, categories);
    expect(result.notice).toBe(noProductsText("monsoom"));
    expect(result.rows[0]).toMatchObject({ kind: "Did you mean", label: "Monsoon in a Jar" });
    expect(result.rows.at(-1)).toMatchObject({ kind: "Department", href: "/c/cosmic-collectibles" });
  });
  it("claims nothing while the catalogue has not loaded or below the minimum length", () => {
    expect(suggestionResult("monsoom", [], categories)).toEqual({ rows: [], notice: null });
    expect(suggestionResult("mo", products, categories)).toEqual({ rows: [], notice: null });
  });
});

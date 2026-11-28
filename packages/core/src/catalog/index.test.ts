import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEPARTMENT_SLUGS,
  defaultSubCategory,
  isSubCategoryOf,
  nameTokens,
  SUB_CATEGORIES,
  SUB_CATEGORY_RULES,
  seedSubCategory,
  subCategoriesOf,
} from "./index";

describe("sub-categories (decision 27)", () => {
  it("wave 2: every department has 3 to 5 sub-categories, exactly one of them the 'More <department>' default, listed last", () => {
    for (const dept of DEPARTMENT_SLUGS) {
      const subs = subCategoriesOf(dept);
      expect(subs.length).toBeGreaterThanOrEqual(SUB_CATEGORY_RULES.minPerDepartment);
      expect(subs.length).toBeLessThanOrEqual(SUB_CATEGORY_RULES.maxPerDepartment);
      const defaults = subs.filter((s) => s.isDefault);
      expect(defaults).toHaveLength(1);
      expect(subs.at(-1)?.isDefault).toBe(true);
      expect(defaults[0]?.slug).toBe(`more-${dept}`);
      expect(defaults[0]?.name.startsWith("More ")).toBe(true);
      expect(defaults[0]?.keywords).toEqual([]);
    }
  });

  it("wave 2: slugs are unique within a department, kebab-case and at most 40 characters; names at most 60", () => {
    const seen = new Set<string>();
    for (const s of SUB_CATEGORIES) {
      expect(s.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(s.slug.length).toBeLessThanOrEqual(40);
      expect(s.name.length).toBeGreaterThan(0);
      expect(s.name.length).toBeLessThanOrEqual(60);
      const k = `${s.category}/${s.slug}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
      for (const kw of s.keywords) expect(kw).toMatch(/^[a-z0-9]{2,20}$/);
    }
  });

  it("wave 2: a sub-category belongs to its own department only", () => {
    expect(isSubCategoryOf("food-fantasies", "street-food")).toBe(true);
    expect(isSubCategoryOf("cosmic-collectibles", "street-food")).toBe(false);
    expect(isSubCategoryOf("food-fantasies", "nope")).toBe(false);
    expect(defaultSubCategory("food-fantasies")).toBe("more-food-fantasies");
    expect(defaultSubCategory("no-such-department")).toBeNull();
  });

  it("wave 2: seed products are placed by name keywords, else in the department's default", () => {
    expect(seedSubCategory("food-fantasies", "Samosa That Has Never Been Cold")).toBe("street-food");
    expect(seedSubCategory("food-fantasies", "Restaurant Where Only the Dessert Is Real")).toBe(
      "sweets-and-desserts",
    );
    expect(seedSubCategory("absurd-luxury", "Heated Marble Throne for Cats")).toBe("pampered-pets");
    expect(seedSubCategory("absurd-luxury", "Diamond Kite That Lifts a Small Bungalow")).toBe("grand-rides");
    expect(seedSubCategory("cosmic-collectibles", "Moon Crater Snow Globe")).toBe("planets-and-moons");
    expect(seedSubCategory("everyday-magic", "Lamp That Glows Only When Nobody's Looking")).toBe(
      "more-everyday-magic",
    );
    expect(seedSubCategory("no-such-department", "Anything")).toBeNull();
  });

  it("wave 2: name tokens are ASCII-lowercased runs of a-z and 0-9 (other characters separate)", () => {
    expect(nameTokens("Second-hand Déjà Vu")).toEqual(["second", "hand", "d", "j", "vu"]);
    expect(nameTokens("  ")).toEqual([]);
  });

  it("property: the seed placement is always a sub-category of the same department, and deterministic", () => {
    fc.assert(
      fc.property(fc.constantFrom(...DEPARTMENT_SLUGS), fc.string({ maxLength: 80 }), (dept, name) => {
        const a = seedSubCategory(dept, name);
        expect(a).not.toBeNull();
        expect(isSubCategoryOf(dept, a ?? "")).toBe(true);
        expect(seedSubCategory(dept, name)).toBe(a);
      }),
    );
  });
});

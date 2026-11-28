/**
 * Sub-categories of the six departments (wave 2; docs/decisions.md #27). Pure: the list, which one
 * is a department's "More <department>" default, and the deterministic keyword rule that places a
 * platform seed product. The database holds the same rows in core.sub_category (migration 0150) and
 * the same rule in core.seed_sub_category; database tests check that the two agree, for every seed
 * name and for random names.
 *
 * A product belongs to exactly one sub-category of its department: the seller picks it in the
 * studio; a product without a pick is in the department's default.
 */

export const DEPARTMENT_SLUGS = [
  "impossible-tech",
  "absurd-luxury",
  "everyday-magic",
  "imaginary-experiences",
  "food-fantasies",
  "cosmic-collectibles",
] as const;
export type DepartmentSlug = (typeof DEPARTMENT_SLUGS)[number];

export const SUB_CATEGORY_RULES = {
  minPerDepartment: 3,
  maxPerDepartment: 5,
  slugMaxChars: 40,
  nameMaxChars: 60,
} as const;

export interface SubCategoryDef {
  category: DepartmentSlug;
  slug: string;
  name: string;
  /**
   * Seed placement: a seed product goes to the first sub-category (in list order) with a keyword
   * that begins one of the words of its name. The default has none.
   */
  keywords: readonly string[];
  isDefault: boolean;
}

const sub = (
  category: DepartmentSlug,
  slug: string,
  name: string,
  keywords: readonly string[] = [],
): SubCategoryDef => ({ category, slug, name, keywords, isDefault: keywords.length === 0 });

/** In display order per department; the default is last. */
export const SUB_CATEGORIES: readonly SubCategoryDef[] = [
  sub("impossible-tech", "smart-home", "Smart Home", [
    "fan",
    "clock",
    "butler",
    "cactus",
    "tiffin",
    "lamp",
    "home",
  ]),
  sub("impossible-tech", "weather-machines", "Weather Machines", ["weather", "forecast", "rain", "cloud"]),
  sub("impossible-tech", "getting-around", "Getting Around", ["rickshaw", "teleport", "hover", "scooter"]),
  sub("impossible-tech", "signals-and-networks", "Signals and Networks", [
    "internet",
    "wifi",
    "signal",
    "router",
    "network",
  ]),
  sub("impossible-tech", "more-impossible-tech", "More Impossible Tech"),

  sub("absurd-luxury", "grand-rides", "Grand Rides", ["kite", "limousine", "yacht", "carriage", "jet"]),
  sub("absurd-luxury", "dream-homes", "Dream Homes", [
    "palace",
    "penthouse",
    "island",
    "bungalow",
    "mansion",
    "castle",
    "villa",
  ]),
  sub("absurd-luxury", "pampered-pets", "Pampered Pets", ["cat", "pigeon", "dog", "pet", "parrot"]),
  sub("absurd-luxury", "finery", "Finery", [
    "gold",
    "silk",
    "velvet",
    "diamond",
    "bathrobe",
    "robe",
    "strainer",
  ]),
  sub("absurd-luxury", "more-absurd-luxury", "More Absurd Luxury"),

  sub("everyday-magic", "household-helpers", "Household Helpers", [
    "laundry",
    "wardrobe",
    "sock",
    "key",
    "basket",
    "door",
    "broom",
  ]),
  sub("everyday-magic", "kitchen-charms", "Kitchen Charms", ["kitchen", "chai", "spoon", "kettle"]),
  sub("everyday-magic", "weather-at-home", "Weather at Home", ["monsoon", "umbrella", "rain", "breeze"]),
  sub("everyday-magic", "time-and-moments", "Time and Moments", ["weekend", "moment", "time", "second"]),
  sub("everyday-magic", "more-everyday-magic", "More Everyday Magic"),

  sub("imaginary-experiences", "journeys", "Journeys", [
    "train",
    "holiday",
    "hill",
    "carpet",
    "ride",
    "trip",
    "cloud",
    "sunrise",
  ]),
  sub("imaginary-experiences", "shows-and-events", "Shows and Events", [
    "concert",
    "cricket",
    "festival",
    "match",
    "show",
    "seat",
  ]),
  sub("imaginary-experiences", "more-imaginary-experiences", "More Imaginary Experiences"),

  sub("food-fantasies", "street-food", "Street Food", ["samosa", "pani", "puri", "dosa", "chaat", "vada"]),
  sub("food-fantasies", "sweets-and-desserts", "Sweets and Desserts", [
    "laddoo",
    "ice",
    "dessert",
    "mango",
    "sweet",
    "cake",
  ]),
  sub("food-fantasies", "chai-and-drinks", "Chai and Drinks", ["chai", "lassi", "coffee", "juice", "drink"]),
  sub("food-fantasies", "feasts-and-meals", "Feasts and Meals", [
    "breakfast",
    "biryani",
    "restaurant",
    "lunch",
    "dinner",
    "feast",
    "thali",
  ]),
  sub("food-fantasies", "more-food-fantasies", "More Food Fantasies"),

  sub("cosmic-collectibles", "stars-and-comets", "Stars and Comets", ["star", "comet", "constellation"]),
  sub("cosmic-collectibles", "planets-and-moons", "Planets and Moons", [
    "planet",
    "moon",
    "asteroid",
    "crater",
  ]),
  sub("cosmic-collectibles", "galaxies-and-nebulae", "Galaxies and Nebulae", ["galax", "nebula"]),
  sub("cosmic-collectibles", "cosmic-home", "Cosmic Home", ["lamp", "scarf", "globe", "solar", "flare"]),
  sub("cosmic-collectibles", "more-cosmic-collectibles", "More Cosmic Collectibles"),
];

export function subCategoriesOf(category: string): SubCategoryDef[] {
  return SUB_CATEGORIES.filter((s) => s.category === category);
}

export function isSubCategoryOf(category: string, slug: string): boolean {
  return SUB_CATEGORIES.some((s) => s.category === category && s.slug === slug);
}

/** The department's "More <department>" sub-category, or null for an unknown department. */
export function defaultSubCategory(category: string): string | null {
  return SUB_CATEGORIES.find((s) => s.category === category && s.isDefault)?.slug ?? null;
}

/**
 * The words of a name for keyword matching: ASCII letters lowered (only A-Z, so the answer never
 * depends on a locale), then split on every character that is not a-z or 0-9.
 */
export function nameTokens(name: string): string[] {
  return name
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .split(/[^a-z0-9]+/)
    .filter((t) => t !== "");
}

/**
 * Where a seed product goes: the first sub-category of its department (in list order) with a
 * keyword that begins one of the name's words, else the default; null for an unknown department.
 */
export function seedSubCategory(category: string, name: string): string | null {
  const words = nameTokens(name);
  for (const s of subCategoriesOf(category)) {
    if (s.keywords.some((kw) => words.some((w) => w.startsWith(kw)))) return s.slug;
  }
  return defaultSubCategory(category);
}

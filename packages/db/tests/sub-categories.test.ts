import { DomainError, nameTokens, SUB_CATEGORIES, seedSubCategory } from "@delulu/core";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalogDepartments, catalogProduct, catalogProducts, storeProducts } from "../src/catalog";
import {
  archiveProduct,
  createDraft,
  myProduct,
  setSubCategory,
  submitProduct,
  updateDraft,
} from "../src/listing";
import { updateProfile } from "../src/profile";
import { seedCatalog, seedProductId } from "../src/seed";
import { inviteWorker, respondToInvitation } from "../src/team";
import { CLEAN, reconcile, user } from "./checkout-fixtures";
import {
  commitError,
  createTestDatabase,
  inRolledBackTx,
  RAW_WRITER,
  stateOf,
  type TestDatabase,
} from "./helpers";
import {
  type Creator,
  creator,
  draftInput,
  ensureCategories,
  publishListing,
  screen,
} from "./listing-fixtures";
import { published } from "./selling-fixtures";

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? "unexpected"}`;
  }
  return "ok";
}

/** Every seed product name of apps/web/src/data/seed-catalog.ts that a keyword places (and two that fall to the default). */
const SEED_NAMES: readonly [string, string, string][] = [
  ["food-fantasies", "Samosa That Has Never Been Cold", "street-food"],
  ["food-fantasies", "Golden Laddoo Mountain", "sweets-and-desserts"],
  ["food-fantasies", "Chai That Tastes Like Your Childhood Monsoon", "chai-and-drinks"],
  ["food-fantasies", "Biryani-Scented Hot Air Balloon", "feasts-and-meals"],
  ["impossible-tech", "Teleporting Tiffin Box", "smart-home"],
  ["impossible-tech", "Hover Rickshaw Season Pass", "getting-around"],
  ["impossible-tech", "Pocket Solar System Starter Kit", "more-impossible-tech"],
  ["absurd-luxury", "Royal Elephant-Shaped Yacht", "grand-rides"],
  ["absurd-luxury", "Private Island Shaped Like a Samosa", "dream-homes"],
  ["cosmic-collectibles", "Nebula Scarf for Chilly Evenings", "galaxies-and-nebulae"],
  ["imaginary-experiences", "Front-Row Seat at a Concert Played by Ceiling Fans", "shows-and-events"],
  ["everyday-magic", "Second-hand Déjà Vu", "time-and-moments"],
  ["everyday-magic", "Lamp That Glows Only When Nobody's Looking", "more-everyday-magic"],
];

describe("sub-categories (migration 0150; decision 27)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let a: Creator;
  let b: Creator;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 20 });
    pool = db.pool;
    await ensureCategories(pool);
    const seeds = await published(pool, 3);
    a = await creator(pool, seeds);
    b = await creator(pool, seeds);
  }, 240_000);
  afterAll(async () => {
    expect(await reconcile(pool)).toEqual(CLEAN);
    await db.drop();
  });

  describe("reference data", () => {
    it("wave 2: the database rows equal SUB_CATEGORIES in core, in display order, one default per department", async () => {
      const { rows } = await pool.query<{
        category: string;
        slug: string;
        name: string;
        keywords: string[];
        isDefault: boolean;
      }>(
        `SELECT category_slug AS category, slug, name, keywords, is_default AS "isDefault"
           FROM core.sub_category ORDER BY category_slug, position`,
      );
      const expected = [...SUB_CATEGORIES]
        .sort((x, y) => (x.category < y.category ? -1 : x.category > y.category ? 1 : 0))
        .map((s) => ({ ...s, keywords: [...s.keywords] }));
      expect(rows).toEqual(expected);
    });

    it("wave 2: the seed rule agrees with core on every seed name it places", async () => {
      for (const [category, name, expected] of SEED_NAMES) {
        expect(seedSubCategory(category, name)).toBe(expected);
        const { rows } = await pool.query<{ s: string }>("SELECT core.seed_sub_category($1, $2) AS s", [
          category,
          name,
        ]);
        expect(rows[0]?.s).toBe(expected);
      }
    });

    it("property: core.seed_sub_category equals seedSubCategory for random names built from keywords and noise", async () => {
      const words = [...new Set(SUB_CATEGORIES.flatMap((s) => s.keywords))];
      const word = fc.oneof(
        fc.constantFrom(...words),
        fc.constantFrom(...words).map((w) => w.toUpperCase()),
        fc.string({ maxLength: 8 }),
      );
      const departments = [...new Set(SUB_CATEGORIES.map((s) => s.category))];
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...departments),
          fc.array(word, { maxLength: 6 }),
          fc.constantFrom(" ", "-", "'", "é", "  "),
          async (category, parts, sep) => {
            const name = parts.join(sep).replaceAll("\u0000", "");
            const { rows } = await pool.query<{ s: string }>("SELECT core.seed_sub_category($1, $2) AS s", [
              category,
              name,
            ]);
            expect(rows[0]?.s, `${category} / ${JSON.stringify(name)} / ${nameTokens(name).join(",")}`).toBe(
              seedSubCategory(category, name),
            );
          },
        ),
        { numRuns: 300 },
      );
    });

    it("wave 2: application roles cannot read or write core.sub_category directly", async () => {
      for (const role of ["app_web", "app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        expect(await stateOf(pool, "SELECT * FROM core.sub_category", [], { role })).toBe("42501");
      }
    });
  });

  describe("seed products and backfill", () => {
    it("wave 2: the seed loader places seed products by name keyword, else in the department's default", async () => {
      await seedCatalog(pool, [
        {
          id: "wave2-samosa",
          name: "Samosa That Has Never Been Cold",
          hook: "Hot, always.",
          description: "A samosa that stays hot from the first bite to the last, forever and ever.",
          altText: "A golden samosa steaming on a plate.",
          category: "food-fantasies",
          priceRupees: 199,
          templateHue: 30,
          zapEligible: false,
        },
        {
          id: "wave2-mystery",
          name: "Unlabelled Mystery Parcel",
          hook: "Nobody knows.",
          description: "A parcel whose contents are a mystery even to the shop that sells it, honestly.",
          altText: "A brown parcel tied with string.",
          category: "food-fantasies",
          priceRupees: 299,
          templateHue: 40,
          zapEligible: false,
        },
      ]);
      const samosa = await catalogProduct(pool, seedProductId("wave2-samosa"));
      const mystery = await catalogProduct(pool, seedProductId("wave2-mystery"));
      expect(samosa?.subCategory).toEqual({ slug: "street-food", name: "Street Food" });
      expect(mystery?.subCategory).toEqual({ slug: "more-food-fantasies", name: "More Food Fantasies" });
    });

    it("wave 2: a product written without a pick lands in its department's default; an unknown department has none", async () => {
      const { rows } = await pool.query<{ category: string; sub_category: string | null }>(
        "SELECT category, sub_category FROM core.product WHERE category IN ('impossible-tech', 'zz-unknown') LIMIT 5",
      );
      for (const r of rows) expect(r.sub_category).not.toBeNull();
      const none = await pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM core.product p
          WHERE p.sub_category IS NULL AND EXISTS (SELECT 1 FROM core.sub_category s WHERE s.category_slug = p.category)`,
      );
      expect(none.rows[0]?.n).toBe("0");
    });

    it("wave 2: no writer can store a sub-category of another department (composite foreign key)", async () => {
      const d = await createDraft(pool, { authSessionId: a.u.authSessionId, draft: draftInput() });
      const err = await commitError(pool, { role: RAW_WRITER }, (c) =>
        c.query("UPDATE core.product SET sub_category = 'street-food' WHERE id = $1", [d.productId]),
      );
      expect(err).toMatch(/product_sub_category_fk|foreign key/);
    });
  });

  describe("the owner's studio command", () => {
    it("wave 2: a draft is created with the seller's sub-category; without one it is in the 'More' default", async () => {
      const chosen = await createDraft(pool, {
        authSessionId: a.u.authSessionId,
        draft: draftInput({ subCategory: "weather-machines" }),
      });
      expect(chosen.subCategory).toBe("weather-machines");
      const plain = await createDraft(pool, { authSessionId: a.u.authSessionId, draft: draftInput() });
      expect(plain.subCategory).toBe("more-impossible-tech");
    });

    it("wave 2: a sub-category of another category is refused and nothing is written (draft and pick are one transaction)", async () => {
      const before = await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM core.product WHERE company_id = $1",
        [a.companyId],
      );
      expect(
        await codeOf(
          createDraft(pool, {
            authSessionId: a.u.authSessionId,
            draft: draftInput({ subCategory: "street-food" }),
          }),
        ),
      ).toBe("VALIDATION_FAILED");
      const after = await pool.query<{ n: string }>(
        "SELECT count(*) AS n FROM core.product WHERE company_id = $1",
        [a.companyId],
      );
      expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    });

    it("wave 2: changing a draft's category moves it to the new category's default, or to the sub-category given with it", async () => {
      const d = await createDraft(pool, {
        authSessionId: a.u.authSessionId,
        draft: draftInput({ subCategory: "smart-home" }),
      });
      const moved = await updateDraft(pool, {
        authSessionId: a.u.authSessionId,
        productId: d.productId,
        changes: { category: "everyday-magic" },
      });
      expect(moved).toMatchObject({ category: "everyday-magic", subCategory: "more-everyday-magic" });
      const picked = await updateDraft(pool, {
        authSessionId: a.u.authSessionId,
        productId: d.productId,
        changes: { category: "impossible-tech", subCategory: "getting-around" },
      });
      expect(picked).toMatchObject({ category: "impossible-tech", subCategory: "getting-around" });
      const kept = await updateDraft(pool, {
        authSessionId: a.u.authSessionId,
        productId: d.productId,
        changes: { name: "Moon Lamp renamed" },
      });
      expect(kept.subCategory).toBe("getting-around");
    });

    it("wave 2: the owner can move a live listing between sub-categories; another company's listing is NOT_FOUND; an archived one is NOT_EDITABLE", async () => {
      const live = await publishListing(pool, a, { subCategory: "smart-home" });
      const moved = await setSubCategory(pool, {
        authSessionId: a.u.authSessionId,
        productId: live.productId,
        subCategory: "signals-and-networks",
      });
      expect(moved.subCategory).toBe("signals-and-networks");
      expect((await catalogProduct(pool, live.productId))?.subCategory?.slug).toBe("signals-and-networks");
      expect(
        await codeOf(
          setSubCategory(pool, {
            authSessionId: b.u.authSessionId,
            productId: live.productId,
            subCategory: "smart-home",
          }),
        ),
      ).toBe("NOT_FOUND");
      await archiveProduct(pool, { authSessionId: a.u.authSessionId, productId: live.productId });
      expect(
        await codeOf(
          setSubCategory(pool, {
            authSessionId: a.u.authSessionId,
            productId: live.productId,
            subCategory: "smart-home",
          }),
        ),
      ).toBe("NOT_EDITABLE");
    });

    it("wave 2: a player without a shop, and a worker of the shop, are refused like every owner command", async () => {
      const d = await createDraft(pool, { authSessionId: a.u.authSessionId, draft: draftInput() });
      const stranger = await user(pool);
      expect(
        await codeOf(
          setSubCategory(pool, {
            authSessionId: stranger.authSessionId,
            productId: d.productId,
            subCategory: "smart-home",
          }),
        ),
      ).toBe("CREATOR_LOCKED");
      const w = await user(pool);
      const handle = (await updateProfile(pool, { authSessionId: w.authSessionId })).handle ?? "";
      const inv = await inviteWorker(pool, { authSessionId: a.u.authSessionId, handle });
      await respondToInvitation(pool, {
        authSessionId: w.authSessionId,
        inviteId: inv.memberId,
        accept: true,
      });
      expect(
        await codeOf(
          setSubCategory(pool, {
            authSessionId: w.authSessionId,
            productId: d.productId,
            subCategory: "smart-home",
          }),
        ),
      ).toMatch(/CREATOR_LOCKED|COMPANY_FEE_REQUIRED/);
      expect(
        (await myProduct(pool, { authSessionId: a.u.authSessionId, productId: d.productId })).subCategory,
      ).toBe("more-impossible-tech");
    });

    it("wave 2: only app_web may execute the command, and it needs a session", async () => {
      for (const role of ["app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        expect(
          await stateOf(pool, "SELECT core.product_set_sub_category(gen_random_uuid(), 'smart-home')", [], {
            role,
          }),
        ).toBe("42501");
      }
      expect(
        await stateOf(pool, "SELECT core.product_set_sub_category(gen_random_uuid(), 'smart-home')", [], {
          role: "app_web",
        }),
      ).toMatch(/DM001|28000|42501/);
    });
  });

  describe("public reads", () => {
    let filtered: string;

    beforeAll(async () => {
      const l = await publishListing(pool, b, { subCategory: "getting-around", name: "Hover Moon Lamp" });
      filtered = l.productId;
    });

    it("wave 2: catalogue reads carry the sub-category's slug and name; store reads too", async () => {
      const page = await catalogProducts(pool, { category: "impossible-tech", pageSize: 100 });
      const found = page.items.find((p) => p.productId === filtered);
      expect(found?.subCategory).toEqual({ slug: "getting-around", name: "Getting Around" });
      const store = await storeProducts(pool, { handle: b.handle, pageSize: 100 });
      expect(store.items.find((p) => p.productId === filtered)?.subCategory?.slug).toBe("getting-around");
    });

    it("wave 2: ?sub filters on the server; a sub-category of another category, or a malformed one, finds nothing", async () => {
      const only = await catalogProducts(pool, {
        category: "impossible-tech",
        subCategory: "getting-around",
        pageSize: 100,
      });
      expect(only.items.length).toBeGreaterThan(0);
      expect(only.items.every((p) => p.subCategory?.slug === "getting-around")).toBe(true);
      expect(only.items.map((p) => p.productId)).toContain(filtered);
      const other = await catalogProducts(pool, { category: "impossible-tech", subCategory: "street-food" });
      expect(other.items).toEqual([]);
      expect(
        await codeOf(catalogProducts(pool, { category: "impossible-tech", subCategory: "Not A Slug" })),
      ).toBe("VALIDATION_FAILED");
    });

    it("wave 2: departments list their sub-categories with counts of published products only (drafts and screening never count), and no time", async () => {
      const before = await catalogDepartments(pool);
      const tech = before.find((d) => d.slug === "impossible-tech");
      expect(tech?.subCategories.map((s) => s.slug)).toEqual(
        SUB_CATEGORIES.filter((s) => s.category === "impossible-tech").map((s) => s.slug),
      );
      const published = await catalogProducts(pool, { category: "impossible-tech", pageSize: 1000 });
      expect(tech?.count).toBe(published.items.length);
      expect(tech?.subCategories.reduce((n, s) => n + s.count, 0)).toBe(tech?.count);
      // a new draft and a submission in screening change nothing
      const d = await createDraft(pool, {
        authSessionId: b.u.authSessionId,
        draft: draftInput({ subCategory: "getting-around" }),
      });
      await submitProduct(pool, { authSessionId: b.u.authSessionId, productId: d.productId });
      expect(await catalogDepartments(pool)).toEqual(before);
      await screen(pool, d.productId, "OK");
      const after = await catalogDepartments(pool);
      const around = (x: typeof after) =>
        x
          .find((dep) => dep.slug === "impossible-tech")
          ?.subCategories.find((s) => s.slug === "getting-around")?.count;
      expect(around(after)).toBe((around(before) ?? 0) + 1);
      expect(JSON.stringify(after)).not.toMatch(/\d{4}-\d{2}-\d{2}T|At"/);
    });

    it("wave 2: the departments read runs with no session and no other role may run it", async () => {
      const r = await inRolledBackTx(pool, async (c) => {
        await c.query("SET LOCAL ROLE app_web");
        return (await c.query<{ r: unknown[] }>("SELECT core.catalog_departments() AS r")).rows[0]?.r;
      });
      expect(Array.isArray(r)).toBe(true);
      for (const role of ["app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        expect(await stateOf(pool, "SELECT core.catalog_departments()", [], { role })).toBe("42501");
      }
    });
  });
});

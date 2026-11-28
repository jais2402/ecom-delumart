import { Breadcrumbs, CategoryBanner } from "@delulu/ui";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { siteOrigin } from "@/server/site-origin";
import { CATEGORIES } from "../../../data/seed-catalog";
import { JsonLd } from "../../_components/JsonLd";
import { ShopShell } from "../../_components/ShopShell";
import { toShopGridItem } from "../../_components/shop-items";
import { loadCatalog, loadDepartments, loadRatings } from "../../_lib/catalog-server";
import { motifOfCategory } from "../../_lib/category-style";
import { representativeOf } from "../../_lib/home-rails";
import { photoSrcOf } from "../../_lib/product-photos";
import { breadcrumbJsonLd, socialTags } from "../../_lib/seo";
import { CategoryBrowser } from "./CategoryBrowser";
import { SubCategoryNav } from "./SubCategoryNav";

/** Hue of the generated art when a category has no product to stand for it. */
const FALLBACK_HUE = 265;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ category: string }>;
}): Promise<Metadata> {
  const { category } = await params;
  const found = CATEGORIES.find((entry) => entry.slug === category);
  if (!found) return { title: "Category" };
  const path = `/c/${found.slug}`;
  return {
    title: found.name,
    description: found.blurb,
    // filters, sort and the sub-category live in the query; every variant names the plain category page as canonical
    alternates: { canonical: path },
    ...socialTags({ title: found.name, description: found.blurb, path }),
  };
}

export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ category: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { category } = await params;
  const found = CATEGORIES.find((entry) => entry.slug === category);
  if (!found) notFound();
  const department = (await loadDepartments()).find((d) => d.slug === found.slug);
  const subCategories = department?.subCategories ?? [];
  // ?sub= is honoured only when it names a sub-category of this department; anything else shows all
  const asked = (await searchParams).sub;
  const sub = typeof asked === "string" ? (subCategories.find((s) => s.slug === asked) ?? null) : null;
  const products = await loadCatalog(found.slug, sub?.slug ?? null);
  // one batched read of the public review summaries for the whole category
  const ratings = await loadRatings(products.map((product) => product.id));
  const items = products.map((product) => toShopGridItem(product, ratings[product.id]));
  // the category is pictured by a product with a photo when it has one, else by its first product
  const stand =
    representativeOf(
      products.filter((product) => photoSrcOf(product) !== undefined),
      found.slug,
    ) ?? representativeOf(products, found.slug);
  const origin = siteOrigin();
  const sellers = Object.fromEntries(
    products.flatMap((p) => (p.sellerKey && p.sellerKey !== "SEED" ? [[p.id, p.sellerKey]] : [])),
  );

  return (
    <ShopShell>
      {origin ? (
        <JsonLd data={breadcrumbJsonLd(origin, [{ name: "Home", path: "/" }, { name: found.name }])} />
      ) : null}
      <Breadcrumbs
        items={
          sub === null
            ? [{ label: "Home", href: "/" }, { label: found.name }]
            : [
                { label: "Home", href: "/" },
                { label: found.name, href: `/c/${found.slug}` },
                { label: sub.name },
              ]
        }
      />
      <CategoryBanner
        className="mt-2 mb-6"
        name={sub === null ? found.name : `${found.name}: ${sub.name}`}
        blurb={found.blurb}
        count={items.length}
        hue={stand?.templateId ?? FALLBACK_HUE}
        seed={stand?.name ?? found.slug}
        motif={motifOfCategory(found.slug)}
        imageSrc={stand ? photoSrcOf(stand) : undefined}
      />
      {subCategories.length > 0 ? (
        <SubCategoryNav
          category={found.slug}
          current={sub?.slug ?? null}
          total={department?.count ?? 0}
          subCategories={subCategories}
        />
      ) : null}
      <CategoryBrowser items={items} sellers={sellers} ratings={ratings} />
    </ShopShell>
  );
}

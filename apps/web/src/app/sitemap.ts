import type { MetadataRoute } from "next";
import { siteOrigin } from "@/server/site-origin";
import { CATEGORIES } from "../data/seed-catalog";
import { loadCatalog } from "./_lib/catalog-server";
import { sitemapEntries } from "./_lib/seo";

/** Read per request: the catalogue changes, and the build has no database. */
export const dynamic = "force-dynamic";

/** /sitemap.xml: public pages only (see sitemapEntries); the origin is APP_ORIGIN. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = siteOrigin();
  if (origin === null) return [];
  const products = await loadCatalog();
  return sitemapEntries({ origin, categorySlugs: CATEGORIES.map((c) => c.slug), products });
}

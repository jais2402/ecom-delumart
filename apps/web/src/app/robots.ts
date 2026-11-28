import type { MetadataRoute } from "next";
import { siteOrigin } from "@/server/site-origin";
import { robotsRules } from "./_lib/seo";

export const dynamic = "force-dynamic";

/** /robots.txt: private areas closed, the sitemap named from APP_ORIGIN. */
export default function robots(): MetadataRoute.Robots {
  return robotsRules(siteOrigin() ?? undefined);
}

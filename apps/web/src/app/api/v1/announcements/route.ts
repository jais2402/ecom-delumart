import { publicAnnouncements, publicStoreNews } from "@delulu/db/runtime";
import { announcementView, storeNewsView } from "@/server/admin-actions";
import { webPool } from "@/server/db";
import { PUBLIC_SHORT_CACHE, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/announcements: the economy changes announced lately (a fee or delivery fee that
 * changed for new orders), newest first, and the Super Admin's live store announcement
 * (`news`: its text and link only, or null; decision #27), for the storefront banner. Public and
 * briefly cacheable (30 s); never reads the session; names no person, reason, old value or time of
 * the announcement. Limited per client address.
 */
export const GET = route(
  { auth: "public", publicCache: PUBLIC_SHORT_CACHE, rateLimits: [{ rule: RATE_RULES.announcementAddress }] },
  async () => {
    const [items, news] = await Promise.all([publicAnnouncements(webPool()), publicStoreNews(webPool())]);
    return { json: { items: items.map(announcementView), news: storeNewsView(news) } };
  },
);

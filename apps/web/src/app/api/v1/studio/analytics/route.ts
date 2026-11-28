import { EARNINGS_RULES } from "@delulu/core";
import { mySellerAnalytics } from "@delulu/db/runtime";
import { z } from "zod";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { sellerAnalyticsView } from "@/server/views";

const query = z.object({
  days: z
    .string()
    .regex(/^\d{1,4}$/)
    .transform(Number)
    .pipe(z.number().int().min(1))
    .optional(),
});

/**
 * GET /api/v1/studio/analytics?days=: coupon performance and the delivery-speed mix of the last
 * `days` COMPLETE days (default 7, capped at 90; today is never included), owner only. Cells with too
 * few orders carry no figures (`suppressed`); no buyer is named and no time finer than a day is given.
 */
export const GET = route(
  { auth: "session", query, rateLimits: [{ rule: RATE_RULES.studioReadActor }] },
  async ({ session, query: q }) => {
    const analytics = await mySellerAnalytics(webPool(), {
      authSessionId: session.id,
      days: Math.min(q.days ?? EARNINGS_RULES.defaultDays, EARNINGS_RULES.maxDays),
    });
    return { json: sellerAnalyticsView(analytics) };
  },
);

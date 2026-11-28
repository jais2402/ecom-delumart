import { requireStoreNews } from "@delulu/core";
import { adminStoreNews, proposeStoreNews } from "@delulu/db/runtime";
import { actionView, adminStoreNewsView, storeNewsBody } from "@/server/admin-actions";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/admin/store-news: the live store announcement, the waiting change and the rules (Super
 * Admin only; FORBIDDEN for anyone else). Private.
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.adminActor }] },
  async ({ session }) => ({
    json: adminStoreNewsView(await adminStoreNews(webPool(), { authSessionId: session.id })),
  }),
);

/**
 * POST /api/v1/admin/store-news {text, link?, endsAt?, reason}: proposes publishing a store
 * announcement (decision #27). The text is checked and screened here (anything not screened OK is
 * refused with [{field, code}], no text echoed), the link must be a path on this site, and the end date
 * must fall after the delay. It joins the 24-hour delayed, cancellable queue (decision #16) and needs a
 * recent sign-in; the database checks everything again.
 */
export const POST = route(
  {
    auth: "session",
    body: storeNewsBody,
    rateLimits: [{ rule: RATE_RULES.adminActor }, { rule: RATE_RULES.adminProposeActor }],
  },
  async ({ body, session }) => {
    const overview = await adminStoreNews(webPool(), { authSessionId: session.id });
    const nowMs = Date.now();
    const news = requireStoreNews(
      { text: body.text, link: body.link ?? null, endsAt: body.endsAt ?? null },
      { nowMs, earliestEndMs: nowMs + overview.delaySeconds * 1000 },
    );
    const action = await proposeStoreNews(webPool(), {
      authSessionId: session.id,
      text: news.text,
      link: news.link,
      endsAt: news.endsAt,
      reason: body.reason,
    });
    return { status: 201, json: { action: actionView(action) } };
  },
);

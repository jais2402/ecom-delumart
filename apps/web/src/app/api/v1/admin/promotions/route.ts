import { adminPromotions, campaignContextOf, proposeCampaign } from "@delulu/db/runtime";
import { actionView } from "@/server/admin-actions";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { campaignBody, promotionsView } from "@/server/membership";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/admin/promotions: the platform campaigns with their budget used and left, terms and code, and the
 * waiting campaign actions (Super Admin only; FORBIDDEN for anyone else). Names no user. Private.
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.adminActor }] },
  async ({ session }) => ({
    json: promotionsView(await adminPromotions(webPool(), { authSessionId: session.id }), (a) =>
      actionView(a as Parameters<typeof actionView>[0]),
    ),
  }),
);

/**
 * POST /api/v1/admin/promotions {name, kind, value, minSpendPaise?, budgetPaise, startsAt, endsAt, maxRedemptions?,
 * isPublic, code?, reason}: proposes a platform campaign and its one coupon. It joins the 24-hour delayed, cancellable
 * queue (decisions.md #16): nothing exists until it runs (R6.4). Needs a recent sign-in. There is no faster path.
 */
export const POST = route(
  {
    auth: "session",
    body: campaignBody,
    rateLimits: [{ rule: RATE_RULES.adminActor }, { rule: RATE_RULES.adminProposeActor }],
  },
  async ({ body, session }) => {
    const { reason, ...proposal } = body;
    const overview = await adminPromotions(webPool(), { authSessionId: session.id });
    const action = await proposeCampaign(webPool(), {
      authSessionId: session.id,
      proposal,
      reason,
      ctx: campaignContextOf(overview, new Date()),
    });
    return { status: 201, json: { action: actionView(action as Parameters<typeof actionView>[0]) } };
  },
);

import { proposeCampaignStatus } from "@delulu/db/runtime";
import { actionView } from "@/server/admin-actions";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { campaignChangeBody } from "@/server/membership";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/admin/promotions/{id}/change {kind: "pause" | "end", reason}: proposes pausing or ending a campaign. It
 * joins the 24-hour delayed, cancellable queue like every campaign change (Super Admin only). Needs a recent sign-in.
 */
export const POST = route(
  {
    auth: "session",
    body: campaignChangeBody,
    rateLimits: [{ rule: RATE_RULES.adminActor }, { rule: RATE_RULES.adminProposeActor }],
  },
  async ({ body, session, params }) => {
    const action = await proposeCampaignStatus(webPool(), {
      authSessionId: session.id,
      kind: body.kind,
      campaignId: pathId(params).toLowerCase(),
      reason: body.reason,
    });
    return { status: 201, json: { action: actionView(action as Parameters<typeof actionView>[0]) } };
  },
);

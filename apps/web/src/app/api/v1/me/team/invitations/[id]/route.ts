import { respondToInvitation } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { respondBody } from "@/server/team";

/**
 * POST /api/v1/me/team/invitations/{id} {accept}: the invitee accepts or declines, in their own account.
 * `state` is ACTIVE, DECLINED or EXPIRED. Anyone else's invitation is 404.
 */
export const POST = route(
  { auth: "session", body: respondBody, rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ body, params, session }) => {
    const state = await respondToInvitation(webPool(), {
      authSessionId: session.id,
      inviteId: pathId(params),
      accept: body.accept,
    });
    return { json: { state } };
  },
);

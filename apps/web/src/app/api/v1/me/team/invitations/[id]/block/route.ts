import { blockInviter } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/me/team/invitations/{id}/block: declines the invitation and blocks later invitations from
 * that company (they still look sent to the owner, and reach no one).
 */
export const POST = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ params, session }) => {
    await blockInviter(webPool(), { authSessionId: session.id, inviteId: pathId(params) });
    return { json: { blocked: true } };
  },
);

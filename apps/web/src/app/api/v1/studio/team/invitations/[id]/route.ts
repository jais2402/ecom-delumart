import { revokeInvitation } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/** DELETE /api/v1/studio/team/invitations/{id}: the owner withdraws a waiting invitation. */
export const DELETE = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ params, session }) => {
    await revokeInvitation(webPool(), { authSessionId: session.id, memberId: pathId(params) });
    return { json: { revoked: true } };
  },
);

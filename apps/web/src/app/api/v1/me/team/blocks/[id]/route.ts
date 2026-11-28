import { unblockInviter } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/** DELETE /api/v1/me/team/blocks/{companyId}: lets invitations from that company reach the person again. */
export const DELETE = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ params, session }) => {
    await unblockInviter(webPool(), { authSessionId: session.id, companyId: pathId(params) });
    return { json: { blocked: false } };
  },
);

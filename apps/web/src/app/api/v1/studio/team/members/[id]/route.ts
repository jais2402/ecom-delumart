import { removeWorker } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * DELETE /api/v1/studio/team/members/{id}: the owner removes a worker. They become an excluded former
 * worker (they still cannot buy from, or redeem the coupons of, this company); their assignments end.
 */
export const DELETE = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ params, session }) => {
    await removeWorker(webPool(), { authSessionId: session.id, memberId: pathId(params) });
    return { json: { removed: true } };
  },
);

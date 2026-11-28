import { withdrawProposal } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/** DELETE /api/v1/workspace/proposals/{id}: a worker withdraws their own pending proposal. */
export const DELETE = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ params, session }) => {
    await withdrawProposal(webPool(), { authSessionId: session.id, proposalId: pathId(params) });
    return { json: { withdrawn: true } };
  },
);

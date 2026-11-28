import { decideProposal } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { decisionBody } from "@/server/team";

/**
 * POST /api/v1/studio/team/proposals/{id} {approve}: the owner approves (the draft's price becomes the
 * proposed one) or rejects a worker's price proposal. `SUPERSEDED` when the draft is no longer a draft.
 */
export const POST = route(
  { auth: "session", body: decisionBody, rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ body, params, session }) => {
    const r = await decideProposal(webPool(), {
      authSessionId: session.id,
      proposalId: pathId(params),
      approve: body.approve,
    });
    return { json: { state: r.state, pricePaise: r.pricePaise === null ? null : r.pricePaise.toString() } };
  },
);

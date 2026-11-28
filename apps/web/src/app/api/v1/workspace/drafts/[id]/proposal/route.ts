import { proposePrice } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { proposalBody, proposedPrice } from "@/server/team";

/**
 * PUT /api/v1/workspace/drafts/{id}/proposal {priceRupees}: a worker proposes a price for a draft assigned to
 * them. It changes nothing until the owner approves. A draft that is not theirs, or not a draft, is 404/409.
 */
export const PUT = route(
  { auth: "session", body: proposalBody, rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ body, params, session }) => {
    const made = await proposePrice(webPool(), {
      authSessionId: session.id,
      productId: pathId(params),
      pricePaise: proposedPrice(body.priceRupees),
    });
    return { status: 201, json: { id: made.proposalId } };
  },
);

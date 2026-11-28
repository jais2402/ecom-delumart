import { assignDraft } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { assignBody } from "@/server/team";

/**
 * PUT /api/v1/studio/products/{id}/assignment {memberId}: the owner assigns an unpublished draft to a
 * worker, or (memberId null) takes it back. A live listing cannot be assigned.
 */
export const PUT = route(
  { auth: "session", body: assignBody, rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ body, params, session }) => {
    const productId = pathId(params);
    await assignDraft(webPool(), {
      authSessionId: session.id,
      productId,
      memberId: body.memberId === null ? null : body.memberId.toLowerCase(),
    });
    return { json: { productId, memberId: body.memberId === null ? null : body.memberId.toLowerCase() } };
  },
);

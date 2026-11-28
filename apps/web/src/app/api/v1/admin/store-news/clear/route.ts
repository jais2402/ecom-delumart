import { proposeStoreNewsClear } from "@delulu/db/runtime";
import { actionView, storeNewsClearBody } from "@/server/admin-actions";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/admin/store-news/clear {reason}: proposes clearing the live store announcement through
 * the same 24-hour delayed, cancellable queue (decision #16). CONFLICT when nothing is live or another
 * store news change is waiting. Needs a recent sign-in.
 */
export const POST = route(
  {
    auth: "session",
    body: storeNewsClearBody,
    rateLimits: [{ rule: RATE_RULES.adminActor }, { rule: RATE_RULES.adminProposeActor }],
  },
  async ({ body, session }) => {
    const action = await proposeStoreNewsClear(webPool(), { authSessionId: session.id, reason: body.reason });
    return { status: 201, json: { action: actionView(action) } };
  },
);

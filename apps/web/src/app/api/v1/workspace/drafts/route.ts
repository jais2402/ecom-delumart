import { workerDrafts } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { workerView } from "@/server/team";

/**
 * GET /api/v1/workspace/drafts: a worker's limited view: only the drafts assigned to them (price, stock
 * plan, whether it supports Zap, their own proposal). 404 for anyone who is not on a team. No orders,
 * finances, coupons, shipping settings, other drafts or other people.
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.studioReadActor }] },
  async ({ session }) => {
    return { json: workerView(await workerDrafts(webPool(), { authSessionId: session.id })) };
  },
);

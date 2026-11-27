import { membershipPlan } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { PUBLIC_SHORT_CACHE, route } from "@/server/http";
import { membershipPlanView } from "@/server/membership";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/membership-plan: what Delulu Plus costs and gives: the price, the period and the delivery fees it
 * changes. Public and briefly cacheable (30 s); never reads the session, so it carries no one's status (that is the
 * private GET /memberships). Limited per client address.
 */
export const GET = route(
  {
    auth: "public",
    publicCache: PUBLIC_SHORT_CACHE,
    rateLimits: [{ rule: RATE_RULES.membershipPlanAddress }],
  },
  async () => ({ json: membershipPlanView(await membershipPlan(webPool())) }),
);

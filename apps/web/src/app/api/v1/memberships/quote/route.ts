import { membershipQuote } from "@delulu/db/runtime";
import { payPool } from "@/server/db";
import { route } from "@/server/http";
import { membershipQuoteView } from "@/server/membership";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/memberships/quote: a MEMBERSHIP_PURCHASE checkout session at the configured price and period, valid for
 * a few minutes. Pay it with POST /checkout-sessions/{id}/attempts (and /attempts/{id}/pin for a card, or the bank
 * step), then POST /memberships. MEMBERSHIP_ACTIVE when a membership is running and its renewal is not open.
 */
export const POST = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.membershipActor }] },
  async ({ session }) => ({
    status: 201,
    json: membershipQuoteView(await membershipQuote(payPool(), { authSessionId: session.id })),
  }),
);

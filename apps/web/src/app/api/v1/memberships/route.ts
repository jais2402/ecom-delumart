import { buyMembership, myMembership } from "@delulu/db/runtime";
import { trackAfter } from "@/server/analytics";
import { payPool, webPool } from "@/server/db";
import { route } from "@/server/http";
import { buyBody, membershipReceiptView, membershipStatusView } from "@/server/membership";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/memberships: the signed-in player's own Delulu Plus status: running or not, when it ends, whether and
 * when a renewal can be bought, the price and period now, and the in-app notices. Judged by the database's clock at
 * the read. Private: a response behind a session is never shared or cached.
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.paymentReadActor }] },
  async ({ session }) => ({
    json: membershipStatusView(await myMembership(webPool(), { authSessionId: session.id })),
  }),
);

/**
 * POST /api/v1/memberships {sessionId, attemptId} (Idempotency-Key): the purchase's pay transaction, after
 * POST /memberships/quote, POST /checkout-sessions/{id}/attempts (and the PIN or bank step the method needs). One
 * membership at a time: a running one whose renewal is not open is MEMBERSHIP_ACTIVE. Repeating the request with the
 * same key returns the same membership. The price goes to SINK: it is no sale, no GMV and no creator-unlock route.
 * A new membership records a `membership_purchased` analytics event after the response (no props, no user id).
 */
export const POST = route(
  {
    auth: "session",
    body: buyBody,
    idempotencyKey: true,
    rateLimits: [{ rule: RATE_RULES.membershipActor }],
  },
  async ({ request, body, session, idempotencyKey }) => {
    const receipt = await buyMembership(payPool(), {
      authSessionId: session.id,
      sessionId: body.sessionId.toLowerCase(),
      attemptId: body.attemptId.toLowerCase(),
      idempotencyKey,
    });
    if (!receipt.replayed) {
      trackAfter(request, "membership_purchased", {}, { surface: "account", authSessionId: session.id });
    }
    return { status: receipt.replayed ? 200 : 201, json: membershipReceiptView(receipt) };
  },
);

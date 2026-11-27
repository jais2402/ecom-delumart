import type pg from "pg";
import { createPaymentAttempt } from "../src/checkout";
import { buyMembership, type MembershipReceipt, membershipQuote } from "../src/membership";
import { key } from "./checkout-fixtures";
import type { TestUser } from "./helpers";

/** Quote, BALANCE attempt and pay: the user holds Delulu Plus afterwards. */
export async function buyMembershipFor(pool: pg.Pool, u: TestUser): Promise<MembershipReceipt> {
  const q = await membershipQuote(pool, { authSessionId: u.authSessionId });
  const a = await createPaymentAttempt(pool, {
    authSessionId: u.authSessionId,
    sessionId: q.sessionId,
    method: "BALANCE",
  });
  return buyMembership(pool, {
    authSessionId: u.authSessionId,
    sessionId: q.sessionId,
    attemptId: a.attemptId,
    idempotencyKey: key(),
  });
}

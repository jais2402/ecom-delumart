/**
 * Delulu Plus membership (migration 0110, PRD R5.5, US-40). The quote and the purchase are money commands run as
 * app_pay (the purchase is paid through the normal payment attempt, `createPaymentAttempt`, and its PIN or challenge
 * step); the player's status and the public plan are reads run as app_web. The database derives the acting user from
 * the sign-in session and takes every amount from configuration.
 */
import { createHash } from "node:crypto";
import { DomainError } from "@delulu/core";
import type { Pool } from "pg";
import { PayFailure, type Refusal } from "./checkout";
import { asPay, asWeb, domainErrorOf, one, requireUuid } from "./command";

export interface MembershipQuote {
  sessionId: string;
  expiresAt: Date;
  pricePaise: bigint;
  periodDays: number;
  /** When the bought period would start (now, or when the running one ends for a renewal). */
  startsAt: Date;
  endsAt: Date;
  renewal: boolean;
  balancePaise: bigint;
  /** Null when the balance does not cover the price. */
  balanceAfterPaise: bigint | null;
  sufficient: boolean;
}

export interface MembershipReceipt {
  membershipId: string;
  startsAt: Date;
  endsAt: Date;
  pricePaise: bigint;
  periodDays: number;
  renewal: boolean;
  balanceAfterPaise: bigint;
  paymentReference: string;
  /** True when returned from the idempotency record. */
  replayed: boolean;
}

export type MembershipState = "NONE" | "ACTIVE" | "EXPIRING_SOON" | "EXPIRED";

export interface MembershipStatusView {
  state: MembershipState;
  active: boolean;
  current: { startsAt: Date; endsAt: Date; daysLeft: number } | null;
  next: { startsAt: Date; endsAt: Date } | null;
  canBuy: boolean;
  renewal: boolean;
  /** When a renewal opens (null when buying is open now). */
  opensAt: Date | null;
  pricePaise: bigint;
  periodDays: number;
  notices: { kind: "EXPIRING" | "EXPIRED"; at: Date }[];
  serverNow: Date;
}

export interface MembershipPlan {
  pricePaise: bigint;
  periodDays: number;
  renewalWindowDays: number;
  standardFeePaise: bigint;
  expressFeePaise: bigint;
  zapFeePaise: bigint;
  zapMemberFeePaise: bigint;
}

interface StoredQuote {
  sessionId: string;
  expiresAt: string;
  pricePaise: string;
  periodDays: number;
  startsAt: string;
  endsAt: string;
  renewal: boolean;
  balancePaise: string;
  balanceAfterPaise: string | null;
  sufficient: boolean;
}

/** A membership quote: a MEMBERSHIP_PURCHASE checkout session at the configured price. */
export async function membershipQuote(
  pool: Pool,
  input: { authSessionId: string },
): Promise<MembershipQuote> {
  const q = await asPay(pool, input.authSessionId, (c) =>
    one<StoredQuote>(c, "SELECT core.membership_quote() AS r", []),
  );
  return {
    sessionId: q.sessionId,
    expiresAt: new Date(q.expiresAt),
    pricePaise: BigInt(q.pricePaise),
    periodDays: Number(q.periodDays),
    startsAt: new Date(q.startsAt),
    endsAt: new Date(q.endsAt),
    renewal: q.renewal === true,
    balancePaise: BigInt(q.balancePaise),
    balanceAfterPaise: q.balanceAfterPaise === null ? null : BigInt(q.balanceAfterPaise),
    sufficient: q.sufficient === true,
  };
}

interface StoredReceipt {
  membershipId: string;
  startsAt: string;
  endsAt: string;
  pricePaise: string;
  periodDays: number;
  renewal: boolean;
  balanceAfterPaise: string;
  paymentReference: string;
}

type BuyOutcome =
  | { status: "SUCCEEDED"; receipt: StoredReceipt; replayed: boolean }
  | { status: "FAILED"; error: Refusal; replayed: boolean };

const BUY = "membership.buy";

/**
 * The purchase's pay transaction (core.commit_membership). Idempotent per (user, key). A refusal leaves no membership
 * and no debit: the attempt is recorded FAILED and the refusal stored under the key, and this throws PayFailure.
 */
export async function buyMembership(
  pool: Pool,
  input: { authSessionId: string; sessionId: string; attemptId: string; idempotencyKey: string },
): Promise<MembershipReceipt> {
  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.length === 0 ||
    input.idempotencyKey.length > 200
  ) {
    throw new DomainError("VALIDATION_FAILED", "idempotency key must be 1–200 characters");
  }
  requireUuid(input.sessionId, "sessionId");
  requireUuid(input.attemptId, "attemptId");
  const hash = createHash("sha256")
    .update(`${BUY}\n${JSON.stringify({ sessionId: input.sessionId, attemptId: input.attemptId })}`)
    .digest();
  const outcome = await asPay(pool, input.authSessionId, (c) =>
    one<BuyOutcome>(c, "SELECT core.commit_membership($1, $2, $3, $4) AS r", [
      input.sessionId,
      input.attemptId,
      input.idempotencyKey,
      hash,
    ]),
  );
  if (outcome.status === "FAILED") {
    const failure = domainErrorOf(outcome.error);
    throw new PayFailure(failure.code, failure.message, {}, outcome.replayed);
  }
  const r = outcome.receipt;
  return {
    membershipId: r.membershipId,
    startsAt: new Date(r.startsAt),
    endsAt: new Date(r.endsAt),
    pricePaise: BigInt(r.pricePaise),
    periodDays: Number(r.periodDays),
    renewal: r.renewal === true,
    balanceAfterPaise: BigInt(r.balanceAfterPaise),
    paymentReference: r.paymentReference,
    replayed: outcome.replayed,
  };
}

interface StoredStatus {
  state: MembershipState;
  active: boolean;
  current: { startsAt: string; endsAt: string; daysLeft: number } | null;
  next: { startsAt: string; endsAt: string } | null;
  canBuy: boolean;
  renewal: boolean;
  opensAt: string | null;
  pricePaise: string;
  periodDays: number;
  notices: { kind: "EXPIRING" | "EXPIRED"; at: string }[];
  serverNow: string;
}

/** The signed-in player's own membership status. Private: never cache it. */
export async function myMembership(
  pool: Pool,
  input: { authSessionId: string },
): Promise<MembershipStatusView> {
  const s = await asWeb(pool, input.authSessionId, (c) =>
    one<StoredStatus>(c, "SELECT core.my_membership() AS r", []),
  );
  return {
    state: s.state,
    active: s.active === true,
    current: s.current
      ? {
          startsAt: new Date(s.current.startsAt),
          endsAt: new Date(s.current.endsAt),
          daysLeft: Number(s.current.daysLeft),
        }
      : null,
    next: s.next ? { startsAt: new Date(s.next.startsAt), endsAt: new Date(s.next.endsAt) } : null,
    canBuy: s.canBuy === true,
    renewal: s.renewal === true,
    opensAt: s.opensAt === null ? null : new Date(s.opensAt),
    pricePaise: BigInt(s.pricePaise),
    periodDays: Number(s.periodDays),
    notices: s.notices.map((n) => ({ kind: n.kind, at: new Date(n.at) })),
    serverNow: new Date(s.serverNow),
  };
}

/** The public plan: the price, the period and the delivery fees it changes. Needs no sign-in session. */
export async function membershipPlan(pool: Pool): Promise<MembershipPlan> {
  const p = await asWeb(pool, null, (c) =>
    one<Record<string, string | number>>(c, "SELECT core.membership_plan() AS r", []),
  );
  return {
    pricePaise: BigInt(p.pricePaise as string),
    periodDays: Number(p.periodDays),
    renewalWindowDays: Number(p.renewalWindowDays),
    standardFeePaise: BigInt(p.standardFeePaise as string),
    expressFeePaise: BigInt(p.expressFeePaise as string),
    zapFeePaise: BigInt(p.zapFeePaise as string),
    zapMemberFeePaise: BigInt(p.zapMemberFeePaise as string),
  };
}

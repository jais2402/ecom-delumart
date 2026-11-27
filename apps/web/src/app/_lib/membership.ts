/**
 * Delulu Plus in the browser (PRD R5.5): the shapes of the membership API answers and the small pure helpers the
 * public page and the account page share. Money is a decimal string until it is shown. The status is private (the
 * signed-in player's own); the plan is public and carries no one's status.
 */
import type { MembershipBenefit } from "@delulu/core";

export type MembershipState = "NONE" | "ACTIVE" | "EXPIRING_SOON" | "EXPIRED";

export interface MembershipStatusResponse {
  name: string;
  state: MembershipState;
  member: boolean;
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

export interface MembershipPlanResponse {
  name: string;
  pricePaise: string;
  periodDays: number;
  renewalWindowDays: number;
  benefits: Pick<MembershipBenefit, "id" | "title" | "text">[];
  fees: { standardPaise: string; expressPaise: string; zapPaise: string; zapMemberPaise: string };
}

export interface MembershipQuoteResponse {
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

export interface MembershipReceiptResponse {
  membershipId: string;
  startsAt: string;
  endsAt: string;
  pricePaise: string;
  periodDays: number;
  renewal: boolean;
  balanceAfterPaise: string;
  paymentReference: string;
  replayed: boolean;
}

export const STATE_LABEL: Record<MembershipState, string> = {
  NONE: "Not a member",
  ACTIVE: "Active",
  EXPIRING_SOON: "Ends soon",
  EXPIRED: "Ended",
};

export const STATE_TONE: Record<MembershipState, "neutral" | "success" | "warning" | "info"> = {
  NONE: "neutral",
  ACTIVE: "success",
  EXPIRING_SOON: "warning",
  EXPIRED: "info",
};

/** One sentence on where the membership stands, for the status card and screen readers. */
export function statusSentence(s: MembershipStatusResponse, when: (iso: string) => string): string {
  if (s.state === "NONE") return "You are not a Delulu Plus member yet.";
  if (s.state === "EXPIRED") return "Your Delulu Plus ended. You can get it again any time.";
  const ends = s.current ? when(s.current.endsAt) : "";
  const days = s.current?.daysLeft ?? 0;
  const left = days === 1 ? "1 day left" : `${days} days left`;
  if (s.next) return `Active until ${ends} (${left}). A renewal is waiting and starts straight after.`;
  if (s.state === "EXPIRING_SOON") return `Ends ${ends} (${left}). You can renew now.`;
  return `Active until ${ends} (${left}).`;
}

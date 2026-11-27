import "./server-only";
import { MEMBERSHIP_BENEFITS, MEMBERSHIP_NAME, serializePaise } from "@delulu/core";
import type {
  CampaignView,
  MembershipPlan,
  MembershipQuote,
  MembershipReceipt,
  MembershipStatusView,
  PromotionsOverview,
} from "@delulu/db/runtime";
import { z } from "zod";

/**
 * Delulu Plus and platform campaigns: request schemas and response shapes (PRD R5.5, R6.4, R10; migrations 0110 and
 * 0111). Each view copies named fields only, so nothing the database adds later reaches a response by accident.
 * Money is a decimal string (invariant 1). The player's status is private (never cached) and the plan is public: they
 * are different responses and never share one. No view names a user. A campaign's code appears only in the Super
 * Admin's console view.
 */

const paise = serializePaise;
const iso = (d: Date): string => d.toISOString();

/** POST /memberships: the quote's session and the payment attempt made on it. */
export const buyBody = z.strictObject({ sessionId: z.uuid(), attemptId: z.uuid() });

export function membershipQuoteView(q: MembershipQuote) {
  return {
    sessionId: q.sessionId,
    expiresAt: iso(q.expiresAt),
    pricePaise: paise(q.pricePaise),
    periodDays: q.periodDays,
    startsAt: iso(q.startsAt),
    endsAt: iso(q.endsAt),
    renewal: q.renewal,
    balancePaise: paise(q.balancePaise),
    balanceAfterPaise: q.balanceAfterPaise === null ? null : paise(q.balanceAfterPaise),
    sufficient: q.sufficient,
  };
}

export function membershipReceiptView(r: MembershipReceipt) {
  return {
    membershipId: r.membershipId,
    startsAt: iso(r.startsAt),
    endsAt: iso(r.endsAt),
    pricePaise: paise(r.pricePaise),
    periodDays: r.periodDays,
    renewal: r.renewal,
    balanceAfterPaise: paise(r.balanceAfterPaise),
    paymentReference: r.paymentReference,
    replayed: r.replayed,
  };
}

export function membershipStatusView(s: MembershipStatusView) {
  return {
    name: MEMBERSHIP_NAME,
    state: s.state,
    member: s.active,
    current:
      s.current === null
        ? null
        : { startsAt: iso(s.current.startsAt), endsAt: iso(s.current.endsAt), daysLeft: s.current.daysLeft },
    next: s.next === null ? null : { startsAt: iso(s.next.startsAt), endsAt: iso(s.next.endsAt) },
    canBuy: s.canBuy,
    renewal: s.renewal,
    opensAt: s.opensAt === null ? null : iso(s.opensAt),
    pricePaise: paise(s.pricePaise),
    periodDays: s.periodDays,
    notices: s.notices.map((n) => ({ kind: n.kind, at: iso(n.at) })),
    serverNow: iso(s.serverNow),
  };
}

export function membershipPlanView(p: MembershipPlan) {
  return {
    name: MEMBERSHIP_NAME,
    pricePaise: paise(p.pricePaise),
    periodDays: p.periodDays,
    renewalWindowDays: p.renewalWindowDays,
    benefits: MEMBERSHIP_BENEFITS.map((b) => ({ id: b.id, title: b.title, text: b.text })),
    fees: {
      standardPaise: paise(p.standardFeePaise),
      expressPaise: paise(p.expressFeePaise),
      zapPaise: paise(p.zapFeePaise),
      zapMemberPaise: paise(p.zapMemberFeePaise),
    },
  };
}

// ------------------------------------------------------------------ platform campaigns (Super Admin)

const MONEY = z.string().regex(/^(0|[1-9][0-9]{0,17})$/);
const WHEN = z.string().max(40);

/** POST /admin/promotions: propose a campaign. The shared rules (@delulu/core) and the database check it again. */
export const campaignBody = z.strictObject({
  name: z.string().max(80),
  kind: z.enum(["PERCENT", "FLAT"]),
  value: MONEY,
  minSpendPaise: MONEY.optional(),
  budgetPaise: MONEY,
  startsAt: WHEN,
  endsAt: WHEN,
  maxRedemptions: z
    .string()
    .regex(/^[1-9][0-9]{0,8}$/)
    .nullable()
    .optional(),
  isPublic: z.boolean(),
  code: z.string().max(40).nullable().optional(),
  reason: z.string().max(1_000),
});

/** POST /admin/promotions/{id}/change: propose pausing or ending a campaign. */
export const campaignChangeBody = z.strictObject({
  kind: z.enum(["pause", "end"]),
  reason: z.string().max(1_000),
});

export function campaignView(c: CampaignView) {
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    kind: c.kind,
    value: c.value,
    minSpendPaise: c.minSpendPaise,
    budgetPaise: c.budgetPaise,
    spentPaise: c.spentPaise,
    remainingPaise: c.remainingPaise,
    startsAt: c.startsAt,
    endsAt: c.endsAt,
    maxRedemptions: c.maxRedemptions,
    redeemed: c.redeemed,
    isPublic: c.isPublic,
    code: c.code,
    createdAt: c.createdAt,
    pendingActionId: c.pendingActionId,
  };
}

export function promotionsView(
  o: PromotionsOverview,
  actionView: (a: PromotionsOverview["pending"][number]) => unknown,
) {
  return {
    serverNow: o.serverNow,
    delaySeconds: o.delaySeconds,
    activeMax: o.activeMax,
    budgetMaxPaise: o.budgetMaxPaise,
    openBudgetMaxPaise: o.openBudgetMaxPaise,
    openBudgetPaise: o.openBudgetPaise,
    windowMaxDays: o.windowMaxDays,
    percentMin: o.percentMin,
    percentMax: o.percentMax,
    campaigns: o.campaigns.map(campaignView),
    pending: o.pending.map(actionView),
  };
}

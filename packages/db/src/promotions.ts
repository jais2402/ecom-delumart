/**
 * The Super Admin's platform campaigns (migration 0111; PRD R6.4, R7 Promotions, R16.6; US-42). Creating, pausing and
 * ending a campaign are queue actions (core.admin_action_propose; docs/decisions.md #16): they wait the configured
 * delay and can be cancelled until they run (cancelAdminAction in ./admin-actions); nothing here changes a campaign
 * itself. The proposal is validated with the shared rules (@delulu/core) and again by the database. The web calls run
 * as app_web for the admin's session; each database function checks the Super Admin itself.
 */
import {
  type CampaignProposal,
  type CampaignProposalContext,
  type CampaignProposalInput,
  validateCampaignProposal,
} from "@delulu/core";
import type { Pool } from "pg";
import type { AdminActionView } from "./admin-actions";
import { asWeb, one, requireUuid } from "./command";

interface Session {
  authSessionId: string;
}

export interface CampaignView {
  id: string;
  name: string;
  /** EXPIRED: still ACTIVE in the database but past its window. */
  status: "ACTIVE" | "PAUSED" | "ENDED" | "EXPIRED" | "DRAFT";
  kind: "PERCENT" | "FLAT";
  /** A whole percent, or paise (FLAT): a decimal string. */
  value: string;
  minSpendPaise: string;
  budgetPaise: string;
  spentPaise: string;
  remainingPaise: string;
  startsAt: string | null;
  endsAt: string | null;
  maxRedemptions: number | null;
  redeemed: number;
  isPublic: boolean;
  /** The code, for the Super Admin to hand out. Never sent anywhere else. */
  code: string;
  createdAt: string;
  /** A waiting pause or end of this campaign, if any. */
  pendingActionId: string | null;
}

export interface PromotionsOverview {
  serverNow: string;
  delaySeconds: number;
  activeMax: number;
  budgetMaxPaise: string;
  /** The ceiling on the budgets of running and waiting campaigns together, and what they add up to now. */
  openBudgetMaxPaise: string;
  openBudgetPaise: string;
  windowMaxDays: number;
  percentMin: number;
  percentMax: number;
  campaigns: CampaignView[];
  /** Every waiting campaign action (create, pause, end). */
  pending: AdminActionView[];
}

/** The campaigns, their budgets and the waiting changes. Super Admin only (FORBIDDEN for anyone else). */
export function adminPromotions(pool: Pool, input: Session): Promise<PromotionsOverview> {
  return asWeb(pool, input.authSessionId, (c) =>
    one<PromotionsOverview>(c, "SELECT core.admin_promotions() AS r", []),
  );
}

/** What the database's limits are, for validating a proposal here before it is sent. */
export function campaignContextOf(o: PromotionsOverview, now: Date): CampaignProposalContext {
  return { percentMin: o.percentMin, percentMax: o.percentMax, now, delaySeconds: o.delaySeconds };
}

/**
 * Proposes a new campaign (and its one coupon). It waits the configured delay (24 hours) and can be cancelled until
 * then. Needs a recent sign-in (REAUTH_REQUIRED). `ctx` is what the console last read from adminPromotions (the
 * database checks everything again).
 */
export async function proposeCampaign(
  pool: Pool,
  input: Session & { proposal: CampaignProposalInput; reason: string; ctx: CampaignProposalContext },
): Promise<AdminActionView> {
  const { key: _key, ...payload }: CampaignProposal = validateCampaignProposal(input.proposal, input.ctx);
  return asWeb(pool, input.authSessionId, (c) =>
    one<AdminActionView>(c, "SELECT core.admin_action_propose($1, $2::jsonb, $3) AS r", [
      "promo_campaign.create",
      JSON.stringify(payload),
      input.reason,
    ]),
  );
}

/** Proposes pausing or ending a campaign. The same queue rules apply. */
export function proposeCampaignStatus(
  pool: Pool,
  input: Session & { kind: "pause" | "end"; campaignId: string; reason: string },
): Promise<AdminActionView> {
  requireUuid(input.campaignId, "campaignId");
  return asWeb(pool, input.authSessionId, (c) =>
    one<AdminActionView>(c, "SELECT core.admin_action_propose($1, $2::jsonb, $3) AS r", [
      `promo_campaign.${input.kind}`,
      JSON.stringify({ campaignId: input.campaignId }),
      input.reason,
    ]),
  );
}

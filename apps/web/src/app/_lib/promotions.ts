/**
 * The console's Promotions page (PRD R7 Promotions, R6.4; migration 0111): types of the admin answers and the small pure
 * helpers around them. Money is a decimal string of paise; the person types whole rupees and the conversion is integer
 * arithmetic on bigint only (invariant 1). A campaign's code is shown to the Super Admin only.
 */
import { formatInrExact, type Paise } from "@delulu/core";
import type { AdminActionItem } from "./admin-actions";
import { ApiError } from "./api";
import { studioErrorText } from "./studio";

export interface CampaignItem {
  id: string;
  name: string;
  status: "ACTIVE" | "PAUSED" | "ENDED" | "EXPIRED" | "DRAFT";
  kind: "PERCENT" | "FLAT";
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
  code: string;
  createdAt: string;
  pendingActionId: string | null;
}

export interface PromotionsResponse {
  serverNow: string;
  delaySeconds: number;
  activeMax: number;
  budgetMaxPaise: string;
  /** The ceiling on running and waiting budgets together, and what they add up to now. */
  openBudgetMaxPaise: string;
  openBudgetPaise: string;
  windowMaxDays: number;
  percentMin: number;
  percentMax: number;
  campaigns: CampaignItem[];
  pending: AdminActionItem[];
}

export const CAMPAIGN_STATUS: Record<
  CampaignItem["status"],
  { tone: "success" | "warning" | "neutral" | "info"; label: string }
> = {
  ACTIVE: { tone: "success", label: "Running" },
  PAUSED: { tone: "warning", label: "Paused" },
  ENDED: { tone: "neutral", label: "Ended" },
  EXPIRED: { tone: "neutral", label: "Window over" },
  DRAFT: { tone: "info", label: "Draft" },
};

export const moneyText = (paise: string): string =>
  /^[0-9]{1,18}$/.test(paise) ? formatInrExact(BigInt(paise) as Paise) : "unknown";

/** "10% off" or "₹10,00,000 off". */
export function discountText(c: Pick<CampaignItem, "kind" | "value">): string {
  return c.kind === "PERCENT" ? `${c.value}% off` : `${moneyText(c.value)} off`;
}

/** Whole rupees typed by the person as the paise string the API takes, or null when it is not a plain whole number. */
export function rupeesToPaise(text: string, allowZero = false): string | null {
  const t = text.trim();
  if (!/^(0|[1-9][0-9]{0,15})$/.test(t)) return null;
  if (t === "0" && !allowZero) return null;
  return (BigInt(t) * 100n).toString();
}

/**
 * How much of the budget is used, as whole percent for the bar (bigint arithmetic, rounded down; never above 100).
 * 0 for an empty budget.
 */
export function budgetPercent(spent: string, budget: string): number {
  if (!/^[0-9]{1,18}$/.test(spent) || !/^[0-9]{1,18}$/.test(budget) || BigInt(budget) === 0n) return 0;
  const p = (BigInt(spent) * 100n) / BigInt(budget);
  return Number(p > 100n ? 100n : p);
}

export const PROMO_ERRORS: Record<string, string> = {
  REAUTH_REQUIRED:
    "For safety, a change needs a recent sign-in. Sign out, sign in again, then try once more.",
  CONFLICT:
    "That conflicts with a campaign or change that is already waiting or running (the same name or code, too many campaigns, or the campaign is not in a state this applies to).",
  ADMIN_ACTION_LIMIT: "Too many changes are waiting. Cancel one or wait for one to run first.",
  CONFIG_VALUE_INVALID:
    "One of the values is outside what is allowed. Check the budget, the dates and the discount.",
  VALIDATION_FAILED: "Check the name, the code and the reason: no links or contact details.",
  NOT_FOUND: "That campaign was not found.",
};

export function promoErrorText(error: unknown): string {
  if (error instanceof ApiError && PROMO_ERRORS[error.code]) return PROMO_ERRORS[error.code] as string;
  return studioErrorText(error);
}

/** The value of a `datetime-local` input (the browser's own time zone) as an ISO time with a zone, or null. */
export function localToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

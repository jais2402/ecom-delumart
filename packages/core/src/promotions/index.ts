/**
 * Platform campaigns and coupons (PRD R6.1, R6.4, R7 Promotions, R16.6; US-42; docs/decisions.md #19). Pure: the
 * rules a campaign proposal must meet and the budget arithmetic. The Super Admin proposes a campaign through the
 * 24-hour delayed, cancellable queue (kinds promo_campaign.create / .pause / .end); the database
 * (migration 0111, core.promo_campaign_validate) holds the same rules and checks them again when it is proposed and
 * again when it runs, and a database test checks the defaults agree with PROMO_RULES. The discount itself is computed
 * by the one pricing function (`price()`, a PLATFORM coupon); nothing here prices anything.
 *
 * One code per checkout (R6.1): a platform coupon and a merchant coupon never stack. A platform coupon is funded from
 * MINT, capped by its campaign budget, redeemed once per player, and adds nothing to brand-qualifying revenue.
 */
import { DomainError } from "../errors/index";
import type { Paise } from "../money/index";

/**
 * Tunables (CLAUDE.md invariant 10): each a configuration key with this default, clamped where the database reads it
 * (core.promo_setting, core.promo_budget_max_at): `promo_active_max`, `promo_window_max_days`, `promo_page_size`,
 * `promo_budget_max_paise`.
 */
export const PROMO_RULES = {
  /** Campaigns running or waiting at once. */
  activeMax: 10,
  /** The longest campaign window. */
  windowMaxDays: 90,
  /** Rows one console page lists. */
  pageSize: 50,
  /** A budget is from ₹100 up to this (one starting grant, ₹100 crore, unless configured otherwise). */
  budgetMinPaise: 10_000n as Paise,
  budgetMaxPaise: 100_000_000_000n as Paise,
  /**
   * The ceiling on the SUM of the budgets of running and waiting-to-be-created campaigns (the faucet ceiling, ₹10
   * crore by default; the configuration key `promo_open_budget_max_paise`, changed only through the delayed queue).
   */
  openBudgetCeilingPaise: 10_000_000_000n as Paise,
  nameMin: 3,
  nameMax: 60,
  /** The largest minimum spend a campaign may ask (the largest item price). */
  minSpendMaxPaise: 100_000_000_000n as Paise,
} as const;

export type CampaignKind = "PERCENT" | "FLAT";

export interface CampaignProposalInput {
  name: string;
  kind: CampaignKind;
  /** A whole percent, or paise for FLAT: a string of digits. */
  value: string;
  minSpendPaise?: string | null;
  budgetPaise: string;
  /** ISO date and time with a zone. */
  startsAt: string;
  endsAt: string;
  /** A positive whole number as a string, or none. */
  maxRedemptions?: string | null;
  isPublic: boolean;
  /** A public campaign's code (4–16 letters or digits); none for a private one (its code is generated). */
  code?: string | null;
}

export interface CampaignProposalContext {
  percentMin: number;
  percentMax: number;
  now: Date;
  /** The queue's delay: a campaign must still be running when it takes effect. */
  delaySeconds: number;
}

/** The canonical payload the queue stores (and hashes): the database's core.promo_campaign_validate gives the same. */
export interface CampaignProposal {
  key: string;
  name: string;
  kind: CampaignKind;
  value: string;
  minSpendPaise: string;
  budgetPaise: string;
  startsAt: string;
  endsAt: string;
  maxRedemptions: string | null;
  isPublic: boolean;
  code: string | null;
}

const DIGITS = /^[1-9][0-9]{0,17}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9 '&.,()-]{2,59}$/;
const ISO = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})$/;
const DAY_MS = 86_400_000;

function utcSeconds(text: unknown, field: string): Date {
  if (typeof text !== "string" || !ISO.test(text)) {
    throw new DomainError("CONFIG_VALUE_INVALID", "a campaign time is an ISO date and time with a zone", {
      field,
    });
  }
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) {
    throw new DomainError("CONFIG_VALUE_INVALID", "a campaign time is an ISO date and time with a zone", {
      field,
    });
  }
  return new Date(Math.floor(ms / 1000) * 1000);
}

const iso = (d: Date): string => `${d.toISOString().slice(0, 19)}Z`;

function digits(v: unknown, field: string, what: string): bigint {
  if (typeof v !== "string" || !DIGITS.test(v)) {
    throw new DomainError(
      "CONFIG_VALUE_INVALID",
      `${what} is a whole number above zero, written as a string`,
      { field },
    );
  }
  return BigInt(v);
}

/**
 * Checks a proposal and returns it in canonical form, or throws VALIDATION_FAILED / CONFIG_VALUE_INVALID. The same
 * checks the database makes (core.promo_campaign_validate and the proposal's own: the window must end after the delay).
 */
export function validateCampaignProposal(
  input: CampaignProposalInput,
  ctx: CampaignProposalContext,
): CampaignProposal {
  if (typeof input.name !== "string") throw new DomainError("VALIDATION_FAILED", "a campaign name is text");
  const name = input.name.replace(/^ +| +$/g, ""); // like the database's btrim: spaces only
  if (!NAME.test(name)) {
    throw new DomainError(
      "VALIDATION_FAILED",
      "a campaign name is 3 to 60 letters, digits, spaces and . , & ( ) - ' characters",
    );
  }
  if (input.kind !== "PERCENT" && input.kind !== "FLAT")
    throw new DomainError("VALIDATION_FAILED", "a campaign is PERCENT or FLAT");
  const value = digits(input.value, "value", "the value");
  if (input.kind === "PERCENT" && (value < BigInt(ctx.percentMin) || value > BigInt(ctx.percentMax))) {
    throw new DomainError(
      "CONFIG_VALUE_INVALID",
      `a percent is a whole number from ${ctx.percentMin} to ${ctx.percentMax}`,
    );
  }
  const budget = digits(input.budgetPaise, "budgetPaise", "the budget");
  if (budget < PROMO_RULES.budgetMinPaise || budget > PROMO_RULES.budgetMaxPaise) {
    throw new DomainError(
      "CONFIG_VALUE_INVALID",
      `the budget is from ${PROMO_RULES.budgetMinPaise} to ${PROMO_RULES.budgetMaxPaise} paise`,
    );
  }
  if (input.kind === "FLAT" && value > budget) {
    throw new DomainError("CONFIG_VALUE_INVALID", "a flat discount cannot be larger than the budget");
  }
  let minSpend = 0n;
  if (input.minSpendPaise !== undefined && input.minSpendPaise !== null) {
    if (
      typeof input.minSpendPaise !== "string" ||
      !/^(0|[1-9][0-9]{0,17})$/.test(input.minSpendPaise) ||
      BigInt(input.minSpendPaise) > PROMO_RULES.minSpendMaxPaise
    ) {
      throw new DomainError(
        "CONFIG_VALUE_INVALID",
        "the minimum spend is whole paise up to ₹100 crore, written as a string",
      );
    }
    minSpend = BigInt(input.minSpendPaise);
  }
  const from = utcSeconds(input.startsAt, "startsAt");
  const to = utcSeconds(input.endsAt, "endsAt");
  if (to.getTime() <= from.getTime())
    throw new DomainError("CONFIG_VALUE_INVALID", "a campaign ends after it starts");
  if (to.getTime() - from.getTime() > PROMO_RULES.windowMaxDays * DAY_MS) {
    throw new DomainError(
      "CONFIG_VALUE_INVALID",
      `a campaign runs for at most ${PROMO_RULES.windowMaxDays} days`,
    );
  }
  if (to.getTime() <= ctx.now.getTime() + ctx.delaySeconds * 1000) {
    throw new DomainError("CONFIG_VALUE_INVALID", "a campaign must end after this change takes effect");
  }
  let maxRedemptions: string | null = null;
  if (input.maxRedemptions !== undefined && input.maxRedemptions !== null) {
    if (typeof input.maxRedemptions !== "string" || !/^[1-9][0-9]{0,8}$/.test(input.maxRedemptions)) {
      throw new DomainError(
        "CONFIG_VALUE_INVALID",
        "the redemption cap is a whole number above zero, written as a string",
      );
    }
    maxRedemptions = input.maxRedemptions;
  }
  if (typeof input.isPublic !== "boolean")
    throw new DomainError("VALIDATION_FAILED", "a campaign is public or private");
  let code: string | null = null;
  if (input.isPublic) {
    code = typeof input.code === "string" ? input.code.replace(/^ +| +$/g, "").toUpperCase() : "";
    if (!/^[A-Z0-9]{4,16}$/.test(code))
      throw new DomainError("VALIDATION_FAILED", "a public coupon code is 4–16 letters or digits");
  } else if (input.code !== undefined && input.code !== null) {
    throw new DomainError("VALIDATION_FAILED", "a private coupon's code is generated, never chosen");
  }
  return {
    key: `promo_campaign.new:${name.toLowerCase()}`,
    name,
    kind: input.kind,
    value: value.toString(),
    minSpendPaise: minSpend.toString(),
    budgetPaise: budget.toString(),
    startsAt: iso(from),
    endsAt: iso(to),
    maxRedemptions,
    isPublic: input.isPublic,
    code,
  };
}

/** What is left of a budget; never below zero. */
export function campaignRemaining(budget: Paise, spent: Paise): Paise {
  return spent >= budget ? 0n : budget - spent;
}

/** Whether a discount fits in what is left: spent + discount stays within the budget. */
export function canFundDiscount(budget: Paise, spent: Paise, discount: Paise): boolean {
  return discount >= 0n && spent + discount <= budget;
}

/** Whether a campaign of this budget fits under the ceiling beside the budgets of those already running or waiting. */
export function fitsOpenBudgetCeiling(open: readonly Paise[], proposed: Paise, ceiling: Paise): boolean {
  return open.reduce((a, b) => a + b, 0n) + proposed <= ceiling;
}

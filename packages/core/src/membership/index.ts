/**
 * Delulu Plus membership (PRD R5.5, R6.6, US-40; docs/decisions.md #18). Pure: the rules of who may buy
 * a period and when it runs, the status a player sees, and the benefits listed to them. The database
 * (migration 0110) holds the same rules in core.membership_quote and core.commit_membership and a
 * database test checks they agree; the price and the period are CONFIGURATION (invariant 10), changed
 * only through the Super Admin's delayed queue (config keys `membership_price_paise`,
 * `membership_period_days`).
 *
 * The benefits themselves (free Standard and Express delivery, half-price Zap) are applied by the one
 * pricing function (`price()` with `isMember`), nowhere else. A membership gives no purchasing advantage,
 * no early access to exclusive stock and no currency reward; buying it is a SINK, never a sale.
 */
import { DomainError } from "../errors/index";
import type { Paise } from "../money/index";

/** The working name (decisions.md #9): rename here and in copy only. */
export const MEMBERSHIP_NAME = "Delulu Plus";

const DAY_MS = 86_400_000;

/**
 * Tunables. Each is a configuration key with this default, clamped to its limits wherever it is read
 * (the database: core.membership_setting). The price and the period are the two a Super Admin may change
 * through the queue (CONFIG_KEYS); the rest are not console-changeable.
 */
export const MEMBERSHIP_RULES = {
  /** `membership_price_paise`: ₹2 lakh. */
  pricePaise: 20_000_000n as Paise,
  priceMinPaise: 10_000n as Paise,
  priceMaxPaise: 1_000_000_000n as Paise,
  /** `membership_period_days`: 30. */
  periodDays: 30,
  periodMinDays: 1,
  periodMaxDays: 365,
  /** `membership_renewal_window_days`: a renewal can be bought in the last 3 days of a period. */
  renewalWindowDays: 3,
  renewalWindowMaxDays: 30,
  /** `membership_notice_days`: the in-app "ends soon" notice starts this many days before the end. */
  noticeDays: 3,
  noticeMaxDays: 30,
  /** `membership_quote_ttl_seconds`: how long a membership quote stays payable. */
  quoteTtlSeconds: 300,
  quoteTtlMinSeconds: 60,
  quoteTtlMaxSeconds: 3_600,
} as const;

export interface MembershipBenefit {
  id: "STANDARD_FREE" | "EXPRESS_FREE" | "ZAP_HALF" | "BADGE";
  title: string;
  text: string;
}

/** What Delulu Plus gives (R5.5): exactly these four things. */
export const MEMBERSHIP_BENEFITS: readonly MembershipBenefit[] = [
  { id: "STANDARD_FREE", title: "Free Standard delivery", text: "No delivery fee on Standard orders." },
  { id: "EXPRESS_FREE", title: "Free Express delivery", text: "No delivery fee on Express orders." },
  { id: "ZAP_HALF", title: "Half-price Zap delivery", text: "Zap delivery at half the usual fee." },
  { id: "BADGE", title: "A profile badge", text: "A Delulu Plus badge on your own profile." },
];

export interface MembershipPeriod {
  startsAt: Date;
  endsAt: Date;
}

/** The period that is running at `now` (start inclusive, end exclusive), or null. */
export function activeMembership(periods: readonly MembershipPeriod[], now: Date): MembershipPeriod | null {
  const t = now.getTime();
  return periods.find((p) => p.startsAt.getTime() <= t && t < p.endsAt.getTime()) ?? null;
}

export type PurchaseWindow =
  | { allowed: true; renewal: boolean; startsAt: Date; endsAt: Date }
  | { allowed: false; code: "MEMBERSHIP_ACTIVE"; opensAt: Date };

export interface PurchaseRules {
  periodDays: number;
  renewalWindowDays: number;
}

const DEFAULT_PURCHASE_RULES: PurchaseRules = {
  periodDays: MEMBERSHIP_RULES.periodDays,
  renewalWindowDays: MEMBERSHIP_RULES.renewalWindowDays,
};

/**
 * When a bought period would run, or why it cannot be bought now. One membership at a time:
 *  - nothing running or waiting: the period starts now;
 *  - one running and none waiting, within `renewalWindowDays` of its end: the new period starts exactly
 *    when the running one ends (no overlap, no days lost, no gap);
 *  - anything else: MEMBERSHIP_ACTIVE, with the time the renewal opens.
 */
export function purchaseWindow(
  periods: readonly MembershipPeriod[],
  now: Date,
  rules: PurchaseRules = DEFAULT_PURCHASE_RULES,
): PurchaseWindow {
  const t = now.getTime();
  const span = rules.periodDays * DAY_MS;
  const live = periods.filter((p) => p.endsAt.getTime() > t);
  if (live.length === 0) {
    return { allowed: true, renewal: false, startsAt: now, endsAt: new Date(t + span) };
  }
  const latestEnd = Math.max(...live.map((p) => p.endsAt.getTime()));
  const waiting = live.some((p) => p.startsAt.getTime() > t);
  const opensAt = new Date(latestEnd - rules.renewalWindowDays * DAY_MS);
  if (waiting || t < opensAt.getTime()) return { allowed: false, code: "MEMBERSHIP_ACTIVE", opensAt };
  return { allowed: true, renewal: true, startsAt: new Date(latestEnd), endsAt: new Date(latestEnd + span) };
}

/** Throws MEMBERSHIP_ACTIVE when the window refuses; otherwise returns it. */
export function requirePurchaseWindow(
  periods: readonly MembershipPeriod[],
  now: Date,
  rules?: PurchaseRules,
): Extract<PurchaseWindow, { allowed: true }> {
  const w = purchaseWindow(periods, now, rules);
  if (!w.allowed) {
    throw new DomainError("MEMBERSHIP_ACTIVE", "you already have Delulu Plus", {
      opensAt: w.opensAt.toISOString(),
    });
  }
  return w;
}

export type MembershipState = "NONE" | "ACTIVE" | "EXPIRING_SOON" | "EXPIRED";

export interface MembershipStatus {
  state: MembershipState;
  /** The running period's end (the end of a waiting renewal is not included). */
  endsAt: Date | null;
  /** Whole days left in the running period, rounded up; 0 when none runs. */
  daysLeft: number;
}

/**
 * The status a player sees. EXPIRING_SOON is a running period with no renewal waiting whose end is within
 * `noticeDays`; EXPIRED is a former member with nothing running or waiting.
 */
export function membershipStatus(
  periods: readonly MembershipPeriod[],
  now: Date,
  noticeDays: number = MEMBERSHIP_RULES.noticeDays,
): MembershipStatus {
  const running = activeMembership(periods, now);
  if (running === null) {
    const former = periods.some((p) => p.endsAt.getTime() <= now.getTime());
    return { state: former ? "EXPIRED" : "NONE", endsAt: null, daysLeft: 0 };
  }
  const left = running.endsAt.getTime() - now.getTime();
  const renewed = periods.some((p) => p.startsAt.getTime() >= running.endsAt.getTime());
  const soon = !renewed && left <= noticeDays * DAY_MS;
  return {
    state: soon ? "EXPIRING_SOON" : "ACTIVE",
    endsAt: running.endsAt,
    daysLeft: Math.ceil(left / DAY_MS),
  };
}

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_PRICING_CONFIG, price } from "../pricing/index";
import {
  activeMembership,
  MEMBERSHIP_BENEFITS,
  MEMBERSHIP_RULES,
  type MembershipPeriod,
  membershipStatus,
  purchaseWindow,
} from "./index";

const DAY = 86_400_000;
const T0 = new Date("2026-12-01T00:00:00Z");
const at = (days: number): Date => new Date(T0.getTime() + days * DAY);
const period = (from: number, to: number): MembershipPeriod => ({ startsAt: at(from), endsAt: at(to) });

describe("US-40: Delulu Plus rules (PRD R5.5)", () => {
  it("the defaults are ₹2 lakh for 30 days", () => {
    expect(MEMBERSHIP_RULES.pricePaise).toBe(20_000_000n);
    expect(MEMBERSHIP_RULES.periodDays).toBe(30);
  });

  it("the benefits are free Standard and Express delivery, half-price Zap and a badge: nothing else", () => {
    expect(MEMBERSHIP_BENEFITS.map((b) => b.id)).toEqual([
      "STANDARD_FREE",
      "EXPRESS_FREE",
      "ZAP_HALF",
      "BADGE",
    ]);
  });

  it("US-40: the delivery benefits listed are what the pricing function gives a member", () => {
    const lines = [{ productId: "p", sellerId: "SEED", listPaise: 100_000n * 100n, freeStdDelivery: false }];
    const fees = (isMember: boolean) =>
      (["STANDARD", "EXPRESS", "ZAP"] as const).map(
        (s) =>
          price({
            lines,
            speedBySeller: new Map([["SEED", s]]),
            isMember,
            cfg: DEFAULT_PRICING_CONFIG,
          }).perSeller[0]?.deliveryBuyer,
      );
    const base = DEFAULT_PRICING_CONFIG.deliveryFeePaise;
    expect(fees(false)).toEqual([base.STANDARD, base.EXPRESS, base.ZAP]);
    expect(fees(true)).toEqual([0n, 0n, base.ZAP / 2n]);
  });

  it("no membership: no active period, a purchase starts now", () => {
    expect(activeMembership([], T0)).toBeNull();
    expect(purchaseWindow([], T0)).toEqual({ allowed: true, renewal: false, startsAt: T0, endsAt: at(30) });
  });

  it("a period is active from its start (inclusive) to its end (exclusive)", () => {
    const p = period(0, 30);
    expect(activeMembership([p], at(0))).toEqual(p);
    expect(activeMembership([p], new Date(at(30).getTime() - 1))).toEqual(p);
    expect(activeMembership([p], at(30))).toBeNull();
    expect(activeMembership([p], new Date(at(0).getTime() - 1))).toBeNull();
  });

  it("MEMBERSHIP_ACTIVE: an active member far from the end cannot buy again", () => {
    const w = purchaseWindow([period(-1, 29)], T0);
    expect(w).toEqual({ allowed: false, code: "MEMBERSHIP_ACTIVE", opensAt: at(26) });
  });

  it("renewal opens in the last 3 days: the new period starts when the current one ends", () => {
    const w = purchaseWindow([period(-27, 3)], T0);
    expect(w).toEqual({ allowed: true, renewal: true, startsAt: at(3), endsAt: at(33) });
  });

  it("only one renewal can wait: a second purchase is MEMBERSHIP_ACTIVE", () => {
    const w = purchaseWindow([period(-27, 3), period(3, 33)], T0);
    expect(w).toMatchObject({ allowed: false, code: "MEMBERSHIP_ACTIVE" });
  });

  it("after expiry a purchase starts now, with no gap to fill", () => {
    expect(purchaseWindow([period(-40, -10)], T0)).toMatchObject({
      allowed: true,
      renewal: false,
      startsAt: T0,
    });
  });

  it("status: NONE, ACTIVE, EXPIRING_SOON (last 3 days), EXPIRED", () => {
    expect(membershipStatus([], T0).state).toBe("NONE");
    expect(membershipStatus([period(-1, 29)], T0).state).toBe("ACTIVE");
    expect(membershipStatus([period(-27, 3)], T0).state).toBe("EXPIRING_SOON");
    expect(membershipStatus([period(-40, -10)], T0).state).toBe("EXPIRED");
    expect(membershipStatus([period(-27, 3), period(3, 33)], T0).state).toBe("ACTIVE");
  });

  it("property: a period the rules allow never overlaps an existing one and always lasts the configured days", () => {
    const periods = fc
      .array(fc.tuple(fc.integer({ min: 0, max: 120 }), fc.integer({ min: 1, max: 60 })), { maxLength: 3 })
      .map((xs) => {
        let cursor = -200;
        return xs.map(([gap, len]) => {
          const start = cursor + gap + 1;
          cursor = start + len;
          return period(start, start + len);
        });
      });
    fc.assert(
      fc.property(periods, fc.integer({ min: -100, max: 100 }), (ps, dayOffset) => {
        const now = at(dayOffset);
        const w = purchaseWindow(ps, now);
        if (!w.allowed) return true;
        expect(w.endsAt.getTime() - w.startsAt.getTime()).toBe(30 * DAY);
        expect(w.startsAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
        return ps.every(
          (p) => w.startsAt.getTime() >= p.endsAt.getTime() || w.endsAt.getTime() <= p.startsAt.getTime(),
        );
      }),
    );
  });
});

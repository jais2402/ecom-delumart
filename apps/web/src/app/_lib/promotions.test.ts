import { CONFIG_KEYS } from "@delulu/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { actionSentence, inputToStoredValue, valueText } from "./admin-actions";
import { ApiError } from "./api";
import { statusSentence } from "./membership";
import {
  budgetPercent,
  discountText,
  localToIso,
  moneyText,
  promoErrorText,
  rupeesToPaise,
} from "./promotions";

const spec = (key: string) => {
  const s = CONFIG_KEYS.find((k) => k.key === key);
  if (!s) throw new Error(key);
  return s;
};

describe("US-42, R6.4: the console's Promotions page", () => {
  it("invariant 1: whole rupees typed by the person become whole paise without floating point", () => {
    expect(rupeesToPaise("10")).toBe("1000");
    expect(rupeesToPaise("100000000")).toBe("10000000000");
    expect(rupeesToPaise("0")).toBeNull();
    expect(rupeesToPaise("0", true)).toBe("0");
    for (const bad of ["", "1.5", "-1", "1e3", " 5x", "५", "abc", "0x10", "01"])
      expect(rupeesToPaise(bad), bad).toBeNull();
    fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 15n }), (n) => {
        expect(rupeesToPaise(n.toString())).toBe((n * 100n).toString());
      }),
    );
  });

  it("the budget bar is whole percent by bigint arithmetic, never above 100 and never negative", () => {
    expect(budgetPercent("0", "1000")).toBe(0);
    expect(budgetPercent("250", "1000")).toBe(25);
    expect(budgetPercent("999", "1000")).toBe(99);
    expect(budgetPercent("1000", "1000")).toBe(100);
    expect(budgetPercent("2000", "1000")).toBe(100);
    expect(budgetPercent("5", "0")).toBe(0);
    expect(budgetPercent("x", "10")).toBe(0);
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 10n ** 15n }),
        fc.bigInt({ min: 1n, max: 10n ** 15n }),
        (s, b) => {
          const p = budgetPercent(s.toString(), b.toString());
          expect(p).toBeGreaterThanOrEqual(0);
          expect(p).toBeLessThanOrEqual(100);
        },
      ),
    );
  });

  it("money and discounts read in rupees", () => {
    expect(moneyText("100000000")).toBe("₹10,00,000");
    expect(moneyText("junk")).toBe("unknown");
    expect(discountText({ kind: "PERCENT", value: "10" })).toBe("10% off");
    expect(discountText({ kind: "FLAT", value: "100000000" })).toBe("₹10,00,000 off");
  });

  it("a datetime-local value becomes an ISO time with a zone; anything else is null", () => {
    expect(localToIso("2026-12-03T10:30")).toMatch(/^2026-12-0[23]T\d\d:\d\d:00\.000Z$/);
    for (const bad of ["", "2026-12-03", "tomorrow", "2026-13-40T10:30"])
      expect(localToIso(bad), bad).toBeNull();
  });

  it("a campaign action reads as a sentence a person can check, and shows no code", () => {
    expect(
      actionSentence({
        kind: "promo_campaign.create",
        key: "promo_campaign.new:winter sale",
        value: "100000000",
        details: {
          name: "Winter Sale",
          kind: "FLAT",
          value: "100000000",
          budgetPaise: "1000000000",
          code: "SECRET1",
        },
      }),
    ).toBe("Create campaign Winter Sale: ₹10,00,000 off, budget ₹1,00,00,000");
    expect(
      actionSentence({
        kind: "promo_campaign.create",
        key: null,
        value: "10",
        details: { name: "Ten", kind: "PERCENT", value: "10", budgetPaise: "10000" },
      }),
    ).toBe("Create campaign Ten: 10% off, budget ₹100");
    expect(
      actionSentence({
        kind: "promo_campaign.pause",
        key: null,
        value: null,
        details: { campaignName: "Winter Sale" },
      }),
    ).toBe("Pause campaign Winter Sale");
    expect(actionSentence({ kind: "promo_campaign.end", key: null, value: null })).toBe(
      "End campaign a campaign",
    );
    expect(
      actionSentence({ kind: "promo_campaign.create", key: null, value: null, details: { code: "SECRET1" } }),
    ).not.toContain("SECRET1");
  });

  it("the membership price and period read as money and days, and are typed in rupees and days", () => {
    const price = spec("membership_price_paise");
    const days = spec("membership_period_days");
    expect(valueText(price, "20000000")).toBe("₹2,00,000");
    expect(valueText(days, "30")).toBe("30 days");
    expect(valueText(days, "1")).toBe("1 day");
    expect(inputToStoredValue(price, "200000")).toBe("20000000");
    expect(inputToStoredValue(price, "99")).toBeNull(); // below ₹100
    expect(inputToStoredValue(price, "10000001")).toBeNull(); // above ₹1 crore
    expect(inputToStoredValue(days, "30")).toBe("30");
    expect(inputToStoredValue(days, "0")).toBeNull();
    expect(inputToStoredValue(days, "366")).toBeNull();
  });

  it("errors say what to do and never echo input", () => {
    expect(promoErrorText(new ApiError("CONFIG_VALUE_INVALID", "x", false, 422))).toContain(
      "outside what is allowed",
    );
    expect(promoErrorText(new ApiError("CONFLICT", "x", false, 409))).toContain("already waiting or running");
  });
});

describe("R5.5: the membership status sentence", () => {
  const when = (iso: string) => iso.slice(0, 10);
  const base = {
    name: "Delulu Plus",
    member: true,
    current: { startsAt: "2026-12-01T00:00:00Z", endsAt: "2026-12-31T00:00:00Z", daysLeft: 30 },
    next: null,
    canBuy: false,
    renewal: false,
    opensAt: null,
    pricePaise: "20000000",
    periodDays: 30,
    notices: [] as { kind: "EXPIRING" | "EXPIRED"; at: string }[],
    serverNow: "2026-12-01T00:00:00Z",
  } as const;
  it("says where the membership stands in one sentence", () => {
    expect(statusSentence({ ...base, state: "NONE", member: false, current: null }, when)).toBe(
      "You are not a Delulu Plus member yet.",
    );
    expect(statusSentence({ ...base, state: "ACTIVE" }, when)).toBe(
      "Active until 2026-12-31 (30 days left).",
    );
    expect(
      statusSentence({ ...base, state: "EXPIRING_SOON", current: { ...base.current, daysLeft: 1 } }, when),
    ).toBe("Ends 2026-12-31 (1 day left). You can renew now.");
    expect(
      statusSentence(
        {
          ...base,
          state: "ACTIVE",
          next: { startsAt: "2026-12-31T00:00:00Z", endsAt: "2027-01-30T00:00:00Z" },
        },
        when,
      ),
    ).toContain("A renewal is waiting");
    expect(statusSentence({ ...base, state: "EXPIRED", member: false, current: null }, when)).toBe(
      "Your Delulu Plus ended. You can get it again any time.",
    );
  });
});

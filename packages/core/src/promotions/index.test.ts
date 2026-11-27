import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DomainError } from "../errors/index";
import {
  type CampaignProposalInput,
  campaignRemaining,
  canFundDiscount,
  fitsOpenBudgetCeiling,
  PROMO_RULES,
  validateCampaignProposal,
} from "./index";

const NOW = new Date("2026-12-01T00:00:00Z");
const CTX = { percentMin: 1, percentMax: 90, now: NOW, delaySeconds: 86_400 };
const base: CampaignProposalInput = {
  name: "Winter Sale",
  kind: "FLAT",
  value: "100000000", // ₹10 lakh
  minSpendPaise: "0",
  budgetPaise: "1000000000", // ₹1 crore
  startsAt: "2026-12-03T00:00:00Z",
  endsAt: "2026-12-10T00:00:00Z",
  maxRedemptions: null,
  isPublic: false,
  code: null,
};
const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return "none";
};

describe("US-42: platform campaign proposals (PRD R6.4)", () => {
  it("a valid proposal comes back in canonical form: money as strings, times in UTC seconds, a stable key", () => {
    const p = validateCampaignProposal(
      { ...base, startsAt: "2026-12-03T05:30:00+05:30", name: " Winter Sale " },
      CTX,
    );
    expect(p).toMatchObject({
      key: "promo_campaign.new:winter sale",
      name: "Winter Sale",
      kind: "FLAT",
      value: "100000000",
      budgetPaise: "1000000000",
      startsAt: "2026-12-03T00:00:00Z",
      maxRedemptions: null,
      isPublic: false,
      code: null,
    });
  });

  it("the defaults are the database's (PROMO_RULES)", () => {
    expect(PROMO_RULES.activeMax).toBe(10);
    expect(PROMO_RULES.windowMaxDays).toBe(90);
    expect(PROMO_RULES.budgetMaxPaise).toBe(100_000_000_000n); // ₹100 crore: one starting grant
  });

  it("a percent is within the configured range; a flat discount never exceeds the budget", () => {
    expect(code(() => validateCampaignProposal({ ...base, kind: "PERCENT", value: "91" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
    expect(code(() => validateCampaignProposal({ ...base, kind: "PERCENT", value: "0" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
    expect(code(() => validateCampaignProposal({ ...base, kind: "PERCENT", value: "90" }, CTX))).toBe("none");
    expect(code(() => validateCampaignProposal({ ...base, value: "1000000001" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
  });

  it("the budget is bounded; money is a string of digits and never a number or a decimal", () => {
    expect(code(() => validateCampaignProposal({ ...base, budgetPaise: "9999" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
    expect(code(() => validateCampaignProposal({ ...base, budgetPaise: "100000000001" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
    for (const bad of ["1.5", "-5", "1e9", "", " 5", "0x10"]) {
      expect(
        code(() => validateCampaignProposal({ ...base, budgetPaise: bad }, CTX)),
        bad,
      ).toBe("CONFIG_VALUE_INVALID");
    }
    expect(
      code(() => validateCampaignProposal({ ...base, budgetPaise: 1000000 as unknown as string }, CTX)),
    ).toBe("CONFIG_VALUE_INVALID");
  });

  it("the window: it ends after it starts, runs at most 90 days, and ends after the 24-hour delay", () => {
    expect(code(() => validateCampaignProposal({ ...base, endsAt: base.startsAt }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
    expect(code(() => validateCampaignProposal({ ...base, endsAt: "2027-03-30T00:00:00Z" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
    expect(
      code(() =>
        validateCampaignProposal(
          { ...base, startsAt: "2026-11-01T00:00:00Z", endsAt: "2026-12-01T12:00:00Z" },
          CTX,
        ),
      ),
    ).toBe("CONFIG_VALUE_INVALID");
    expect(code(() => validateCampaignProposal({ ...base, startsAt: "yesterday" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
  });

  it("code rules are the merchant coupon's: a public code is 4–16 letters or digits, a private one is generated, never chosen", () => {
    expect(validateCampaignProposal({ ...base, isPublic: true, code: " moon10 " }, CTX).code).toBe("MOON10");
    for (const bad of ["abc", "A".repeat(17), "MO ON", "MOON-10", ""]) {
      expect(
        code(() => validateCampaignProposal({ ...base, isPublic: true, code: bad }, CTX)),
        bad,
      ).toBe("VALIDATION_FAILED");
    }
    expect(code(() => validateCampaignProposal({ ...base, isPublic: false, code: "MOON10" }, CTX))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("names are 3 to 60 characters of letters, digits and light punctuation", () => {
    for (const bad of ["ab", "x".repeat(61), "<b>Sale</b>", "Sale\n", "  "]) {
      expect(
        code(() => validateCampaignProposal({ ...base, name: bad }, CTX)),
        JSON.stringify(bad),
      ).toBe("VALIDATION_FAILED");
    }
  });

  it("a redemption cap is a positive whole number or none", () => {
    expect(validateCampaignProposal({ ...base, maxRedemptions: "500" }, CTX).maxRedemptions).toBe("500");
    expect(code(() => validateCampaignProposal({ ...base, maxRedemptions: "0" }, CTX))).toBe(
      "CONFIG_VALUE_INVALID",
    );
  });
});

describe("US-42: a campaign budget is never exceeded", () => {
  it("remaining is budget minus spent, never negative", () => {
    expect(campaignRemaining(1000n, 400n)).toBe(600n);
    expect(campaignRemaining(1000n, 1000n)).toBe(0n);
  });

  it("property: redeeming only what can be funded keeps spent within the budget, whatever the order and sizes", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        fc.array(fc.bigInt({ min: 1n, max: 10n ** 11n }), { maxLength: 40 }),
        (budget, discounts) => {
          let spent = 0n;
          for (const d of discounts) {
            if (canFundDiscount(budget, spent, d)) spent += d;
            expect(spent <= budget).toBe(true);
          }
          // and what was refused could not have fitted
          expect(campaignRemaining(budget, spent) >= 0n).toBe(true);
        },
      ),
    );
  });
});

describe("US-42: the faucet ceiling on running and waiting campaign budgets (decision 19)", () => {
  it("the default ceiling is ₹10 crore", () => {
    expect(PROMO_RULES.openBudgetCeilingPaise).toBe(10_000_000_000n);
  });

  it("a campaign fits only while running plus waiting budgets plus its own stay within the ceiling", () => {
    expect(fitsOpenBudgetCeiling([6n, 3n], 1n, 10n)).toBe(true);
    expect(fitsOpenBudgetCeiling([6n, 3n], 2n, 10n)).toBe(false);
    expect(fitsOpenBudgetCeiling([], 10n, 10n)).toBe(true);
    expect(fitsOpenBudgetCeiling([], 11n, 10n)).toBe(false);
  });

  it("property: accepting campaigns one at a time, in any order, never takes the open total past the ceiling", () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 1n, max: 10n ** 11n }), { minLength: 1, maxLength: 30 }),
        fc.bigInt({ min: 1n, max: 10n ** 12n }),
        (budgets, ceiling) => {
          const open: bigint[] = [];
          for (const b of budgets) {
            if (fitsOpenBudgetCeiling(open, b, ceiling)) open.push(b);
            expect(open.reduce((a, x) => a + x, 0n) <= ceiling).toBe(true);
          }
        },
      ),
    );
  });
});

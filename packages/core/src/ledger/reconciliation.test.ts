import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  parseReconciliationRun,
  parseReconciliationRuns,
  RECONCILIATION_TERMS,
  type ReconciliationTerm,
  reconciliationTermLabel,
} from "./reconciliation";

const BASE = { id: "0192f1c0-0000-7000-8000-000000000001", ranAt: "2026-11-28T03:00:00.000Z" };

describe("daily reconciliation terms (execution plan step 10, PRD R16)", () => {
  it("US-58: every term has a stable upper-case name and a plain label, and none repeats", () => {
    const names = RECONCILIATION_TERMS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of RECONCILIATION_TERMS) {
      expect(t.name).toMatch(/^[A-Z][A-Z_]{2,40}$/);
      expect(t.label.length).toBeGreaterThan(10);
    }
    expect(names).toEqual(
      expect.arrayContaining([
        "JOURNALS_BALANCED",
        "WALLETS_MATCH_POSTINGS",
        "LEDGER_CONSERVED",
        "PURCHASE_SINK",
        "PLATFORM_MINT",
        "MEMBERSHIP_PRICES",
        "GRANTS",
        "COMPANY_REGISTRATION_RECORDS",
        "UNBACKED_EVENTS",
        "PURCHASE_JOURNALS_HAVE_ORDERS",
        "ORDERS_MATCH_POSTINGS",
        "STOCK_MATCHES_UNITS",
        "EDITION_SUPPLY",
        "ISSUED_UNITS_MATCH_ORDERS",
        "ONE_OUTCOME_PER_PAYMENT",
        "ONE_JOURNAL_PER_PAYMENT",
        "JOURNALS_HAVE_ONE_RECORD",
        "JOURNAL_LEGS_MATCH_RECORDS",
        "ORDER_ARITHMETIC",
        "ORDER_PRICING",
        "RUN_FAILED",
      ]),
    );
  });

  it("a name the list does not know is shown generically and never echoed", () => {
    expect(reconciliationTermLabel("PLATFORM_MINT")).toMatch(/platform coupon/i);
    expect(reconciliationTermLabel("<script>")).toBe("An identity term this screen does not know");
  });

  it("a run is parsed from the database answer; the failing terms are known names only", () => {
    const run = parseReconciliationRun({
      ...BASE,
      ok: false,
      failingTerms: ["MEMBERSHIP_PRICES", "GRANTS"],
      switchedOff: true,
      totals: { mintedPaise: "100", walletsPaise: "60", sunkPaise: "40", unbalancedJournals: 0 },
    });
    expect(run.ok).toBe(false);
    expect(run.failingTerms).toEqual(["MEMBERSHIP_PRICES", "GRANTS"]);
    expect(run.totals.mintedPaise).toBe(100n);
    expect(run.totals.unbalancedJournals).toBe(0);
    expect(run.switchedOff).toBe(true);
  });

  it("a run that says ok with failing terms, or not ok with none, or names an unknown term, is refused", () => {
    expect(() =>
      parseReconciliationRun({ ...BASE, ok: true, failingTerms: ["GRANTS"], totals: {} }),
    ).toThrow();
    expect(() => parseReconciliationRun({ ...BASE, ok: false, failingTerms: [], totals: {} })).toThrow();
    expect(() =>
      parseReconciliationRun({ ...BASE, ok: false, failingTerms: ["NOPE"], totals: {} }),
    ).toThrow();
  });

  it("property: any non-empty subset of the known terms makes a not-ok run whose names round-trip", () => {
    const names = RECONCILIATION_TERMS.map((t) => t.name);
    fc.assert(
      fc.property(fc.subarray(names, { minLength: 1 }), (failing) => {
        const run = parseReconciliationRun({ ...BASE, ok: false, failingTerms: failing, totals: {} });
        expect(run.failingTerms).toEqual(failing as ReconciliationTerm[]);
      }),
    );
  });

  it("an odd row in the history is skipped and counted, the others are kept", () => {
    const good = { ...BASE, ok: true, failingTerms: [], totals: {} };
    const odd = { ...BASE, ok: false, failingTerms: ["FROM_THE_FUTURE"], totals: {} };
    const { runs, unreadable } = parseReconciliationRuns([good, odd, { nonsense: 1 }, good]);
    expect(runs).toHaveLength(2);
    expect(unreadable).toBe(2);
  });
});

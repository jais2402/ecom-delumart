import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bannerText, type ReconciliationRunItem, runSummary, totalRows } from "./reconciliation";

const run = (over: Partial<ReconciliationRunItem> = {}): ReconciliationRunItem => ({
  id: "0192f1c0-0000-7000-8000-000000000001",
  ranAt: "2026-11-28T03:00:00.000Z",
  ok: true,
  failingTerms: [],
  switchedOff: false,
  totals: { mintedPaise: "1000000", walletsPaise: "600000", sunkPaise: "400000", unbalancedJournals: 0 },
  ...over,
});

describe("US-58, R16: the console's Reconciliation page", () => {
  it("a balanced run says so; a failing one names every identity in plain words", () => {
    expect(runSummary(run())).toBe("Balanced");
    const text = runSummary(run({ ok: false, failingTerms: ["MEMBERSHIP_PRICES", "GRANTS"] }));
    expect(text).toContain("Membership sink equals the prices on the membership records");
    expect(text).toContain("Starting and relief grants minted equal the grant records");
  });

  it("an unknown term is never echoed", () => {
    const text = runSummary(run({ ok: false, failingTerms: ["<img src=x>" as never] }));
    expect(text).not.toContain("<img");
  });

  it("invariant 1: money totals are exact whole paise through bigint, counts are plain numbers", () => {
    const rows = totalRows(run());
    expect(rows.find((r) => r.key === "mintedPaise")?.text).toBe("₹10,000");
    expect(rows.find((r) => r.key === "unbalancedJournals")?.text).toBe("0");
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 18n }), (n) => {
        const r = totalRows(run({ totals: { mintedPaise: n.toString() } }));
        expect(r.find((x) => x.key === "mintedPaise")?.text.startsWith("₹")).toBe(true);
      }),
    );
  });

  it("a total this screen does not know is not listed", () => {
    expect(totalRows(run({ totals: { somethingNew: "5" } }))).toEqual([]);
  });

  it("the banner appears only when purchases are off because of a reconciliation run", () => {
    expect(bannerText({ enabled: true, updatedAt: null, offByReconciliation: false })).toBeNull();
    expect(
      bannerText({ enabled: false, updatedAt: "2026-11-28T03:00:00Z", offByReconciliation: false }),
    ).toBeNull();
    expect(
      bannerText({ enabled: false, updatedAt: "2026-11-28T03:00:00Z", offByReconciliation: true }),
    ).toMatch(/switched off because the daily reconciliation found a mismatch/i);
  });
});

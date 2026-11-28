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

describe("US-58: what the Reconciliation page says about the real interval and a silent job", () => {
  it("durations are in the words a person uses", async () => {
    const { durationText } = await import("./reconciliation");
    expect(durationText(3600)).toBe("an hour");
    expect(durationText(7200)).toBe("2 hours");
    expect(durationText(86_400)).toBe("a day");
    expect(durationText(90_000)).toBe("25 hours");
    expect(durationText(1800)).toBe("30 minutes");
    expect(durationText(45)).toBe("45 seconds");
    expect(durationText(-1)).toBe("an unknown time");
  });

  it("the frequency sentence carries the configured interval, and says every run when it is zero", async () => {
    const { frequencyText } = await import("./reconciliation");
    expect(frequencyText(3600)).toContain("within an hour");
    expect(frequencyText(7200)).toContain("within 2 hours");
    expect(frequencyText(0)).toBe("The books are checked every time the jobs run.");
  });

  it("a clean newest run older than the threshold is stale; a mismatch, a fresh run and no run are not", async () => {
    const { isStale } = await import("./reconciliation");
    const t = Date.parse("2026-11-28T12:00:00Z");
    const run = (ranAt: string, ok = true): ReconciliationRunItem => ({
      id: "x",
      ranAt,
      ok,
      failingTerms: ok ? [] : ["GRANTS"],
      switchedOff: false,
      totals: {},
    });
    expect(isStale(run("2026-11-27T10:00:00Z"), 90_000, t)).toBe(true);
    expect(isStale(run("2026-11-28T11:00:00Z"), 90_000, t)).toBe(false);
    expect(isStale(run("2026-11-20T11:00:00Z", false), 90_000, t)).toBe(false);
    expect(isStale(undefined, 90_000, t)).toBe(false);
  });
});

describe("US-58: the console banner for a reconciliation that has gone quiet", () => {
  it("shows only for a stale status, names the last run, and says nothing otherwise", async () => {
    const { staleBannerText } = await import("./reconciliation");
    expect(staleBannerText({ status: "stale", lastRunAt: "2026-11-26T03:00:00Z" })).toMatch(
      /has not run since .*Nothing is checking the books/,
    );
    expect(staleBannerText({ status: "stale", lastRunAt: null })).toMatch(
      /has not run since it was installed/,
    );
    // it points at the cron job and the settings that make it run (never the variable names: browser code may not carry them)
    expect(staleBannerText({ status: "stale", lastRunAt: null })).not.toMatch(/CRON_SECRET|JOBS_SIGNING_KEY/);
    expect(staleBannerText({ status: "stale", lastRunAt: null })).toMatch(
      /\/api\/cron\/reconcile.*cron secret/,
    );
    for (const status of ["ok", "mismatch", "never"] as const)
      expect(staleBannerText({ status, lastRunAt: null }), status).toBeNull();
    expect(staleBannerText(undefined)).toBeNull();
  });
});

describe("US-58: the purchases-off banner says why", () => {
  it("a failing reconciliation is worded differently from a mismatch", async () => {
    const { bannerText } = await import("./reconciliation");
    const off = { enabled: false, updatedAt: "2026-11-28T03:00:00Z", offByReconciliation: true };
    expect(bannerText({ ...off, offReason: "RUN_FAILED" })).toMatch(
      /failed several runs in a row.*could not check the books/,
    );
    expect(bannerText({ ...off, offReason: "MISMATCH" })).toMatch(/found a mismatch/);
    expect(bannerText({ ...off, offReason: null })).toMatch(/found a mismatch/);
  });
});

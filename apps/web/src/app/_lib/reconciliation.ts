/**
 * The console's Reconciliation page (PRD R16 data operations; migrations 0130 and 0131): types of the admin answer and
 * the small pure helpers around it. Money totals are decimal strings of paise parsed with BigInt (invariant 1); the
 * failing identities are shown by name in the plain words of @delulu/core, and a name the list does not know is never
 * echoed.
 */
import { formatInrExact, parsePaise, reconciliationTermLabel } from "@delulu/core";
import { formatWhen } from "./admin-actions";

export interface PurchasesSwitchItem {
  enabled: boolean;
  updatedAt: string | null;
  offByReconciliation: boolean;
  /** Why: the books did not balance, or the reconciliation itself kept failing. Absent in an older answer. */
  offReason?: "MISMATCH" | "RUN_FAILED" | null;
}

export interface ReconciliationRunItem {
  id: string;
  ranAt: string;
  ok: boolean;
  failingTerms: string[];
  switchedOff: boolean;
  totals: Record<string, string | number>;
}

export interface ReconciliationResponse {
  purchases: PurchasesSwitchItem;
  runs: ReconciliationRunItem[];
  /** A clean check is repeated at most this often (seconds); the same mismatch is recorded at most this often. */
  intervalSeconds: number;
  /** The newest run is called stale after this long. */
  staleSeconds: number;
  /** Rows of the history this build could not read. */
  unreadable: number;
}

/** One line per failing identity, or "Balanced". */
export function runSummary(run: ReconciliationRunItem): string {
  if (run.ok) return "Balanced";
  return run.failingTerms.map((t) => reconciliationTermLabel(t)).join("; ");
}

/** The totals this page shows, in this order, with plain labels. Anything else a run carries is not listed. */
const TOTALS: readonly { key: string; label: string; money: boolean }[] = [
  { key: "mintedPaise", label: "Minted", money: true },
  { key: "walletsPaise", label: "In wallets", money: true },
  { key: "sunkPaise", label: "Sent to the sink", money: true },
  { key: "marketplaceFeesPaise", label: "Marketplace fees", money: true },
  { key: "deliveryFeesPaise", label: "Delivery fees", money: true },
  { key: "platformMintPaise", label: "Platform coupon money minted", money: true },
  { key: "membershipPricesPaise", label: "Membership prices", money: true },
  { key: "unbalancedJournals", label: "Journals that do not add up", money: false },
  { key: "walletMismatches", label: "Wallets that differ from their postings", money: false },
  { key: "stockMismatches", label: "Stock counts that differ from their units", money: false },
  { key: "paymentsWithoutOneOutcome", label: "Payments without exactly one outcome", money: false },
];

export function totalRows(run: ReconciliationRunItem): { key: string; label: string; text: string }[] {
  const rows: { key: string; label: string; text: string }[] = [];
  for (const t of TOTALS) {
    const v = run.totals[t.key];
    if (v === undefined) continue;
    let text: string;
    if (t.money) {
      if (typeof v !== "string" || !/^-?\d{1,24}$/.test(v)) continue;
      text = formatInrExact(parsePaise(v));
    } else {
      text = String(v);
    }
    rows.push({ key: t.key, label: t.label, text });
  }
  return rows;
}

/** The banner while purchases are off because of a reconciliation run; null otherwise. */
export function bannerText(purchases: PurchasesSwitchItem | undefined): string | null {
  if (!purchases || purchases.enabled || !purchases.offByReconciliation) return null;
  const since = purchases.updatedAt ? ` (${formatWhen(purchases.updatedAt)})` : "";
  if (purchases.offReason === "RUN_FAILED") {
    return `Purchases are switched off because the daily reconciliation failed several runs in a row${since} and could not check the books. Find out why it fails (the Vercel log of /api/cron/reconcile, the database), then turn purchases back on on the Reconciliation page.`;
  }
  return `Purchases are switched off because the daily reconciliation found a mismatch${since}. The Reconciliation page says which identity broke. Repair the books, then turn purchases back on there.`;
}

/** Where the newest reconciliation run stands, as GET /api/v1/admin/status answers it (0133). */
export interface ReconciliationStanding {
  status: "ok" | "mismatch" | "stale" | "never";
  lastRunAt: string | null;
}

/** The banner when the daily reconciliation has gone quiet; null otherwise. */
export function staleBannerText(r: ReconciliationStanding | undefined): string | null {
  if (r?.status !== "stale") return null;
  const since = r.lastRunAt ? ` since ${formatWhen(r.lastRunAt)}` : " since it was installed";
  return `The daily reconciliation has not run${since}. Nothing is checking the books until it does: check that the cron job /api/cron/reconcile is scheduled in Vercel (apps/web/vercel.json) and that the cron secret and the jobs signing key are set in its environment (the build refuses to put the variable names into browser code, so they are named in docs/deploy-runbook.md).`;
}

/** "an hour", "30 minutes", "a day": a whole number of seconds in the words a person would use. */
export function durationText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "an unknown time";
  if (seconds === 0) return "no time";
  if (seconds % 86_400 === 0) return seconds === 86_400 ? "a day" : `${seconds / 86_400} days`;
  if (seconds % 3_600 === 0) return seconds === 3_600 ? "an hour" : `${seconds / 3_600} hours`;
  if (seconds % 60 === 0) return seconds === 60 ? "a minute" : `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

/** What the page says about how often the books are checked, from the interval the database really uses. */
export function frequencyText(intervalSeconds: number): string {
  return intervalSeconds === 0
    ? "The books are checked every time the jobs run."
    : `The books are checked every time the jobs run (at least once a day), but a clean check is not repeated within ${durationText(intervalSeconds)}; after a mismatch every run checks again, and the same mismatch is recorded at most once in that time.`;
}

/** True when the newest run is older than the stale threshold (a job that stopped running). */
export function isStale(
  latest: ReconciliationRunItem | undefined,
  staleSeconds: number,
  nowMs: number,
): boolean {
  if (!latest || latest.ok === false) return false;
  const t = Date.parse(latest.ranAt);
  return Number.isFinite(t) && nowMs - t > staleSeconds * 1000;
}

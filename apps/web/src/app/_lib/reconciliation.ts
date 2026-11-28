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
  return `Purchases are switched off because the daily reconciliation found a mismatch${since}. Check the identities below, repair the books, then turn purchases back on.`;
}

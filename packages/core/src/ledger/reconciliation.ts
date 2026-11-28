/**
 * The daily reconciliation (execution plan step 10; PRD R16 data operations, R9 "reconciliation identity gaining
 * platform-mint, delivery and membership terms"). The database judges the books in core.reconciliation_step()
 * (migration 0130) and stores one append-only run record; this module holds the stable names of the terms it
 * reports, their plain wording for the console, and the parsing of a stored run. Pure. Money is bigint paise; the
 * database answers decimal strings.
 */
import { DomainError } from "../errors/index";

/**
 * Every identity the run checks, by the name the database stores in `failing_terms`. The order is the order the
 * console lists them. `core.reconciliation_term_names()` (migration 0130) holds exactly these names; a database
 * test compares the two.
 */
export const RECONCILIATION_TERMS = [
  { name: "JOURNALS_BALANCED", label: "Every journal's postings add up to zero" },
  { name: "WALLETS_MATCH_POSTINGS", label: "Every wallet equals the sum of its account's postings" },
  {
    name: "LEDGER_CONSERVED",
    label: "Everything minted equals what sits in wallets plus what went to the sink",
  },
  {
    name: "PURCHASE_SINK",
    label: "Purchase sink equals marketplace fees plus delivery fees plus seed proceeds",
  },
  {
    name: "PLATFORM_MINT",
    label:
      "Platform coupon money minted equals the orders' discounts, the redemptions and the campaigns' spend",
  },
  { name: "MEMBERSHIP_PRICES", label: "Membership sink equals the prices on the membership records" },
  { name: "GRANTS", label: "Starting and relief grants minted equal the grant records" },
  {
    name: "COMPANY_REGISTRATION_RECORDS",
    label: "Company registration sink and sponsorship mint equal the registration records",
  },
  {
    name: "UNBACKED_EVENTS",
    label:
      "Every journal that mints or sinks money, or compensates, reverses or retires, has its record or an audit row",
  },
  {
    name: "JOURNALS_HAVE_ONE_RECORD",
    label: "Every grant, membership, registration and purchase journal has exactly one backing record",
  },
  {
    name: "JOURNAL_LEGS_MATCH_RECORDS",
    label:
      "The people paid or charged in those journals are exactly the record's person, for the record's amount",
  },
  { name: "PURCHASE_JOURNALS_HAVE_ORDERS", label: "Every purchase journal belongs to an order" },
  {
    name: "ORDERS_MATCH_POSTINGS",
    label:
      "Each order's buyer debit equals its total and each seller's credit equals its net, to that seller",
  },
  {
    name: "ORDER_ARITHMETIC",
    label:
      "Each order's total, seller net and list price follow from their parts (discounts, fee, delivery, lines)",
  },
  {
    name: "ORDER_PRICING",
    label:
      "Each order line's price and fee follow the product price and the fee rule, and the discounts match their coupon redemptions",
  },
  { name: "STOCK_MATCHES_UNITS", label: "Stock counts equal the units that are available" },
  {
    name: "EDITION_SUPPLY",
    label: "An exclusive edition's supply equals its available, issued, retired and revoked units",
  },
  {
    name: "ISSUED_UNITS_MATCH_ORDERS",
    label: "Every issued unit is on an order line with an ownership, and every ordered unit is issued",
  },
  {
    name: "ONE_OUTCOME_PER_PAYMENT",
    label: "Every successful payment has exactly one order, registration or membership",
  },
  {
    name: "ONE_JOURNAL_PER_PAYMENT",
    label: "Every successful payment has exactly one journal of the right kind",
  },
  {
    name: "RUN_FAILED",
    label: "The reconciliation itself failed several runs in a row and could not check the books",
  },
  { name: "UNEXPLAINED", label: "The supply identity failed on a term this list does not name" },
] as const;

export type ReconciliationTerm = (typeof RECONCILIATION_TERMS)[number]["name"];

const BY_NAME: ReadonlyMap<string, string> = new Map(RECONCILIATION_TERMS.map((t) => [t.name, t.label]));

/** The plain wording of a term; an unknown name is never echoed. */
export function reconciliationTermLabel(name: string): string {
  return BY_NAME.get(name) ?? "An identity term this screen does not know";
}

export function isReconciliationTerm(name: unknown): name is ReconciliationTerm {
  return typeof name === "string" && BY_NAME.has(name);
}

export interface ReconciliationRun {
  id: string;
  ranAt: string;
  ok: boolean;
  /** Names of the identities that failed; empty exactly when ok. */
  failingTerms: ReconciliationTerm[];
  /** This run is the one that turned the purchases switch off. */
  switchedOff: boolean;
  /** The totals the run saw: whole-paise strings become bigint, counts stay numbers; nested event maps are dropped. */
  totals: Record<string, bigint | number>;
}

/** A stored run as the database answers it. Throws VALIDATION_FAILED when the record contradicts itself. */
export function parseReconciliationRun(raw: Record<string, unknown>): ReconciliationRun {
  const failing = raw.failingTerms;
  if (typeof raw.id !== "string" || typeof raw.ranAt !== "string" || typeof raw.ok !== "boolean") {
    throw new DomainError("VALIDATION_FAILED", "a reconciliation run needs an id, a time and a status");
  }
  if (!Array.isArray(failing) || !failing.every(isReconciliationTerm)) {
    throw new DomainError("VALIDATION_FAILED", "a reconciliation run names only known terms");
  }
  if (raw.ok !== (failing.length === 0)) {
    throw new DomainError("VALIDATION_FAILED", "a reconciliation run is ok exactly when no term failed");
  }
  const totals: Record<string, bigint | number> = {};
  const t = raw.totals;
  if (t !== null && typeof t === "object" && !Array.isArray(t)) {
    for (const [k, v] of Object.entries(t as Record<string, unknown>)) {
      if (typeof v === "string" && /^-?[0-9]{1,24}$/.test(v)) totals[k] = BigInt(v);
      else if (typeof v === "number" && Number.isSafeInteger(v)) totals[k] = v;
    }
  }
  return {
    id: raw.id,
    ranAt: raw.ranAt,
    ok: raw.ok,
    failingTerms: failing,
    switchedOff: raw.switchedOff === true,
    totals,
  };
}

/**
 * The runs of a stored history, each parsed on its own: a row that cannot be read is skipped and counted instead of
 * blanking the whole page.
 */
export function parseReconciliationRuns(rows: readonly Record<string, unknown>[]): {
  runs: ReconciliationRun[];
  unreadable: number;
} {
  const runs: ReconciliationRun[] = [];
  let unreadable = 0;
  for (const row of rows) {
    try {
      runs.push(parseReconciliationRun(row));
    } catch {
      unreadable += 1;
    }
  }
  return { runs, unreadable };
}

/**
 * The supply identity of the ledger (PRD §7.4 as amended by R6.6 and R9). Pure. The database computes the terms in
 * ledger.reconciliation_identity() (migration 0111) from the postings, the orders, the redemptions and the campaigns;
 * this module holds the same arithmetic so the daily reconciliation job, the console and the tests judge them the
 * same way. Money is bigint paise; the database answers decimal strings.
 *
 * The identity: everything minted (starting and relief grants, compensations, formation sponsorships and, new,
 * platform coupons) equals what sits in wallets plus what went to SINK (marketplace fees, delivery fees, seed
 * proceeds, memberships, company registrations). Three more terms must agree: purchase SINK = fees + delivery + seed
 * proceeds, and MINT in purchases = the orders' platform discounts = the platform redemptions = what the campaigns
 * record as spent. Two more: SINK from memberships = the prices on the membership records, and MINT of starting and
 * relief grants = the grant records. A membership and a delivery fee are SINK, never sales; a platform coupon is the only MINT inside a
 * purchase.
 */
import { DomainError } from "../errors/index";

export interface SupplyTerms {
  mintedPaise: bigint;
  mintedByEvent: Readonly<Record<string, bigint>>;
  sunkPaise: bigint;
  sunkByEvent: Readonly<Record<string, bigint>>;
  walletsPaise: bigint;
  marketplaceFeesPaise: bigint;
  deliveryFeesPaise: bigint;
  seedProceedsPaise: bigint;
  platformMintPaise: bigint;
  platformDiscountOrdersPaise: bigint;
  platformDiscountRedemptionsPaise: bigint;
  campaignSpentPaise: bigint;
  /** The sum of the membership records' prices (core.membership.price_paise). */
  membershipPricesPaise: bigint;
  /** The sums of the STARTER and RELIEF grant records (ledger.grant_record). */
  starterGrantsPaise: bigint;
  reliefGrantsPaise: bigint;
}

export interface SupplyCheck {
  /** minted = wallets + sunk. */
  conserved: boolean;
  /** Purchase SINK = marketplace fees + delivery fees + seed proceeds. */
  purchaseSinkExplained: boolean;
  /** MINT in purchases = orders' platform discounts = platform redemptions = campaigns' spent. */
  platformMintExplained: boolean;
  /** SINK from MEMBERSHIP journals = the prices recorded on the membership rows. */
  membershipExplained: boolean;
  /** MINT of STARTER_GRANT and RELIEF_GRANT journals = the sums of the grant records. */
  grantsExplained: boolean;
  /** Minted less (wallets + sunk): zero when conserved. */
  unexplainedPaise: bigint;
  ok: boolean;
}

const sum = (r: Readonly<Record<string, bigint>>): bigint => Object.values(r).reduce((a, b) => a + b, 0n);

export function checkSupplyIdentity(t: SupplyTerms): SupplyCheck {
  const conserved =
    t.mintedPaise === t.walletsPaise + t.sunkPaise &&
    t.mintedPaise === sum(t.mintedByEvent) &&
    t.sunkPaise === sum(t.sunkByEvent);
  const purchaseSink = t.sunkByEvent.PURCHASE ?? 0n;
  const purchaseSinkExplained =
    purchaseSink === t.marketplaceFeesPaise + t.deliveryFeesPaise + t.seedProceedsPaise;
  const purchaseMint = t.mintedByEvent.PURCHASE ?? 0n;
  const platformMintExplained =
    purchaseMint === t.platformMintPaise &&
    t.platformMintPaise === t.platformDiscountOrdersPaise &&
    t.platformDiscountOrdersPaise === t.platformDiscountRedemptionsPaise &&
    t.platformDiscountRedemptionsPaise === t.campaignSpentPaise;
  const membershipExplained = (t.sunkByEvent.MEMBERSHIP ?? 0n) === t.membershipPricesPaise;
  const grantsExplained =
    (t.mintedByEvent.STARTER_GRANT ?? 0n) === t.starterGrantsPaise &&
    (t.mintedByEvent.RELIEF_GRANT ?? 0n) === t.reliefGrantsPaise;
  return {
    conserved,
    purchaseSinkExplained,
    platformMintExplained,
    membershipExplained,
    grantsExplained,
    unexplainedPaise: t.mintedPaise - (t.walletsPaise + t.sunkPaise),
    ok: conserved && purchaseSinkExplained && platformMintExplained && membershipExplained && grantsExplained,
  };
}

function whole(v: unknown, field: string): bigint {
  if (typeof v !== "string" || !/^-?[0-9]{1,24}$/.test(v)) {
    throw new DomainError("VALIDATION_FAILED", "a supply term is whole paise written as a string", { field });
  }
  return BigInt(v);
}

function eventTerms(v: unknown, field: string): Record<string, bigint> {
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new DomainError("VALIDATION_FAILED", "supply terms by event are an object", { field });
  }
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, whole(x, `${field}.${k}`)]),
  );
}

/** The jsonb ledger.reconciliation_identity() returns, as bigint terms. Throws on anything but whole-number strings. */
export function parseSupplyTerms(raw: Record<string, unknown>): SupplyTerms {
  const w = (k: string): bigint => whole(raw[k] ?? "0", k);
  return {
    mintedPaise: w("mintedPaise"),
    mintedByEvent: eventTerms(raw.mintedByEvent ?? {}, "mintedByEvent"),
    sunkPaise: w("sunkPaise"),
    sunkByEvent: eventTerms(raw.sunkByEvent ?? {}, "sunkByEvent"),
    walletsPaise: w("walletsPaise"),
    marketplaceFeesPaise: w("marketplaceFeesPaise"),
    deliveryFeesPaise: w("deliveryFeesPaise"),
    seedProceedsPaise: w("seedProceedsPaise"),
    platformMintPaise: w("platformMintPaise"),
    platformDiscountOrdersPaise: w("platformDiscountOrdersPaise"),
    platformDiscountRedemptionsPaise: w("platformDiscountRedemptionsPaise"),
    campaignSpentPaise: w("campaignSpentPaise"),
    membershipPricesPaise: w("membershipPricesPaise"),
    starterGrantsPaise: w("starterGrantsPaise"),
    reliefGrantsPaise: w("reliefGrantsPaise"),
  };
}

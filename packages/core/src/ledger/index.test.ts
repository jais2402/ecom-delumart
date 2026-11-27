import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { checkSupplyIdentity, parseSupplyTerms, type SupplyTerms } from "./index";

/** A consistent set of terms built from independent amounts (the way the ledger would produce them). */
function consistent(a: {
  starter: bigint;
  relief: bigint;
  sponsorship: bigint;
  platformMint: bigint;
  fees: bigint;
  delivery: bigint;
  seed: bigint;
  membership: bigint;
  registration: bigint;
}): SupplyTerms {
  const minted = a.starter + a.relief + a.sponsorship + a.platformMint;
  const sunk = a.fees + a.delivery + a.seed + a.membership + a.registration;
  return {
    mintedPaise: minted,
    mintedByEvent: {
      STARTER_GRANT: a.starter,
      RELIEF_GRANT: a.relief,
      COMPANY_REGISTRATION: a.sponsorship,
      PURCHASE: a.platformMint,
    },
    sunkPaise: sunk,
    sunkByEvent: {
      PURCHASE: a.fees + a.delivery + a.seed,
      MEMBERSHIP: a.membership,
      COMPANY_REGISTRATION: a.registration,
    },
    walletsPaise: minted - sunk,
    marketplaceFeesPaise: a.fees,
    deliveryFeesPaise: a.delivery,
    seedProceedsPaise: a.seed,
    platformMintPaise: a.platformMint,
    platformDiscountOrdersPaise: a.platformMint,
    platformDiscountRedemptionsPaise: a.platformMint,
    campaignSpentPaise: a.platformMint,
    membershipPricesPaise: a.membership,
    starterGrantsPaise: a.starter,
    reliefGrantsPaise: a.relief,
  };
}

const money = fc.bigInt({ min: 0n, max: 10n ** 12n });

describe("§7.4 reconciliation identity with the platform-mint, delivery-fee and membership terms (R6.6, R9)", () => {
  it("the PRD's worked examples reconcile: ₹10 lakh platform coupon with free delivery, a ₹2 lakh membership", () => {
    const lakh = 10_000_000n;
    const t = consistent({
      starter: 1000n * lakh,
      relief: 0n,
      sponsorship: 0n,
      platformMint: 10n * lakh,
      fees: 10n * lakh, // 5% of a ₹2 crore item
      delivery: 0n, // free for a Plus member
      seed: 0n,
      membership: 2n * lakh,
      registration: 0n,
    });
    expect(checkSupplyIdentity(t)).toMatchObject({ ok: true, conserved: true });
  });

  it("property: terms built from independent amounts always satisfy the identity", () => {
    fc.assert(
      fc.property(
        fc.record({
          starter: money,
          relief: money,
          sponsorship: money,
          platformMint: money,
          fees: money,
          delivery: money,
          seed: money,
          membership: money,
          registration: money,
        }),
        (a) => {
          const total = a.fees + a.delivery + a.seed + a.membership + a.registration;
          const minted = a.starter + a.relief + a.sponsorship + a.platformMint;
          fc.pre(total <= minted);
          expect(checkSupplyIdentity(consistent(a)).ok).toBe(true);
        },
      ),
    );
  });

  it("a wallet balance that does not follow the postings breaks conservation", () => {
    const t = consistent({
      starter: 100n,
      relief: 0n,
      sponsorship: 0n,
      platformMint: 0n,
      fees: 5n,
      delivery: 0n,
      seed: 0n,
      membership: 0n,
      registration: 0n,
    });
    expect(checkSupplyIdentity({ ...t, walletsPaise: t.walletsPaise + 1n })).toMatchObject({
      ok: false,
      conserved: false,
    });
  });

  it("MINT in purchases that the orders' discounts do not explain is a finding", () => {
    const t = consistent({
      starter: 100n,
      relief: 0n,
      sponsorship: 0n,
      platformMint: 10n,
      fees: 0n,
      delivery: 0n,
      seed: 0n,
      membership: 0n,
      registration: 0n,
    });
    expect(checkSupplyIdentity({ ...t, platformDiscountOrdersPaise: 9n })).toMatchObject({
      ok: false,
      platformMintExplained: false,
    });
    expect(checkSupplyIdentity({ ...t, campaignSpentPaise: 11n })).toMatchObject({
      ok: false,
      platformMintExplained: false,
    });
  });

  it("purchase SINK that fees, delivery and seed proceeds do not explain is a finding", () => {
    const t = consistent({
      starter: 100n,
      relief: 0n,
      sponsorship: 0n,
      platformMint: 0n,
      fees: 5n,
      delivery: 1n,
      seed: 0n,
      membership: 0n,
      registration: 0n,
    });
    expect(checkSupplyIdentity({ ...t, deliveryFeesPaise: 0n })).toMatchObject({
      ok: false,
      purchaseSinkExplained: false,
    });
  });

  it("R5.5: SINK from memberships must equal the prices of the membership records; a mis-sized record is a finding", () => {
    const t = consistent({
      starter: 100n,
      relief: 0n,
      sponsorship: 0n,
      platformMint: 0n,
      fees: 0n,
      delivery: 0n,
      seed: 0n,
      membership: 20n,
      registration: 0n,
    });
    expect(checkSupplyIdentity(t)).toMatchObject({ ok: true, membershipExplained: true });
    expect(checkSupplyIdentity({ ...t, membershipPricesPaise: 19n })).toMatchObject({
      ok: false,
      membershipExplained: false,
    });
    expect(checkSupplyIdentity({ ...t, membershipPricesPaise: 0n }).ok).toBe(false);
  });

  it("R6.6: starting and relief MINT must equal the grant records; a mis-sized grant record is a finding", () => {
    const t = consistent({
      starter: 100n,
      relief: 7n,
      sponsorship: 0n,
      platformMint: 0n,
      fees: 0n,
      delivery: 0n,
      seed: 0n,
      membership: 0n,
      registration: 0n,
    });
    expect(checkSupplyIdentity(t)).toMatchObject({ ok: true, grantsExplained: true });
    expect(checkSupplyIdentity({ ...t, starterGrantsPaise: 99n })).toMatchObject({
      ok: false,
      grantsExplained: false,
    });
    expect(checkSupplyIdentity({ ...t, reliefGrantsPaise: 8n })).toMatchObject({
      ok: false,
      grantsExplained: false,
    });
  });

  it("property: moving any one of the three grant or membership records off its journal total always breaks the identity", () => {
    fc.assert(
      fc.property(
        fc.record({ starter: money, relief: money, membership: money }),
        fc.integer({ min: 0, max: 2 }),
        fc.bigInt({ min: 1n, max: 10n ** 6n }),
        (a, which, delta) => {
          const t = consistent({
            ...a,
            sponsorship: 0n,
            platformMint: 0n,
            fees: 0n,
            delivery: 0n,
            seed: 0n,
            registration: 0n,
          });
          const broken: SupplyTerms =
            which === 0
              ? { ...t, starterGrantsPaise: t.starterGrantsPaise + delta }
              : which === 1
                ? { ...t, reliefGrantsPaise: t.reliefGrantsPaise + delta }
                : { ...t, membershipPricesPaise: t.membershipPricesPaise + delta };
          expect(checkSupplyIdentity(t).ok).toBe(true);
          expect(checkSupplyIdentity(broken).ok).toBe(false);
        },
      ),
    );
  });

  it("parses the database's answer (decimal strings) and rejects anything that is not a whole number", () => {
    const parsed = parseSupplyTerms({
      mintedPaise: "100",
      mintedByEvent: { STARTER_GRANT: "100" },
      sunkPaise: "5",
      sunkByEvent: { PURCHASE: "5" },
      walletsPaise: "95",
      marketplaceFeesPaise: "5",
      deliveryFeesPaise: "0",
      seedProceedsPaise: "0",
      platformMintPaise: "0",
      platformDiscountOrdersPaise: "0",
      platformDiscountRedemptionsPaise: "0",
      campaignSpentPaise: "0",
      membershipPricesPaise: "0",
      starterGrantsPaise: "100",
      reliefGrantsPaise: "0",
    });
    expect(parsed.mintedPaise).toBe(100n);
    expect(checkSupplyIdentity(parsed).ok).toBe(true);
    expect(() => parseSupplyTerms({ mintedPaise: "1.5" })).toThrow();
    expect(() => parseSupplyTerms({ mintedPaise: 1 })).toThrow();
  });
});

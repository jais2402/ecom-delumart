"use client";

import { formatInrCompact, STARTING_GRANT_PAISE } from "@delulu/core";
import {
  Alert,
  ArrowRightIcon,
  Badge,
  Button,
  FictionLabel,
  Icon,
  Price,
  PriceBar,
  StockBadge,
  Text,
} from "@delulu/ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { trackClient } from "../_lib/analytics";
import { ApiError, api, describeError, newIdempotencyKey, type ProductResponse } from "../_lib/api";
import { shareOfStartingBalance } from "../_lib/balance-share";
import { useBlockedSellerKeys } from "../_lib/blocks-store";
import { checkoutSellerId, isLow, leftCount, stockStateOf, storeNameOf } from "../_lib/catalog";
import { saveCheckoutContext } from "../_lib/checkout-context";
import { parsePaise, parsePaiseOrNull } from "../_lib/money";
import type { CompanyView } from "../_lib/selling";
import { nextOnboardingPath, useSession } from "../_lib/session-store";
import { requestQuote } from "../_lib/start-checkout";
import { AddToCartButton } from "./AddToCartButton";

interface Overlay {
  owned: string[];
  balancePaise: string | null;
}

/**
 * The purchase bar of a public product page: the price, "Add to cart" and "Buy now" in the dark
 * price bar (fixed above the tab bar on phones), with the notes that belong to it beneath. The
 * page itself is static; "owned" and the person's balance arrive here, in the browser, from
 * /api/v1/me/overlay.
 */
export function BuyPanel({ product }: { product: ProductResponse }) {
  const router = useRouter();
  const session = useSession();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [ownListing, setOwnListing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intentKey = useRef<string | null>(null);
  const signedIn = session.status === "signedIn";
  const blockedKeys = useBlockedSellerKeys();
  const shopBlocked = product.sellerKey !== undefined && blockedKeys.has(product.sellerKey);

  useEffect(() => {
    if (!signedIn) {
      setOverlay(null);
      return;
    }
    let cancelled = false;
    api<Overlay>(`/api/v1/me/overlay?productIds=${product.id}`)
      .then((data) => {
        if (!cancelled) setOverlay(data);
      })
      .catch(() => {
        // the overlay is a convenience; buying still checks everything on the server
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, product.id]);

  // Is this the signed-in person's own listing? Their shop id is the product's seller key.
  useEffect(() => {
    if (!signedIn || !product.sellerKey || product.sellerKey === "SEED") {
      setOwnListing(false);
      return;
    }
    let cancelled = false;
    api<{ company: CompanyView | null }>("/api/v1/company")
      .then((data) => {
        if (!cancelled) setOwnListing(data.company?.id === product.sellerKey);
      })
      .catch(() => {
        // the server refuses a self-purchase anyway
      });
    return () => {
      cancelled = true;
    };
  }, [signedIn, product.sellerKey]);

  const owned = overlay?.owned.includes(product.id) ?? false;
  const balance = parsePaiseOrNull(overlay?.balancePaise);
  const sellerId = checkoutSellerId(product);
  const unavailable = !product.available || shopBlocked;

  async function buyNow() {
    if (session.status !== "signedIn") {
      router.push(`/sign-in?next=${encodeURIComponent(`/p/${product.id}`)}`);
      return;
    }
    const next = nextOnboardingPath(session.onboarding, false);
    if (next !== "/account") {
      router.push(next);
      return;
    }
    if (sellerId === null) return;
    setPending(true);
    setError(null);
    // one key per click of Buy now; reused only if the same request is repeated after a transient failure
    intentKey.current ??= newIdempotencyKey();
    try {
      const quote = await requestQuote(product.id, sellerId, "STANDARD", intentKey.current);
      intentKey.current = null;
      trackClient("checkout_start", { itemCount: 1, totalPaise: quote.totalPaise }, "checkout");
      saveCheckoutContext(quote.id, {
        productId: product.id,
        productName: product.name,
        category: product.category,
        sellerId,
        sellerName: storeNameOf(product),
        quotes: { STANDARD: quote },
        speed: "STANDARD",
      });
      router.push(`/checkout/${quote.id}`);
    } catch (err) {
      if (!(err instanceof ApiError) || !err.retryable) intentKey.current = null;
      if (err instanceof ApiError && err.code === "AUTH_REQUIRED") {
        router.push(`/sign-in?next=${encodeURIComponent(`/p/${product.id}`)}`);
        return;
      }
      if (err instanceof ApiError && err.code === "ALREADY_OWNED") {
        setOverlay((o) => ({ owned: [product.id], balancePaise: o?.balancePaise ?? null }));
      }
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  }

  const price = parsePaise(product.pricePaise);
  const share = shareOfStartingBalance(price);
  const sale = product.referencePricePaise ? parsePaise(product.referencePricePaise) : null;
  const stock = stockStateOf(product);

  const priceNode = (
    <>
      <Price amountPaise={price} display="exact" className="text-fg-on-ink" />
      {sale !== null ? (
        <span className="flex items-baseline gap-2 text-base font-normal text-fg-on-ink-muted">
          <span>
            <span className="sr-only">Was </span>
            <Price
              amountPaise={sale}
              display="exact"
              className="font-normal text-fg-on-ink-muted line-through"
            />
          </span>
          <span className="text-sm">On sale</span>
        </span>
      ) : null}
    </>
  );
  const meta = (
    <>
      <StockBadge {...stock} />
      {product.edition && !unavailable && product.edition.supply - product.edition.issued <= 5 ? (
        <StockBadge state="low" count={leftCount(product) ?? 0} />
      ) : isLow(product) ? (
        <Badge tone="warning">Only a few left</Badge>
      ) : null}
    </>
  );
  const hasNotes =
    owned ||
    share !== "" ||
    (signedIn && balance !== null) ||
    shopBlocked ||
    (sellerId === null && !ownListing);
  const buttonLook = "min-w-0 flex-1 whitespace-nowrap md:flex-none";

  return (
    <>
      <PriceBar price={priceNode} meta={meta} notice={error ? <Alert tone="danger">{error}</Alert> : null}>
        {ownListing ? (
          <div className="flex flex-col items-start gap-2">
            <Text className="text-fg-on-ink">This is your listing.</Text>
            <Button asChild variant="secondary">
              <a href={`/studio/${product.id}`}>Manage it in the studio</a>
            </Button>
          </div>
        ) : owned ? (
          <>
            <Button disabled aria-describedby="owned-hint" className={buttonLook}>
              Already in your collection
            </Button>
            <AddToCartButton
              productId={product.id}
              name={product.name}
              available={!unavailable}
              owned={owned}
              size="md"
              className={buttonLook}
            />
          </>
        ) : (
          <>
            <AddToCartButton
              productId={product.id}
              name={product.name}
              available={!unavailable}
              owned={owned}
              appearance="filled"
              size="md"
              className={buttonLook}
            />
            <Button
              variant="ctaStrong"
              size="md"
              aria-label="Buy now"
              loading={pending || session.status === "loading"}
              disabled={unavailable || sellerId === null}
              onClick={() => void buyNow()}
              className={buttonLook}
            >
              Buy now
              <Icon icon={ArrowRightIcon} size={18} />
            </Button>
          </>
        )}
      </PriceBar>

      {hasNotes ? (
        <div className="flex flex-col gap-3 rounded-lg bg-surface p-4 md:p-5">
          {owned ? (
            <div className="flex flex-col gap-1">
              <Badge tone="success" className="self-start">
                You own this
              </Badge>
              <Text as="span" size="sm" muted id="owned-hint">
                Each product can be owned once.{" "}
                <a className="text-action underline" href="/account/collection">
                  See your collection
                </a>
              </Text>
            </div>
          ) : null}
          {share ? (
            <Text size="sm" muted>
              Equal to {share} of the {formatInrCompact(STARTING_GRANT_PAISE)} welcome balance.
            </Text>
          ) : null}
          {signedIn && balance !== null ? (
            <Text size="sm" muted>
              Your balance: <Price amountPaise={balance} display="exact" />{" "}
              <FictionLabel>fictional money</FictionLabel>
            </Text>
          ) : null}
          {shopBlocked ? (
            <Alert tone="info" title="You blocked this shop">
              You cannot buy from it while it is blocked. Unblock it from the menu below to buy again.
            </Alert>
          ) : null}
          {sellerId === null && !ownListing ? (
            <Alert tone="warning">Buying from creator shops is not open from this page yet.</Alert>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

"use client";

import { formatInrExact, looksLikeRealPaymentData, PAYMENT_SCENARIOS, parseDeluluPayId } from "@delulu/core";
import {
  Alert,
  AtSignIcon,
  BankChallenge,
  BankIcon,
  Button,
  CardIcon,
  CheckoutLayout,
  CheckoutSection,
  CheckoutSummary,
  CouponRow,
  DeliverySpeedCard,
  DestinationChoice,
  EmptyState,
  FictionLabel,
  FormField,
  Heading,
  Input,
  MapPinIcon,
  type OrderItem,
  PaymentMethodCard,
  Price,
  Select,
  SiteFooter,
  Spinner,
  Text,
  TruckIcon,
  UserIcon,
  WalletIcon,
} from "@delulu/ui";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { LoadingBlock } from "../../_components/LoadState";
import { DeluluPayStep } from "../../_components/payments/DeluluPayStep";
import { SessionHeader } from "../../_components/SessionHeader";
import { addAddressHref, FICTIONAL_SPOT } from "../../_lib/addresses";
import {
  type AddressesResponse,
  ApiError,
  api,
  describeError,
  newIdempotencyKey,
  type QuoteResponse,
  type ReceiptResponse,
  type Speed,
} from "../../_lib/api";
import { couponText } from "../../_lib/cart-pricing";
import { markCartChanged, refreshCart } from "../../_lib/cart-store";
import {
  type CheckoutContext,
  clearCheckoutContext,
  loadCheckoutContext,
  markJustPaid,
  saveCheckoutContext,
} from "../../_lib/checkout-context";
import { parsePaise } from "../../_lib/money";
import { formatWhen } from "../../_lib/orders";
import { methodLabel, type PaymentMethodsResponse, unavailableText } from "../../_lib/payments";
import { photoSrcOf } from "../../_lib/product-photos";
import { refreshSession } from "../../_lib/session-store";
import { SPEED_COPY } from "../../_lib/speeds";
import { requestQuote } from "../../_lib/start-checkout";
import { useApiGet } from "../../_lib/use-api";
import { useProducts } from "../../_lib/use-products";
import { useRequireAccount } from "../../_lib/use-require-account";

type Method = "CARD" | "DELULUPAY_ID" | "NET_BANKING" | "BALANCE";
type Phase = "idle" | "challenge" | "bank" | "processing";

interface Notice {
  tone: "danger" | "warning" | "info";
  title: string;
  text: string;
  link?: { href: string; label: string };
  action?: { label: string; run: () => void };
}

const METHOD_ICON = {
  CARD: CardIcon,
  DELULUPAY_ID: AtSignIcon,
  NET_BANKING: BankIcon,
  BALANCE: WalletIcon,
} as const;
const ALTERNATIVES: readonly Speed[] = ["EXPRESS", "ZAP"];

function sellerOf(quote: QuoteResponse, sellerId: string) {
  return quote.sellers.find((s) => s.sellerId === sellerId) ?? quote.sellers[0];
}

export function CheckoutFlow({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const { session, ok } = useRequireAccount();
  const [ctx, setCtx] = useState<CheckoutContext | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [method, setMethod] = useState<Method>("CARD");
  const [phase, setPhase] = useState<Phase>("idle");
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pinError, setPinError] = useState<string | undefined>();
  const [typedId, setTypedId] = useState<string | null>(null);
  const [idError, setIdError] = useState<string | undefined>();
  const [scenario, setScenario] = useState("");
  const offers = useApiGet<PaymentMethodsResponse>(ok ? "/api/v1/payment-methods" : null);
  const [unavailable, setUnavailable] = useState<ReadonlySet<Speed>>(new Set());
  const attemptId = useRef<string | null>(null);
  const payKey = useRef<string | null>(null);
  const working = useRef(false);
  // where validation and errors send the player's attention
  const paymentHeading = useRef<HTMLHeadingElement>(null);
  const idInput = useRef<HTMLInputElement>(null);
  const noticeBox = useRef<HTMLDivElement>(null);
  const [couponError, setCouponError] = useState<string | undefined>();
  const [couponBusy, setCouponBusy] = useState(false);
  const addresses = useApiGet<AddressesResponse>(ok ? "/api/v1/addresses" : null);
  // the photo and art of a single product; a cart checkout carries its items' pictures in the context
  const { products } = useProducts(ctx && !ctx.cart && ctx.productId ? [ctx.productId] : []);

  // the newest context, so a late answer (another speed's quote) never rolls back what the player chose meanwhile
  const ctxRef = useRef<CheckoutContext | null>(null);
  const update = useCallback(
    (next: CheckoutContext) => {
      ctxRef.current = next;
      setCtx(next);
      saveCheckoutContext(sessionId, next);
    },
    [sessionId],
  );

  useEffect(() => {
    const stored = loadCheckoutContext(sessionId);
    ctxRef.current = stored;
    setCtx(stored);
    setLoaded(true);
  }, [sessionId]);

  // Other delivery speeds are separate quotes. Ask for them once; a refusal means "not offered".
  const alternativesAsked = useRef(false);
  useEffect(() => {
    if (!ok || !ctx || ctx.cart || alternativesAsked.current) return;
    alternativesAsked.current = true;
    const current = ctx;
    void (async () => {
      for (const speed of ALTERNATIVES) {
        if (current.quotes[speed]) continue;
        try {
          const quote = await requestQuote(
            current.productId,
            current.sellerId,
            speed,
            newIdempotencyKey(),
            current.couponCode,
          );
          const now = ctxRef.current;
          // re-quoted meanwhile (coupon or new price): this answer belongs to an old session
          if (!now || now.quotes[current.speed]?.id !== current.quotes[current.speed]?.id) return;
          update({ ...now, quotes: { ...now.quotes, [speed]: quote } });
        } catch {
          setUnavailable((set) => new Set(set).add(speed));
        }
      }
    })();
  }, [ok, ctx, update]);

  // a new message (an error, a changed price) is brought into view; focus moving to it announces it
  useEffect(() => {
    if (!notice) return;
    noticeBox.current?.scrollIntoView?.({ block: "center" });
    noticeBox.current?.focus({ preventScroll: true });
  }, [notice]);

  if (!ok || !loaded) {
    return (
      <Shell>
        <LoadingBlock label="Loading checkout" />
      </Shell>
    );
  }
  if (!ctx || !ctx.quotes[ctx.speed] || session.status !== "signedIn") {
    return (
      <Shell>
        <EmptyState
          title="This checkout is no longer available"
          description="Quotes last five minutes. Start again from your cart or the product to get a fresh price."
          action={
            <Button asChild>
              <a href={ctx?.cart ? "/cart" : ctx ? `/p/${ctx.productId}` : "/"}>
                {ctx?.cart ? "Back to your cart" : ctx ? "Back to the product" : "Back to the shop"}
              </a>
            </Button>
          }
        />
      </Shell>
    );
  }

  const quote = ctx.quotes[ctx.speed] as QuoteResponse;
  const cartInfo = ctx.cart;
  const seller = sellerOf(quote, ctx.sellerId);
  if (!seller) return null;
  const total = parsePaise(quote.totalPaise);
  const balance = session.balancePaise;
  const balanceAfter = balance === null ? null : balance - total;
  const card = session.account?.card ?? null;
  const cardAlias = card ? `Delulu Card ending ${card.lastFour}` : "Delulu Card";
  const frozen = card?.status === "FROZEN";
  const cardReason = !card
    ? "You have no card yet."
    : frozen
      ? "Your card is frozen. Unfreeze it under Cards."
      : !card.pinSet
        ? "Set your game PIN first."
        : undefined;
  // what the bank offers now (configuration, switches, maintenance); until it answers, the four as configured
  const offerOf = (m: Method) =>
    offers.status === "ready" ? offers.data.methods.find((o) => o.method === m) : undefined;
  const methodReason = (m: Method): string | undefined => {
    if (m === "CARD" && cardReason) return cardReason;
    const offer = offerOf(m);
    if (offer && !offer.available) return unavailableText(offer, formatWhen);
    return undefined;
  };
  const orderedMethods: Method[] =
    offers.status === "ready"
      ? [...offers.data.methods].sort((a, b) => a.displayOrder - b.displayOrder).map((o) => o.method)
      : ["CARD", "DELULUPAY_ID", "NET_BANKING", "BALANCE"];
  const effectiveMethod: Method = !methodReason(method)
    ? method
    : (orderedMethods.find((m) => !methodReason(m)) ?? "BALANCE");
  const ownId = session.account?.delulupayId ?? "";
  const idText = typedId ?? ownId;
  const accountAlias = session.account?.bankAlias ?? "Your Delulu Bank account";
  const offered: Speed[] = ["STANDARD", ...ALTERNATIVES.filter((s) => ctx.quotes[s])];
  const saved = addresses.status === "ready" ? addresses.data.items : [];
  // the fictional spot is pre-selected (decisions.md #4); a chosen address that is gone falls back to it
  const destination =
    ctx.destination && saved.some((a) => a.id === ctx.destination) ? ctx.destination : FICTIONAL_SPOT;

  function begin(message: string) {
    setNotice(null);
    setStatus(message);
  }

  /** A fresh quote for the same product; the old one is dropped. */
  async function requote(speed: Speed, message: string) {
    if (!ctx) return;
    working.current = true;
    setPhase("processing");
    begin("Getting a new price…");
    try {
      const fresh = await requestQuote(
        ctx.productId,
        ctx.sellerId,
        speed,
        newIdempotencyKey(),
        ctx.couponCode,
      );
      attemptId.current = null;
      payKey.current = null;
      alternativesAsked.current = false;
      update({ ...ctx, quotes: { [speed]: fresh }, speed });
      setPhase("idle");
      setStatus("");
      setNotice({ tone: "info", title: "Price updated", text: message });
    } catch (err) {
      setPhase("idle");
      setStatus("");
      handle(err);
    } finally {
      working.current = false;
    }
  }

  function handle(err: unknown) {
    setPhase("idle");
    setStatus("");
    if (!(err instanceof ApiError)) {
      setNotice({ tone: "danger", title: "Something went wrong", text: describeError(err) });
      return;
    }
    const nothingMoved = "No fictional money moved.";
    const lineIssue = new Set([
      "CART_CHANGED",
      "SOLD_OUT",
      "PRODUCT_UNAVAILABLE",
      "ALREADY_OWNED",
      "SELF_PURCHASE",
    ]);
    if (cartInfo && (lineIssue.has(err.code) || Array.isArray(err.details.issues))) {
      // all-or-nothing: nothing was charged; the cart shows which lines changed
      void markCartChanged().then(() => router.replace("/cart"));
      return;
    }
    switch (err.code) {
      case "CART_CHANGED":
      case "PRICE_CHANGED":
        void requote(
          ctx?.speed ?? "STANDARD",
          "The price or stock changed, so we got you a new quote. Check the total.",
        );
        return;
      case "INSUFFICIENT_FUNDS": {
        const short = balance === null ? null : total - balance;
        setNotice({
          tone: "danger",
          title: "Not enough fictional money",
          text:
            short !== null && short > 0n
              ? `This order costs more than your balance. ${nothingMoved}`
              : `Your balance does not cover this order. ${nothingMoved}`,
          link: cartInfo
            ? { href: "/cart", label: "Back to your cart" }
            : { href: `/c/${ctx?.category ?? ""}`, label: "Browse cheaper items" },
        });
        return;
      }
      case "ALREADY_OWNED":
        setNotice({
          tone: "warning",
          title: "You already own this",
          text: `Each product can be owned once. ${nothingMoved}`,
          link: { href: "/account/collection", label: "See your collection" },
        });
        return;
      case "CHECKOUT_EXPIRED":
        setNotice({
          tone: "warning",
          title: "This quote expired",
          text: `Quotes last five minutes. ${nothingMoved}`,
          ...(cartInfo
            ? { link: { href: "/cart", label: "Back to your cart" } }
            : {
                action: {
                  label: "Start again with a new price",
                  run: () => void requote(ctx?.speed ?? "STANDARD", "Here is your new quote."),
                },
              }),
        });
        return;
      case "BUSY":
      case "PAYMENT_PENDING":
        setNotice({
          tone: "warning",
          title: "Still working on it",
          text: "DeluluMart is busy. Your payment is safe to retry: it cannot be charged twice.",
          action: { label: "Try again", run: () => void pay() },
        });
        return;
      case "RATE_LIMITED": {
        const wait =
          typeof err.details.retryAfterSeconds === "number"
            ? ` Wait ${err.details.retryAfterSeconds} seconds.`
            : "";
        setNotice({
          tone: "warning",
          title: "Too many tries",
          text: `${err.message}${wait} ${nothingMoved}`,
        });
        return;
      }
      case "PIN_NOT_SET":
        setNotice({
          tone: "warning",
          title: "Set your game PIN first",
          text: `You need a PIN to pay with the card. ${nothingMoved}`,
          link: { href: "/account/cards", label: "Set your PIN" },
        });
        return;
      case "CARD_FROZEN":
        setNotice({
          tone: "warning",
          title: "Your card is frozen",
          text: `Unfreeze it, or pay from your bank balance. ${nothingMoved}`,
          link: { href: "/account/cards", label: "Open Cards" },
        });
        return;
      case "ADDRESS_NOT_FOUND":
        if (ctx) update({ ...ctx, destination: FICTIONAL_SPOT });
        addresses.reload();
        setNotice({
          tone: "warning",
          title: "That address is no longer saved",
          text: `Choose another address or the fictional spot. ${nothingMoved}`,
        });
        return;
      case "AUTH_REQUIRED":
        router.replace(`/sign-in?next=${encodeURIComponent(`/checkout/${sessionId}`)}`);
        return;
      case "CANCELLED":
        setNotice({
          tone: "info",
          title: "Payment cancelled",
          text: `You declined this payment. ${nothingMoved}`,
        });
        return;
      case "CHALLENGE_LOCKED":
      case "CHALLENGE_EXPIRED":
      case "METHOD_UNAVAILABLE":
      case "METHOD_LIMIT_EXCEEDED":
      case "BANK_UNAVAILABLE":
        // the server's wording already says that no fictional money moved; pick another method or start again
        offers.reload();
        setNotice({ tone: "warning", title: "Payment not completed", text: err.message });
        return;
      default:
        setNotice({
          tone: "danger",
          title: "Payment not completed",
          text: err.message.includes(nothingMoved) ? err.message : `${err.message} ${nothingMoved}`,
        });
    }
  }

  async function pay() {
    if (working.current || !attemptId.current) return;
    working.current = true;
    setPhase("processing");
    begin("Paying…");
    payKey.current ??= newIdempotencyKey();
    try {
      const receipt = await api<ReceiptResponse>(`/api/v1/checkout-sessions/${quote.id}/pay`, {
        method: "POST",
        idempotencyKey: payKey.current,
        body: { attemptId: attemptId.current },
      });
      setStatus("Payment complete. Opening your order…");
      clearCheckoutContext(sessionId);
      markJustPaid(receipt.orderId);
      void refreshSession();
      void refreshCart();
      router.replace(`/orders/${receipt.orderId}`);
    } catch (err) {
      working.current = false;
      if (!(err instanceof ApiError && (err.code === "BUSY" || err.code === "PAYMENT_PENDING"))) {
        // a definite answer: the next payment is a new intent with a new key
        payKey.current = null;
        attemptId.current = null;
      }
      handle(err);
    }
  }

  async function startPayment() {
    if (working.current) return;
    working.current = true;
    setPhase("processing");
    begin(
      effectiveMethod === "CARD"
        ? "Opening the card check…"
        : effectiveMethod === "NET_BANKING"
          ? "Opening Delulu Bank…"
          : "Starting your payment…",
    );
    try {
      // where the order goes; the database checks the address is the player's own, again at payment
      await api(`/api/v1/checkout-sessions/${quote.id}`, {
        method: "PATCH",
        body: destination === FICTIONAL_SPOT ? { deliverTo: FICTIONAL_SPOT } : { addressId: destination },
      });
      const attempt = await api<{ id: string; authenticated: boolean }>(
        `/api/v1/checkout-sessions/${quote.id}/attempts`,
        {
          method: "POST",
          body: {
            ...(effectiveMethod === "CARD" && card
              ? { method: "CARD", cardId: card.id }
              : effectiveMethod === "DELULUPAY_ID"
                ? { method: "DELULUPAY_ID", delulupayId: idText.trim() }
                : effectiveMethod === "NET_BANKING"
                  ? { method: "NET_BANKING" }
                  : { method: "BALANCE" }),
            ...(scenario && offers.status === "ready" && offers.data.scenariosAllowed ? { scenario } : {}),
          },
        },
      );
      attemptId.current = attempt.id;
      payKey.current = null;
      working.current = false;
      if (attempt.authenticated) {
        await pay();
      } else if (effectiveMethod === "NET_BANKING" || effectiveMethod === "DELULUPAY_ID") {
        // the bank step: a code from the inbox, or an approval in it
        setStatus("");
        setPhase("bank");
      } else {
        setPinError(undefined);
        setStatus("");
        setPhase("challenge");
      }
    } catch (err) {
      working.current = false;
      handle(err);
    }
  }

  async function submitPin(pin: string) {
    if (working.current || !attemptId.current) return;
    working.current = true;
    setPinError(undefined);
    setPhase("processing");
    begin("Checking your PIN…");
    try {
      await api(`/api/v1/attempts/${attemptId.current}/pin`, { method: "POST", body: { pin } });
      working.current = false;
      await pay();
    } catch (err) {
      working.current = false;
      if (err instanceof ApiError && err.code === "PIN_INCORRECT") {
        const left = typeof err.details.remainingTries === "number" ? err.details.remainingTries : null;
        setPhase("challenge");
        setStatus("");
        setPinError(
          left === null
            ? "That PIN is not right. No fictional money moved."
            : `That PIN is not right. ${left} ${left === 1 ? "try" : "tries"} left. No fictional money moved.`,
        );
        return;
      }
      if (err instanceof ApiError && err.code === "CHALLENGE_LOCKED") {
        attemptId.current = null;
        setPhase("idle");
        setStatus("");
        setNotice({
          tone: "danger",
          title: "Too many wrong PINs on this payment",
          text: "This payment attempt is locked. No fictional money moved. Start a new attempt to try again.",
        });
        return;
      }
      if (err instanceof ApiError && err.code === "PIN_LOCKED") {
        attemptId.current = null;
        setPhase("idle");
        setStatus("");
        setNotice({
          tone: "danger",
          title: "Your card is locked for a while",
          text: "Too many wrong PINs. No fictional money moved. You can pay from your bank balance, or reset your PIN under Cards.",
          link: { href: "/account/cards", label: "Open Cards" },
        });
        return;
      }
      handle(err);
    }
  }

  function chooseSpeed(speed: Speed) {
    if (ctx) update({ ...ctx, speed });
  }

  /** A new quote for the same lines with a coupon code added (or taken off); the server prices it again. */
  async function applyCoupon(code: string | null) {
    if (!ctx || working.current || phase !== "idle") return;
    working.current = true;
    setCouponBusy(true);
    setCouponError(undefined);
    setNotice(null);
    try {
      const fresh = cartInfo
        ? await api<QuoteResponse>("/api/v1/checkout-sessions", {
            method: "POST",
            idempotencyKey: newIdempotencyKey(),
            body: {
              source: "CART",
              speedBySeller: Object.fromEntries(quote.sellers.map((s) => [s.sellerId, s.speed])),
              ...(code ? { couponCode: code } : {}),
            },
          })
        : await requestQuote(ctx.productId, ctx.sellerId, ctx.speed, newIdempotencyKey(), code);
      attemptId.current = null;
      payKey.current = null;
      alternativesAsked.current = false;
      update(
        cartInfo
          ? { ...ctx, cart: { ...cartInfo, couponCode: code }, quotes: { [ctx.speed]: fresh } }
          : { ...ctx, couponCode: code, quotes: { [ctx.speed]: fresh } },
      );
      setStatus(code ? "Coupon applied. Your total was updated." : "Coupon removed. Your total was updated.");
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "COUPON_INVALID" || err.code === "COUPON_NOT_APPLICABLE")
      ) {
        setCouponError(couponText(err.code));
      } else {
        handle(err);
      }
    } finally {
      working.current = false;
      setCouponBusy(false);
    }
  }

  /** Sends the player's attention to a section: scrolls it into view and focuses its heading. */
  function attend(heading: React.RefObject<HTMLElement | null>) {
    heading.current?.scrollIntoView?.({ block: "center" });
    heading.current?.focus({ preventScroll: true });
  }

  /** The one thing a page of sections must check before paying: the first section that needs attention gets focus. */
  function payNow() {
    setNotice(null);
    if (effectiveMethod === "DELULUPAY_ID") {
      const problem = idProblem(idText);
      if (problem) {
        setIdError(problem);
        idInput.current?.scrollIntoView?.({ block: "center" });
        if (idInput.current) idInput.current.focus({ preventScroll: true });
        else attend(paymentHeading);
        return;
      }
    }
    void startPayment();
  }

  const sum = (pick: (s: QuoteResponse["sellers"][number]) => string) =>
    quote.sellers.reduce((n, s) => n + parsePaise(pick(s)), 0n);
  const single = products.get(ctx.productId);
  const items: OrderItem[] = cartInfo
    ? cartInfo.groups.flatMap((g) =>
        (
          g.items ??
          g.itemNames.map((name): { name: string; hue: number; imageSrc?: string } => ({ name, hue: 0 }))
        ).map((item) => ({
          id: `${g.sellerKey}:${item.name}`,
          name: item.name,
          hue: item.hue,
          imageSrc:
            item.imageSrc ??
            photoSrcOf({
              name: item.name,
              sellerKey: g.sellerKey,
              sellerName: g.sellerKey === "SEED" ? null : g.sellerName,
            }),
          note: `Sold by ${g.sellerName}`,
        })),
      )
    : [
        {
          id: ctx.productId,
          name: ctx.productName,
          hue: single?.templateId ?? 0,
          imageSrc: single ? photoSrcOf(single) : undefined,
          note: `Sold by ${ctx.sellerName ?? "DeluluMart Originals"}`,
        },
      ];
  const appliedCoupon = cartInfo ? cartInfo.couponCode : (ctx.couponCode ?? null);
  const idle = phase === "idle";
  const payer = session.handle ?? "Your account";

  /** The method's own step, drawn inline under its card: the PIN panel, the bank step, or the ID field. */
  function methodPanel(m: Method): React.ReactNode {
    if (effectiveMethod !== m) return null;
    if (phase === "challenge" && m === "CARD") {
      return (
        <BankChallenge
          amountPaise={total}
          cardAlias={cardAlias}
          headingLevel={3}
          {...(pinError ? { error: pinError } : {})}
          onPay={(pin) => void submitPin(pin)}
          onCancel={() => {
            const cancelled = attemptId.current;
            attemptId.current = null;
            if (cancelled) {
              void api(`/api/v1/attempts/${cancelled}/cancel`, { method: "POST" }).catch(() => undefined);
            }
            setPhase("idle");
            setStatus("");
            setNotice(null);
          }}
        />
      );
    }
    if (phase === "bank" && attemptId.current && (m === "NET_BANKING" || m === "DELULUPAY_ID")) {
      return (
        <DeluluPayStep
          sessionId={quote.id}
          attemptId={attemptId.current}
          method={m}
          totalPaise={total}
          accountAlias={accountAlias}
          onAuthenticated={() => void pay()}
          onEnded={(err) => {
            attemptId.current = null;
            payKey.current = null;
            handle(err);
          }}
          onCancelled={() => {
            attemptId.current = null;
            setPhase("idle");
            setStatus("");
            setNotice({
              tone: "info",
              title: "Payment cancelled",
              text: "You cancelled this payment. No fictional money moved.",
            });
          }}
        />
      );
    }
    if (m === "DELULUPAY_ID" && phase === "idle") {
      return (
        <FormField
          label="DeluluPay ID"
          hint="Your game ID ends in @delulu. Never a real UPI ID."
          {...(idError ? { error: idError } : {})}
        >
          {(control) => (
            <Input
              {...control}
              ref={idInput}
              value={idText}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={80}
              invalid={Boolean(idError)}
              onChange={(event) => {
                setTypedId(event.target.value);
                setIdError(undefined);
              }}
            />
          )}
        </FormField>
      );
    }
    return null;
  }

  const summary = (
    <CheckoutSummary
      itemCount={items.length}
      itemsTotalPaise={sum((s) => s.listPaise)}
      discountPaise={sum((s) => s.sellerDiscountPaise) + sum((s) => s.platformDiscountPaise)}
      deliveryFeePaise={sum((s) => s.deliveryFeePaise)}
      totalPaise={total}
      items={items}
      changeHref={cartInfo ? "/cart" : `/p/${ctx.productId}`}
      changeLabel={cartInfo ? "Change cart" : "View product"}
      coupon={
        <CouponRow
          onApply={(code) => void applyCoupon(code)}
          onRemove={() => void applyCoupon(null)}
          loading={couponBusy}
          {...(appliedCoupon ? { appliedCode: appliedCoupon } : {})}
          {...(couponError ? { error: couponError } : {})}
        />
      }
      cta={
        <Button
          type="button"
          variant="ctaStrong"
          size="lg"
          className="w-full"
          loading={phase === "processing"}
          disabled={!idle}
          onClick={payNow}
        >
          Pay now<span aria-hidden="true"> · {formatInrExact(total)}</span>
        </Button>
      }
    />
  );

  return (
    <CheckoutLayout
      header={<SessionHeader />}
      footer={<SiteFooter />}
      heading={
        <Heading level={1} size="lg">
          Checkout
        </Heading>
      }
      summary={summary}
    >
      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      {phase === "processing" ? (
        <div className="flex items-center gap-3 rounded-lg bg-surface p-4" aria-busy="true">
          <Spinner />
          <Text>{status || "Working…"}</Text>
        </div>
      ) : null}
      {notice ? (
        <div
          ref={noticeBox}
          tabIndex={-1}
          className="rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        >
          <Alert tone={notice.tone} title={notice.title}>
            <p>{notice.text}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {notice.link ? (
                <a
                  className="inline-flex min-h-touch items-center text-action underline"
                  href={notice.link.href}
                >
                  {notice.link.label}
                </a>
              ) : null}
              {notice.action ? (
                <Button variant="secondary" onClick={notice.action.run}>
                  {notice.action.label}
                </Button>
              ) : null}
            </div>
          </Alert>
        </div>
      ) : null}

      <CheckoutSection title="Who's paying" icon={UserIcon}>
        <dl className="flex flex-col gap-2 text-base">
          <div className="flex justify-between gap-3">
            <dt className="text-fg-muted">Player</dt>
            <dd className="break-all text-right font-medium text-fg">{payer}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-fg-muted">Delulu Bank balance</dt>
            <dd>{balance === null ? "Not available" : <Price amountPaise={balance} display="exact" />}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3 border-t border-border pt-2">
            <dt className="text-fg-muted">Balance after</dt>
            <dd>
              {balanceAfter !== null ? (
                balanceAfter >= 0n ? (
                  <Price amountPaise={balanceAfter} display="exact" />
                ) : (
                  <span className="font-semibold text-danger">Not enough balance</span>
                )
              ) : (
                "Not available"
              )}
            </dd>
          </div>
        </dl>
        {balanceAfter !== null && balanceAfter < 0n ? (
          <Alert tone="danger" title="This costs more than your balance">
            {cartInfo ? "Remove something from your cart." : "Pick something cheaper."}{" "}
            <a className="text-action underline" href={cartInfo ? "/cart" : `/c/${ctx.category}`}>
              {cartInfo ? "Back to your cart" : "Browse cheaper items"}
            </a>
          </Alert>
        ) : null}
      </CheckoutSection>

      <CheckoutSection
        title="Delivery address"
        icon={MapPinIcon}
        actions={
          <a
            className="inline-flex min-h-touch items-center rounded-sm text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
            href="/account/addresses"
          >
            Manage addresses
          </a>
        }
      >
        <DestinationChoice
          name="destination"
          legend="Deliver to"
          value={destination}
          disabled={!idle}
          onChange={(value) => update({ ...ctx, destination: value })}
          options={[
            {
              value: FICTIONAL_SPOT,
              title: "Fictional delivery spot",
              text: "A made-up place in the Delulu world. No real address needed.",
              kind: "fictional",
            },
            ...saved.map((a) => ({
              value: a.id,
              title: a.labelName,
              text: a.text,
              kind: "real" as const,
              isDefault: a.isDefault,
            })),
          ]}
          footer={
            <div className="flex flex-col gap-1">
              {saved.length < (addresses.status === "ready" ? addresses.data.max : 5) ? (
                <a
                  className="inline-flex min-h-touch items-center text-action underline"
                  href={addAddressHref(sessionId)}
                >
                  Add a new address
                </a>
              ) : null}
              <Text size="sm" muted>
                Nothing real ships: delivery is simulated. Sellers never see your address.
              </Text>
            </div>
          }
        />
      </CheckoutSection>

      <CheckoutSection title="Delivery" icon={TruckIcon}>
        {cartInfo ? (
          <div className="flex flex-col gap-4">
            {quote.sellers.map((q) => {
              const info = cartInfo.groups.find((g) => g.sellerKey === q.sellerId);
              return (
                <fieldset key={q.sellerId} className="flex min-w-0 flex-col gap-2 border-0 p-0">
                  <legend className="mb-1 text-sm font-medium text-fg">
                    Delivery speed · {info?.sellerName ?? "DeluluMart Originals"}
                  </legend>
                  {info ? (
                    <Text size="sm" muted>
                      {info.itemNames.join(", ")}
                    </Text>
                  ) : null}
                  <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))]">
                    <DeliverySpeedCard
                      name={`speed-${q.sellerId}`}
                      value={q.speed}
                      checked
                      readOnly
                      onChange={() => undefined}
                      speedName={SPEED_COPY[q.speed].name}
                      arrival={SPEED_COPY[q.speed].arrival}
                      feePaise={parsePaise(q.deliveryFeePaise)}
                    />
                  </div>
                </fieldset>
              );
            })}
            <a className="inline-flex min-h-touch items-center text-action underline" href="/cart">
              Change delivery speed in your cart
            </a>
          </div>
        ) : (
          <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0" disabled={!idle}>
            <legend className="mb-1 text-sm font-medium text-fg">Delivery speed</legend>
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))]">
              {offered.map((speed) => {
                const q = ctx.quotes[speed];
                const entry = q ? sellerOf(q, ctx.sellerId) : undefined;
                return (
                  <DeliverySpeedCard
                    key={speed}
                    name="speed"
                    value={speed}
                    checked={ctx.speed === speed}
                    onChange={() => chooseSpeed(speed)}
                    speedName={SPEED_COPY[speed].name}
                    arrival={SPEED_COPY[speed].arrival}
                    feePaise={entry ? parsePaise(entry.deliveryFeePaise) : 0n}
                  />
                );
              })}
            </div>
            {unavailable.size > 0 ? (
              <Text size="sm" muted>
                Express and Zap are only offered for some items.
              </Text>
            ) : null}
          </fieldset>
        )}
      </CheckoutSection>

      <CheckoutSection title="Payment" icon={WalletIcon} headingRef={paymentHeading}>
        <FictionLabel>In-game payment · fictional money</FictionLabel>
        <fieldset className="flex min-w-0 flex-col gap-3 border-0 p-0">
          <legend className="sr-only">Payment method</legend>
          {orderedMethods.map((m) => (
            <PaymentMethodCard
              key={m}
              name="method"
              value={m}
              icon={METHOD_ICON[m]}
              checked={effectiveMethod === m}
              disabled={!idle}
              onChange={() => setMethod(m)}
              methodName={methodLabel(m)}
              description={methodDescription(m, card?.lastFour)}
              {...(methodReason(m) ? { disabledReason: methodReason(m) } : {})}
            >
              {methodPanel(m)}
            </PaymentMethodCard>
          ))}
        </fieldset>
        {offers.status === "ready" && offers.data.scenariosAllowed ? (
          <FormField
            label="Test scenario (staff and staging only)"
            hint="Forces an outcome for testing. Never offered to players in production."
          >
            {(control) => (
              <Select {...control} value={scenario} onChange={(event) => setScenario(event.target.value)}>
                <option value="">None: pay normally</option>
                {PAYMENT_SCENARIOS.map((name) => (
                  <option key={name} value={name}>
                    {name.toLowerCase().replaceAll("_", " ")}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
        ) : null}
        {cardReason && card && !card.pinSet ? (
          <a className="inline-flex min-h-touch items-center text-action underline" href="/account/cards">
            Set your game PIN
          </a>
        ) : null}
      </CheckoutSection>
    </CheckoutLayout>
  );
}

/** What each method says about itself under its name (checkout step 2). */
function methodDescription(method: Method, lastFour: string | undefined): string {
  switch (method) {
    case "CARD":
      return lastFour ? `Ends in ${lastFour}. You will enter your game PIN.` : "Pay with your virtual card.";
    case "DELULUPAY_ID":
      return "Approve a request from Delulu Bank in your bank inbox.";
    case "NET_BANKING":
      return "Go to Delulu Bank and enter the code from your bank inbox.";
    case "BALANCE":
      return "Pay straight from your Delulu Bank balance.";
  }
}

/** A DeluluPay ID is `name@delulu`; anything that looks like a real card or UPI handle is refused here and by the server. */
function idProblem(text: string): string | undefined {
  if (looksLikeRealPaymentData(text) && !/^[a-z0-9._-]+@delulu$/i.test(text.trim())) {
    return "That looks like real payment data. Type only your game DeluluPay ID, which ends in @delulu.";
  }
  if (!parseDeluluPayId(text).ok) return "A DeluluPay ID ends in @delulu.";
  return undefined;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <CheckoutLayout
      header={<SessionHeader />}
      footer={<SiteFooter />}
      heading={
        <Heading level={1} size="lg">
          Checkout
        </Heading>
      }
      summary={null}
    >
      {children}
    </CheckoutLayout>
  );
}

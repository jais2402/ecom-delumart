"use client";

import { looksLikeRealPaymentData, parseDeluluPayId } from "@delulu/core";
import {
  Alert,
  BankChallenge,
  Button,
  FictionLabel,
  FormField,
  Heading,
  Input,
  PaymentMethodOption,
  Price,
  Spinner,
  Text,
} from "@delulu/ui";
import { useRef, useState } from "react";
import { ApiError, api, describeError, newIdempotencyKey } from "../../_lib/api";
import type {
  MembershipQuoteResponse,
  MembershipReceiptResponse,
  MembershipStatusResponse,
} from "../../_lib/membership";
import { parsePaise } from "../../_lib/money";
import { formatWhen } from "../../_lib/orders";
import { methodLabel, type PaymentMethodsResponse, unavailableText } from "../../_lib/payments";
import { refreshSession, useSession } from "../../_lib/session-store";
import { useApiGet } from "../../_lib/use-api";
import { DeluluPayStep } from "../payments/DeluluPayStep";

type Method = "CARD" | "DELULUPAY_ID" | "NET_BANKING" | "BALANCE";
type Phase = "idle" | "processing" | "challenge" | "bank";

interface Notice {
  tone: "danger" | "warning" | "info";
  title: string;
  text: string;
  link?: { href: string; label: string };
}

const NOTHING_MOVED = "No fictional money moved.";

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

/**
 * Buying or renewing Delulu Plus (PRD R5.5): the same payment attempt, PIN and bank step as any checkout, any method the
 * bank offers. A quote is made when the player presses Pay (the price and period come from the server's configuration; this
 * page holds neither), then an attempt, the method's authentication step and the purchase. A repeated tap cannot charge
 * twice (one idempotency key per intent). The player is shown nothing but fictional money and the game's own bank.
 */
export function MembershipPurchase({
  status,
  onBought,
}: {
  status: MembershipStatusResponse;
  onBought: (receipt: MembershipReceiptResponse) => void;
}) {
  const session = useSession();
  const offers = useApiGet<PaymentMethodsResponse>("/api/v1/payment-methods");
  const [method, setMethod] = useState<Method>("CARD");
  const [phase, setPhase] = useState<Phase>("idle");
  const [statusText, setStatusText] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pinError, setPinError] = useState<string | undefined>();
  const [typedId, setTypedId] = useState<string | null>(null);
  const [idError, setIdError] = useState<string | undefined>();
  const quote = useRef<MembershipQuoteResponse | null>(null);
  const attemptId = useRef<string | null>(null);
  const buyKey = useRef<string | null>(null);
  const working = useRef(false);

  const account = session.status === "signedIn" ? session.account : null;
  const card = account?.card ?? null;
  const frozen = card?.status === "FROZEN";
  const cardReason = !card
    ? "You have no card yet."
    : frozen
      ? "Your card is frozen. Unfreeze it under Cards."
      : !card.pinSet
        ? "Set your game PIN first."
        : undefined;
  const offerOf = (m: Method) =>
    offers.status === "ready" ? offers.data.methods.find((o) => o.method === m) : undefined;
  const methodReason = (m: Method): string | undefined => {
    if (m === "CARD" && cardReason) return cardReason;
    const offer = offerOf(m);
    if (offer && !offer.available) return unavailableText(offer, formatWhen);
    return undefined;
  };
  const ordered: Method[] =
    offers.status === "ready"
      ? [...offers.data.methods].sort((a, b) => a.displayOrder - b.displayOrder).map((o) => o.method)
      : ["CARD", "DELULUPAY_ID", "NET_BANKING", "BALANCE"];
  const effective: Method = !methodReason(method)
    ? method
    : (ordered.find((m) => !methodReason(m)) ?? "BALANCE");
  const ownId = account?.delulupayId ?? "";
  const idText = typedId ?? ownId;
  const price = parsePaise(status.pricePaise);
  const balance = account ? parsePaise(account.balancePaise) : null;
  const short = balance !== null && balance < price;

  function handle(err: unknown) {
    setPhase("idle");
    setStatusText("");
    if (!(err instanceof ApiError)) {
      setNotice({ tone: "danger", title: "Something went wrong", text: describeError(err) });
      return;
    }
    switch (err.code) {
      case "MEMBERSHIP_ACTIVE":
        setNotice({
          tone: "info",
          title: "You already have Delulu Plus",
          text: `You can renew in the last days of your membership. ${NOTHING_MOVED}`,
        });
        return;
      case "INSUFFICIENT_FUNDS":
        setNotice({
          tone: "danger",
          title: "Not enough fictional money",
          text: `Your balance does not cover Delulu Plus. ${NOTHING_MOVED}`,
        });
        return;
      case "CHECKOUT_EXPIRED":
        quote.current = null;
        attemptId.current = null;
        setNotice({
          tone: "warning",
          title: "This quote expired",
          text: `Quotes last a few minutes. Press Pay to start again. ${NOTHING_MOVED}`,
        });
        return;
      case "BUSY":
      case "PAYMENT_PENDING":
        setNotice({
          tone: "warning",
          title: "Still working on it",
          text: "DeluluMart is busy. Your payment is safe to retry: it cannot be charged twice.",
        });
        return;
      case "AUTH_REQUIRED":
        window.location.assign("/sign-in?next=%2Faccount%2Fmembership");
        return;
      case "PIN_NOT_SET":
        setNotice({
          tone: "warning",
          title: "Set your game PIN first",
          text: `You need a PIN to pay with the card. ${NOTHING_MOVED}`,
          link: { href: "/account/cards", label: "Set your PIN" },
        });
        return;
      case "CARD_FROZEN":
        setNotice({
          tone: "warning",
          title: "Your card is frozen",
          text: `Unfreeze it, or pay from your bank balance. ${NOTHING_MOVED}`,
          link: { href: "/account/cards", label: "Open Cards" },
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
          text: `${err.message}${wait} ${NOTHING_MOVED}`,
        });
        return;
      }
      case "CHALLENGE_LOCKED":
      case "CHALLENGE_EXPIRED":
      case "METHOD_UNAVAILABLE":
      case "METHOD_LIMIT_EXCEEDED":
      case "BANK_UNAVAILABLE":
        offers.reload();
        setNotice({ tone: "warning", title: "Payment not completed", text: err.message });
        return;
      default:
        setNotice({
          tone: "danger",
          title: "Payment not completed",
          text: err.message.includes(NOTHING_MOVED) ? err.message : `${err.message} ${NOTHING_MOVED}`,
        });
    }
  }

  async function buy() {
    const q = quote.current;
    if (working.current || !q || !attemptId.current) return;
    working.current = true;
    setPhase("processing");
    setStatusText("Getting Delulu Plus…");
    buyKey.current ??= newIdempotencyKey();
    try {
      const receipt = await api<MembershipReceiptResponse>("/api/v1/memberships", {
        method: "POST",
        idempotencyKey: buyKey.current,
        body: { sessionId: q.sessionId, attemptId: attemptId.current },
      });
      quote.current = null;
      attemptId.current = null;
      buyKey.current = null;
      setPhase("idle");
      setStatusText("");
      void refreshSession();
      onBought(receipt);
    } catch (err) {
      if (!(err instanceof ApiError && (err.code === "BUSY" || err.code === "PAYMENT_PENDING"))) {
        // a definite answer: the next payment is a new intent with a new key
        buyKey.current = null;
        attemptId.current = null;
        quote.current = null;
      }
      handle(err);
    } finally {
      working.current = false;
    }
  }

  async function startPayment() {
    if (working.current) return;
    if (effective === "DELULUPAY_ID") {
      const problem = idProblem(idText);
      if (problem) {
        setIdError(problem);
        return;
      }
    }
    working.current = true;
    setNotice(null);
    setPhase("processing");
    setStatusText(
      effective === "CARD"
        ? "Opening the card check…"
        : effective === "NET_BANKING"
          ? "Opening Delulu Bank…"
          : "Starting your payment…",
    );
    try {
      const q = await api<MembershipQuoteResponse>("/api/v1/memberships/quote", { method: "POST" });
      quote.current = q;
      const attempt = await api<{ id: string; authenticated: boolean }>(
        `/api/v1/checkout-sessions/${q.sessionId}/attempts`,
        {
          method: "POST",
          body:
            effective === "CARD" && card
              ? { method: "CARD", cardId: card.id }
              : effective === "DELULUPAY_ID"
                ? { method: "DELULUPAY_ID", delulupayId: idText.trim() }
                : effective === "NET_BANKING"
                  ? { method: "NET_BANKING" }
                  : { method: "BALANCE" },
        },
      );
      attemptId.current = attempt.id;
      buyKey.current = null;
      working.current = false;
      if (attempt.authenticated) {
        await buy();
      } else if (effective === "NET_BANKING" || effective === "DELULUPAY_ID") {
        setStatusText("");
        setPhase("bank");
      } else {
        setPinError(undefined);
        setStatusText("");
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
    setStatusText("Checking your PIN…");
    try {
      await api(`/api/v1/attempts/${attemptId.current}/pin`, { method: "POST", body: { pin } });
      working.current = false;
      await buy();
    } catch (err) {
      working.current = false;
      if (err instanceof ApiError && err.code === "PIN_INCORRECT") {
        const left = typeof err.details.remainingTries === "number" ? err.details.remainingTries : null;
        setPhase("challenge");
        setStatusText("");
        setPinError(
          left === null
            ? `That PIN is not right. ${NOTHING_MOVED}`
            : `That PIN is not right. ${left} ${left === 1 ? "try" : "tries"} left. ${NOTHING_MOVED}`,
        );
        return;
      }
      if (err instanceof ApiError && (err.code === "CHALLENGE_LOCKED" || err.code === "PIN_LOCKED")) {
        attemptId.current = null;
        setPhase("idle");
        setStatusText("");
        setNotice({
          tone: "danger",
          title:
            err.code === "PIN_LOCKED"
              ? "Your card is locked for a while"
              : "Too many wrong PINs on this payment",
          text: `${NOTHING_MOVED} You can pay from your bank balance, or reset your PIN under Cards.`,
          link: { href: "/account/cards", label: "Open Cards" },
        });
        return;
      }
      handle(err);
    }
  }

  function cancelAttempt() {
    const cancelled = attemptId.current;
    attemptId.current = null;
    quote.current = null;
    if (cancelled)
      void api(`/api/v1/attempts/${cancelled}/cancel`, { method: "POST" }).catch(() => undefined);
    setPhase("idle");
    setStatusText("");
    setNotice(null);
  }

  const renewing = status.renewal;
  const cardAlias = card ? `Delulu Card ending ${card.lastFour}` : "Delulu Card";

  return (
    <section aria-labelledby="plus-buy" className="flex flex-col gap-4 rounded-lg bg-surface p-4 md:p-6">
      <Heading level={2} size="md" id="plus-buy">
        {renewing ? "Renew Delulu Plus" : "Get Delulu Plus"}
      </Heading>
      <p role="status" aria-live="polite" className="sr-only">
        {statusText}
      </p>
      <Text>
        <Price amountPaise={price} display="exact" className="font-display text-xl" /> for {status.periodDays}{" "}
        days.{" "}
        {renewing && status.current
          ? `Your new period starts when the current one ends, on ${formatWhen(status.current.endsAt)}.`
          : "It starts as soon as you pay."}
      </Text>
      {phase === "processing" ? (
        <div className="flex items-center gap-3 rounded-lg bg-surface-raised p-4" aria-busy="true">
          <Spinner />
          <Text>{statusText || "Working…"}</Text>
        </div>
      ) : null}
      {notice ? (
        <Alert tone={notice.tone} title={notice.title}>
          <p>{notice.text}</p>
          {notice.link ? (
            <a
              className="mt-2 inline-flex min-h-touch items-center text-action underline"
              href={notice.link.href}
            >
              {notice.link.label}
            </a>
          ) : null}
        </Alert>
      ) : null}

      {phase === "challenge" ? (
        <BankChallenge
          amountPaise={price}
          cardAlias={cardAlias}
          headingLevel={3}
          {...(pinError ? { error: pinError } : {})}
          onPay={(pin) => void submitPin(pin)}
          onCancel={cancelAttempt}
        />
      ) : null}

      {phase === "bank" &&
      attemptId.current &&
      quote.current &&
      (effective === "NET_BANKING" || effective === "DELULUPAY_ID") ? (
        <DeluluPayStep
          sessionId={quote.current.sessionId}
          attemptId={attemptId.current}
          method={effective}
          totalPaise={price}
          accountAlias={account?.bankAlias ?? "Your Delulu Bank account"}
          onAuthenticated={() => void buy()}
          onEnded={(err) => {
            attemptId.current = null;
            quote.current = null;
            handle(err);
          }}
          onCancelled={() => {
            attemptId.current = null;
            quote.current = null;
            setPhase("idle");
            setStatusText("");
            setNotice({
              tone: "info",
              title: "Payment cancelled",
              text: `You cancelled this payment. ${NOTHING_MOVED}`,
            });
          }}
        />
      ) : null}

      {phase === "idle" ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void startPayment();
          }}
        >
          <fieldset className="flex flex-col gap-2">
            <legend className="font-medium text-fg">Payment method</legend>
            {ordered.map((m) => (
              <PaymentMethodOption
                key={m}
                name="plus-method"
                value={m}
                checked={effective === m}
                onChange={() => setMethod(m)}
                methodName={methodLabel(m)}
                description={methodDescription(m, card?.lastFour)}
                {...(methodReason(m) ? { disabledReason: methodReason(m) } : {})}
              />
            ))}
            {effective === "DELULUPAY_ID" ? (
              <FormField
                label="DeluluPay ID"
                hint="Your game ID ends in @delulu. Never a real UPI ID."
                {...(idError ? { error: idError } : {})}
              >
                {(control) => (
                  <Input
                    {...control}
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
            ) : null}
          </fieldset>
          {short ? (
            <Alert tone="danger" title="Not enough fictional money">
              Your balance does not cover Delulu Plus.
            </Alert>
          ) : null}
          <FictionLabel>Fictional money. No real card or bank details are used.</FictionLabel>
          <Button
            type="submit"
            variant="ctaStrong"
            size="lg"
            className="self-stretch sm:self-start"
            disabled={short}
          >
            Pay <Price amountPaise={price} display="exact" /> and {renewing ? "renew" : "get Delulu Plus"}
          </Button>
        </form>
      ) : null}
    </section>
  );
}

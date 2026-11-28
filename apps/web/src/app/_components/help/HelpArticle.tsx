import {
  CHALLENGE_RULES,
  DECLINE_REASONS,
  DEFAULT_PIN_ATTEMPT_CONFIG,
  DEFAULT_PRICING_CONFIG,
  formatInrCompact,
  formatInrExact,
  METHOD_LABELS,
  minPriceForFreeDelivery,
  REFERENCE_PRICE_RULES,
  REVIEW_RULES,
  STARTING_GRANT_PAISE,
} from "@delulu/core";
import { Alert } from "@delulu/ui";
import type { ReactNode } from "react";
import { type FaqQuestion, type FaqTopic, plainText } from "../../_lib/faq";
import { faqJsonLd } from "../../_lib/seo";
import { arrivalPhrase, SPEED_COPY } from "../../_lib/speeds";
import { JsonLd } from "../JsonLd";
import { FaqBrowser } from "./FaqBrowser";

/** The failure codes the help page explains, in the order a shopper is most likely to meet them. */
const DECLINES = [
  "INSUFFICIENT_FUNDS",
  "CHALLENGE_FAILED",
  "CHALLENGE_EXPIRED",
  "CHALLENGE_LOCKED",
  "PIN_LOCKED",
  "CARD_FROZEN",
  "CARD_REPLACED",
  "CANCELLED",
  "METHOD_UNAVAILABLE",
  "METHOD_LIMIT_EXCEEDED",
  "BANK_UNAVAILABLE",
  "CHECKOUT_EXPIRED",
  "CART_CHANGED",
  "PRICE_CHANGED",
  "SOLD_OUT",
  "ALREADY_OWNED",
] as const;

const SPEEDS = ["STANDARD", "EXPRESS", "ZAP"] as const;

/** A question as authored: the answer is the page's own markup; its plain words are worked out below. */
type Authored = { id: string; question: string; answer: ReactNode };
type AuthoredTopic = { id: string; title: string; items: readonly Authored[] };

/**
 * The help centre text, as questions grouped by topic. Every number comes from the same defaults the
 * app runs on (the starting grant, delivery times, pricing, PIN and code rules, review limits), so
 * the page cannot drift from what the app does. Where a value can be changed by the platform owner
 * it is said to be the usual one. The topic ids are the page's anchors (/help#delivery).
 */
function authoredTopics(): AuthoredTopic[] {
  const standardFee = DEFAULT_PRICING_CONFIG.deliveryFeePaise.STANDARD;
  const freeDeliveryMinimum = minPriceForFreeDelivery(DEFAULT_PRICING_CONFIG);
  const codeMinutes = CHALLENGE_RULES.ttlSeconds / 60;
  const pinLockMinutes = DEFAULT_PIN_ATTEMPT_CONFIG.lockMs / 60_000;

  return [
    {
      id: "how-it-works",
      title: "How DeluluMart works",
      items: [
        {
          id: "how-it-works-what",
          question: "What is DeluluMart and how does it work?",
          answer: (
            <>
              <p>
                DeluluMart is a pretend store. It works like an online marketplace, but the money in it is
                fictional and nothing real is ever sold or shipped.
              </p>
              <ul>
                <li>
                  <strong>Fictional money.</strong> Every account starts with{" "}
                  {formatInrCompact(STARTING_GRANT_PAISE)} of fictional rupees, held in a Delulu Bank account.
                  It cannot be bought, cashed out, gifted or sent to anyone, and it has no value outside the
                  game.
                </li>
                <li>
                  <strong>Nothing real ships.</strong> The products are impossible objects. When you buy one,
                  a simulated delivery runs and the item then shows in your collection. No parcel, address
                  lookup or courier is involved.
                </li>
                <li>
                  <strong>One of each.</strong> You can own a product once. A product you already own cannot
                  be added to the cart again.
                </li>
                <li>
                  <strong>Three delivery speeds.</strong> You choose one for each seller at checkout. The
                  times below are the simulated ones the app uses.
                </li>
              </ul>
              <ul aria-label="Delivery speeds">
                {SPEEDS.map((speed) => (
                  <li key={speed}>
                    <strong>{SPEED_COPY[speed].name}:</strong> arrives in {arrivalPhrase(speed)}.
                    {speed === "ZAP" ? " Zap is offered on eligible products only." : ""}
                  </li>
                ))}
              </ul>
            </>
          ),
        },
        {
          id: "how-it-works-prices",
          question: "Is the price in my cart final?",
          answer: (
            <p>
              Prices and totals are always shown before you pay, and you confirm each payment yourself. A
              price in your cart is a convenience, not a promise: it is checked again when you pay.
            </p>
          ),
        },
      ],
    },
    {
      id: "buying",
      title: "Buying and paying",
      items: [
        {
          id: "buying-methods",
          question: "Which payment methods can I use?",
          answer: (
            <p>
              Checkout offers the methods that are available at that moment: {METHOD_LABELS.BALANCE},{" "}
              {METHOD_LABELS.CARD}, {METHOD_LABELS.NET_BANKING} and {METHOD_LABELS.DELULUPAY_ID}. A method can
              be switched off for a while or have a limit per payment or per day; checkout says so instead of
              letting you fail at the end. Your attempts, successful or not, are listed under{" "}
              <a href="/account/payments">Payments</a> in your account.
            </p>
          ),
        },
        {
          id: "buying-pin",
          question: "How does my PIN work?",
          answer: (
            <p>
              The {METHOD_LABELS.CARD} is confirmed with a six-digit game PIN that you choose when you set up
              your account. Use a PIN only for this game: never the PIN of a real card or payment app.{" "}
              {DEFAULT_PIN_ATTEMPT_CONFIG.maxConsecutiveFailures} wrong PINs in a row lock card payments for{" "}
              {pinLockMinutes} minutes; other methods keep working. You can manage your card on the{" "}
              <a href="/account/cards">Cards</a> page.
            </p>
          ),
        },
        {
          id: "buying-codes",
          question: "Where do bank inbox codes arrive?",
          answer: (
            <p>
              {METHOD_LABELS.NET_BANKING} asks for a one-time code, and a {METHOD_LABELS.DELULUPAY_ID} payment
              sends an approval request. Both arrive in your <a href="/account/bank-inbox">Bank inbox</a>{" "}
              inside the app, never by text, email or notification. A code has {CHALLENGE_RULES.codeLength}{" "}
              digits, lasts {codeMinutes} minutes, works once and allows {CHALLENGE_RULES.tries} wrong tries
              for that payment. You can ask for a new one after {CHALLENGE_RULES.resendSeconds} seconds.
            </p>
          ),
        },
        {
          id: "buying-real-details",
          question: "Can I type my real card or bank details?",
          answer: (
            <Alert tone="info" title="Never type real payment details">
              No field on DeluluMart accepts a real card number, expiry date, CVV, UPI PIN or bank password.
              Checkout refuses text that looks like one. Your Delulu Card number is shown, never typed.
            </Alert>
          ),
        },
        {
          id: "buying-declined",
          question: "What if a payment does not go through?",
          answer: (
            <>
              <p>Each reason is shown in plain words, and every one means that no fictional money moved.</p>
              <dl className="flex flex-col gap-2">
                {DECLINES.map((code) => {
                  const reason = DECLINE_REASONS[code];
                  if (!reason) return null;
                  return (
                    <div key={code}>
                      <dt className="font-bold">{reason.title}</dt>
                      <dd className="text-fg-muted">{reason.message}</dd>
                    </div>
                  );
                })}
              </dl>
            </>
          ),
        },
        {
          id: "buying-coupons",
          question: "How do coupons work?",
          answer: (
            <p>
              Enter a coupon code in your cart. Its terms (percentage or amount off, a minimum spend, dates, a
              limit on uses) are shown with it. Public coupons are listed on shop pages and on the{" "}
              <a href="/deals">Deals</a> page.
            </p>
          ),
        },
      ],
    },
    {
      id: "delivery",
      title: "Delivery and tracking",
      items: [
        {
          id: "delivery-how",
          question: "How does delivery work?",
          answer: (
            <ul>
              <li>
                Each seller in your order gets its own shipment. You pick Standard, Express or Zap for each at
                checkout.
              </li>
              <li>
                Delivery is a simulation with fixed stages: placed, packed, shipped, out for delivery,
                delivered. It always completes. Nothing fails at random, and you cannot pay to speed an order
                up after placing it.
              </li>
            </ul>
          ),
        },
        {
          id: "delivery-tracking",
          question: "Where do I follow my order?",
          answer: (
            <p>
              Follow every shipment under <a href="/account/orders">Orders</a>. When it is delivered the item
              appears in your <a href="/account/collection">collection</a>.
            </p>
          ),
        },
        {
          id: "delivery-cost",
          question: "What does delivery cost?",
          answer: (
            <p>
              Standard delivery usually costs {formatInrExact(standardFee)} per seller, and some sellers offer
              it free on their products. The fee is shown before you pay.
            </p>
          ),
        },
        {
          id: "delivery-address",
          question: "Do I need a delivery address?",
          answer: (
            <p>
              A delivery address is optional. You can save a real address, or pick a fictional delivery spot
              from a list. Either way nothing is delivered there.
            </p>
          ),
        },
      ],
    },
    {
      id: "selling",
      title: "Selling on DeluluMart",
      items: [
        {
          id: "selling-access",
          question: "How do I get creator access and open a shop?",
          answer: (
            <p>
              Anyone can unlock <a href="/sell">creator access</a> by one of two routes: spend your balance
              down below ₹1 crore, or earn the Inventor Passport (a short quiz, saving three products and
              writing a private concept). You then register a shop with a one-time setup fee of fictional
              money, choose its handle and name, and open the Studio.
            </p>
          ),
        },
        {
          id: "selling-listings",
          question: "How do listings get published?",
          answer: (
            <p>
              You write a listing in the Studio. Its text is checked automatically and some listings are
              looked at by a person; the editor shows where yours stands. Only published listings appear in
              the store. If a listing is turned down or hidden, you can send an appeal from the Studio.
            </p>
          ),
        },
        {
          id: "selling-coupons",
          question: "Can I create coupons for my shop?",
          answer: (
            <p>
              You can create coupons for your shop: a percentage or an amount off, with an optional minimum
              spend, start and end dates and a limit on uses. A coupon can be public, so it is listed on your
              shop page and on Deals, or kept as a code you share yourself. The discount comes out of your
              proceeds.
            </p>
          ),
        },
        {
          id: "selling-sales",
          question: 'How do sale prices and the "Was" price work?',
          answer: (
            <>
              <p>
                You can put a published listing on sale at a lower price and end the sale whenever you like.
                While a sale runs, the list price cannot be edited.
              </p>
              <p>
                A struck-through &quot;Was&quot; price is shown only when it is honest: it is the lowest price
                the listing was published at in the last {REFERENCE_PRICE_RULES.lookbackDays} days, the
                listing has been published for at least {REFERENCE_PRICE_RULES.minHours} hours in that time,
                and that price is higher than today&apos;s. Otherwise only the current price is shown. The
                Studio tells you in advance whether a sale price will show a &quot;Was&quot; price.
              </p>
            </>
          ),
        },
        {
          id: "selling-free-delivery",
          question: "Can I offer free delivery?",
          answer: (
            <p>
              You can offer free Standard delivery on a product; you then pay the delivery fee out of your
              proceeds. That only works when the price is high enough to cover it. With the usual{" "}
              {DEFAULT_PRICING_CONFIG.feePercent}% marketplace fee and a {formatInrExact(standardFee)}{" "}
              Standard fee
              {freeDeliveryMinimum === null
                ? " no price can cover it"
                : `, the minimum price is ${formatInrExact(freeDeliveryMinimum)}`}
              . The Studio shows the exact minimum for your shop, and refuses a price that is too low.
            </p>
          ),
        },
      ],
    },
    {
      id: "reviews",
      title: "Reviews",
      items: [
        {
          id: "reviews-who",
          question: "Who can write a review?",
          answer: (
            <p>
              Only a person who owns a product can review it, once, and never the owner of the selling shop.
            </p>
          ),
        },
        {
          id: "reviews-what",
          question: "What is in a review?",
          answer: (
            <p>
              A review is a rating from {REVIEW_RULES.rating.min} to {REVIEW_RULES.rating.max}, with an
              optional title (up to {REVIEW_RULES.titleMaxChars} characters) and text (up to{" "}
              {REVIEW_RULES.bodyMaxChars}). You can edit or delete your review later; an edited review shows
              &quot;Edited&quot;.
            </p>
          ),
        },
        {
          id: "reviews-screening",
          question: "Are reviews screened?",
          answer: (
            <p>
              Reviews are screened. One that is refused says which part to change, and no review is posted
              with links, brand-like text or shouting.
            </p>
          ),
        },
        {
          id: "reviews-visible",
          question: "When is my review visible, and who sees my name?",
          answer: (
            <>
              <p>
                A new review is visible to others from the next day. You see it straight away, marked
                &quot;Visible to others from tomorrow&quot;. Public reviews show the day, not the time, so a
                review cannot be matched to an order.
              </p>
              <p>Reviews show your public handle if you set one, plus a &quot;Verified owner&quot; badge.</p>
            </>
          ),
        },
        {
          id: "reviews-hidden",
          question: "Can a review be hidden?",
          answer: (
            <p>
              The marketplace administrator can hide a review that breaks the rules, with a recorded reason,
              and can restore it. A hidden review leaves the list and the average; its author still sees it,
              with the reason.
            </p>
          ),
        },
      ],
    },
    {
      id: "account",
      title: "Your account and privacy",
      items: [
        {
          id: "account-addresses",
          question: "Who can see my addresses?",
          answer: (
            <p>
              <strong>Addresses are private.</strong> A saved address is stored encrypted and only you can see
              it. Sellers never see your address, or any location, for an order. You can keep up to five and
              delete any of them; deleting one removes it from past orders too.
            </p>
          ),
        },
        {
          id: "account-research",
          question: "How is my play used for research?",
          answer: (
            <p>
              <strong>Research.</strong> Play is analysed in de-identified form for research and product
              experiments. If you do not want your play included, switch on &quot;Opt out of research about
              how people play&quot; on your <a href="/account/profile">Profile</a>. Playing is unaffected.
            </p>
          ),
        },
        {
          id: "account-reporting",
          question: "How do I report a problem or block a shop?",
          answer: (
            <p>
              <strong>Reporting.</strong> Use the Report button on a product page or a shop page to tell us
              about something that breaks the rules. You get a case reference, and your cases are listed under{" "}
              <a href="/account/reports">Reports</a>. You can block a shop from its page; blocked shops are
              listed under <a href="/account/blocks">Blocked shops</a>.
            </p>
          ),
        },
        {
          id: "account-policies",
          question: "Where are the terms and privacy notice?",
          answer: (
            <p>
              <strong>Policies.</strong> The terms, privacy notice and research notice are drafts that are not
              yet in force: <a href="/legal/terms">Terms of use</a>,{" "}
              <a href="/legal/privacy">Privacy notice</a> and <a href="/legal/research">Research use</a>.
            </p>
          ),
        },
      ],
    },
  ];
}

/** The topics with each answer's plain words worked out, once, for search and the FAQPage data. */
export function helpTopics(): FaqTopic[] {
  return authoredTopics().map((topic) => ({
    ...topic,
    items: topic.items.map((item): FaqQuestion => ({ ...item, text: plainText(item.answer) })),
  }));
}

/**
 * The help centre: accordions grouped by topic with a client-side "Search help" filter, and the
 * FAQPage data (JSON-LD) for the same questions and answers.
 */
export function HelpArticle() {
  const topics = helpTopics();
  const entries = topics.flatMap((topic) =>
    topic.items.map((item) => ({ question: item.question, answer: item.text })),
  );
  return (
    <>
      <JsonLd data={faqJsonLd(entries)} />
      <FaqBrowser topics={topics} />
    </>
  );
}

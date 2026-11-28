/**
 * The public "Contact us" form (wave 2; docs/decisions.md #27). Pure: the fixed topics, the shape
 * rules of the message and its screening. The web server checks here before the database (migration
 * 0152), which checks the shape again and refuses link-like text, contact details and long digit
 * runs as a backstop, so the stored message never holds an address, phone or card number.
 *
 * Screening: a message the shared rules REJECT (a link, an email, a phone or card number, payment
 * words, a blocked term, hidden characters) is refused with [{field, code}] reasons and no text
 * echoed. A message that only needs a human look (brand-like or official-sounding words, shouting,
 * watch words) is accepted and stored with those codes as flags for the Super Admin: a support
 * message may well name another shop.
 */
import { DomainError } from "../errors/index";
import { type ScreenCode, screenText } from "../screening/index";

export const CONTACT_TOPICS = ["ORDER", "PAYMENT", "SELLING", "ACCOUNT", "BUG", "FEEDBACK", "OTHER"] as const;
export type ContactTopic = (typeof CONTACT_TOPICS)[number];

export const CONTACT_TOPIC_LABELS: Readonly<Record<ContactTopic, string>> = {
  ORDER: "An order or delivery",
  PAYMENT: "Payments and DeluluPay",
  SELLING: "Selling and the studio",
  ACCOUNT: "My account",
  BUG: "Something is broken",
  FEEDBACK: "Ideas and feedback",
  OTHER: "Something else",
};

/**
 * Tunables (CLAUDE.md invariant 10). The database reads `contact_body_max_chars`,
 * `contact_messages_per_account_per_day` and `contact_guest_messages_per_hour` with these defaults,
 * clamped; a database test checks they agree. The web server's per-address and per-account limits
 * are in SERVER_CONFIG.rateLimit (contactAddress, contactActor).
 */
export const CONTACT_RULES = {
  bodyMaxChars: 1000,
  /** Messages one signed-in account may send in 24 hours (database backstop). */
  perAccountPerDay: 5,
  /** Messages all signed-out visitors together may send in an hour (database flood backstop). */
  guestPerHour: 100,
  /** A reply address: the usual email upper bound. */
  emailMaxChars: 254,
  /** Messages per console page. */
  adminPageSize: 50,
} as const;

/** Codes stored with an accepted message for the Super Admin's attention (never a reason to refuse). */
export const CONTACT_FLAG_CODES = [
  "OFFICIAL",
  "BRAND",
  "CAPS",
  "WATCH",
] as const satisfies readonly ScreenCode[];
export type ContactFlag = (typeof CONTACT_FLAG_CODES)[number];

export function isContactTopic(value: unknown): value is ContactTopic {
  return typeof value === "string" && (CONTACT_TOPICS as readonly string[]).includes(value);
}

export interface ContactProblem {
  field: "topic" | "message";
  code: string;
}

export type ContactCheck =
  | { ok: true; value: { topic: ContactTopic; message: string; flags: ContactFlag[] } }
  | { ok: false; problems: ContactProblem[] };

const chars = (s: string): number => [...s].length;

export function checkContactMessage(input: { topic: unknown; message: string }): ContactCheck {
  const problems: ContactProblem[] = [];
  if (!isContactTopic(input.topic)) problems.push({ field: "topic", code: "UNKNOWN" });
  const message = input.message.trim();
  if (message === "") problems.push({ field: "message", code: "REQUIRED" });
  else if (chars(message) > CONTACT_RULES.bodyMaxChars) problems.push({ field: "message", code: "TOO_LONG" });
  else if (/\p{Cc}/u.test(message.replaceAll("\n", "")))
    problems.push({ field: "message", code: "CONTROL_CHARACTERS" });
  if (problems.length > 0) return { ok: false, problems };
  const screened = screenText({ message });
  if (screened.verdict === "REJECT") {
    return {
      ok: false,
      problems: [...new Set(screened.reasons.map((r) => r.code))].map((code) => ({ field: "message", code })),
    };
  }
  const flags = [
    ...new Set(
      screened.reasons
        .map((r) => r.code)
        .filter((c): c is ContactFlag => (CONTACT_FLAG_CODES as readonly string[]).includes(c)),
    ),
  ];
  return { ok: true, value: { topic: input.topic as ContactTopic, message, flags } };
}

export function requireContactMessage(input: { topic: unknown; message: string }): {
  topic: ContactTopic;
  message: string;
  flags: ContactFlag[];
} {
  const r = checkContactMessage(input);
  if (!r.ok) throw new DomainError("VALIDATION_FAILED", "Some fields need changes.", { reasons: r.problems });
  return r.value;
}

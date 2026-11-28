/**
 * The Super Admin's store announcement ("store news", wave 2; docs/decisions.md #27). Pure: the
 * shape rules of the text, the optional link (an internal path only) and the optional end date.
 * The web server checks and screens here (screenText: anything not OK is refused); the database
 * (migration 0151) checks the shape again with a link and contact-detail backstop when the action is
 * proposed and again when it runs through the 24-hour delayed queue (decision #16).
 */
import { DomainError } from "../errors/index";
import { screenText } from "../screening/index";

/**
 * Tunables (CLAUDE.md invariant 10). The database reads `store_news_max_chars` and
 * `store_news_max_days` with these defaults, clamped (max chars 20..160, days 1..365); a database
 * test checks they agree.
 */
export const STORE_NEWS_RULES = {
  maxChars: 160,
  /** An end date is at most this many days after the proposal. */
  maxDays: 90,
  linkMaxChars: 200,
} as const;

export type StoreNewsField = "text" | "link" | "endsAt";
export interface StoreNewsProblem {
  field: StoreNewsField;
  code: string;
}

const chars = (s: string): number => [...s].length;

/**
 * An internal path: one leading slash, then path characters only (letters, digits, - _ . ~ /), no
 * "//", no "..", no query, fragment, scheme or host, and never the API. So a link can only lead to
 * a page of this site.
 */
export function isInternalPath(value: string): boolean {
  if (value.length < 1 || value.length > STORE_NEWS_RULES.linkMaxChars) return false;
  if (!/^\/[A-Za-z0-9._~/-]*$/.test(value)) return false;
  if (value.includes("//") || value.split("/").some((seg) => seg === ".." || seg === ".")) return false;
  return !/^\/api(\/|$)/i.test(value);
}

export interface StoreNewsInput {
  text: string;
  link?: string | null | undefined;
  /** ISO date and time with a zone, or null for no end. */
  endsAt?: string | null | undefined;
}

export interface StoreNews {
  text: string;
  link: string | null;
  endsAt: string | null;
}

/**
 * Checks and screens a proposal. `nowMs` is injected; an end date must be after the delay is over
 * (`earliestEndMs`) and at most `maxDays` after now.
 */
export function checkStoreNews(
  input: StoreNewsInput,
  clock: { nowMs: number; earliestEndMs: number },
): { ok: true; value: StoreNews } | { ok: false; problems: StoreNewsProblem[] } {
  const problems: StoreNewsProblem[] = [];
  const text = input.text.trim();
  if (text === "") problems.push({ field: "text", code: "REQUIRED" });
  else if (chars(text) > STORE_NEWS_RULES.maxChars) problems.push({ field: "text", code: "TOO_LONG" });
  else if (/\p{Cc}/u.test(text)) problems.push({ field: "text", code: "CONTROL_CHARACTERS" });
  const link =
    input.link === undefined || input.link === null || input.link.trim() === "" ? null : input.link.trim();
  if (link !== null && !isInternalPath(link)) problems.push({ field: "link", code: "NOT_INTERNAL" });
  let endsAt: string | null = null;
  if (input.endsAt !== undefined && input.endsAt !== null && input.endsAt !== "") {
    const ms = Date.parse(input.endsAt);
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(input.endsAt);
    if (!iso || !Number.isFinite(ms)) problems.push({ field: "endsAt", code: "INVALID" });
    else if (ms <= clock.earliestEndMs) problems.push({ field: "endsAt", code: "TOO_SOON" });
    else if (ms > clock.nowMs + STORE_NEWS_RULES.maxDays * 86_400_000)
      problems.push({ field: "endsAt", code: "TOO_LATE" });
    else endsAt = new Date(ms).toISOString();
  }
  if (problems.length > 0) return { ok: false, problems };
  const screened = screenText({ text });
  if (screened.verdict !== "OK") {
    return { ok: false, problems: screened.reasons.map((r) => ({ field: "text", code: r.code })) };
  }
  return { ok: true, value: { text, link, endsAt } };
}

/** The checked proposal, or VALIDATION_FAILED with `details.reasons` ([{field, code}] only; no text echoed). */
export function requireStoreNews(
  input: StoreNewsInput,
  clock: { nowMs: number; earliestEndMs: number },
): StoreNews {
  const r = checkStoreNews(input, clock);
  if (!r.ok) throw new DomainError("VALIDATION_FAILED", "Some fields need changes.", { reasons: r.problems });
  return r.value;
}

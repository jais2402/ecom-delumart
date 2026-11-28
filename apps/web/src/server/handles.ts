import "./server-only";
import { randomInt } from "node:crypto";
import {
  type HandleProblem,
  screenText,
  suggestHandleCandidates,
  suggestNearHandles,
  validateHandle,
} from "@delulu/core";
import { filterAvailableHandles, type HandleAvailability, handleAvailability } from "@delulu/db/runtime";
import { SERVER_CONFIG } from "./config";
import { webPool } from "./db";

/** The answer of the check: what failed, and nothing about who holds a taken handle. */
export type HandleCheck =
  | { available: true }
  | { available: false; reason: "INVALID"; problem: HandleProblem }
  | { available: false; reason: "NOT_ALLOWED" | "TAKEN" | "DELULUPAY_ID" };

/** Words for the player; the codes above are for programs. */
export const HANDLE_REASON_MESSAGES = {
  INVALID: "A username is 3 to 24 lowercase letters, numbers and single hyphens.",
  NOT_ALLOWED: "That username is not allowed. Try another one.",
  TAKEN: "That username is taken. Try another one.",
  DELULUPAY_ID: "That looks like a DeluluPay ID. Pick another username.",
} as const;

/**
 * The rules that need no database, in the one place both routes use: the shared format and
 * reserved/look-alike rules (validateHandle), then the text screen every public text goes through.
 * Null when the handle may go on to the database.
 */
/** The shape of the random DeluluPay ids older accounts were given (`dm-` and ten letters); the database refuses it too. */
const DELULUPAY_ID_SHAPE = /^dm-[a-z]{10}$/;

export function localHandleCheck(handle: string): Exclude<HandleCheck, { available: true }> | null {
  if (DELULUPAY_ID_SHAPE.test(handle)) return { available: false, reason: "DELULUPAY_ID" };
  const checked = validateHandle(handle);
  if (!checked.ok) {
    return checked.code === "RESERVED"
      ? { available: false, reason: "NOT_ALLOWED" }
      : { available: false, reason: "INVALID", problem: checked.code };
  }
  if (screenText({ handle }).verdict !== "OK") return { available: false, reason: "NOT_ALLOWED" };
  return null;
}

const asCheck = (answer: HandleAvailability): HandleCheck => {
  if (answer === "AVAILABLE") return { available: true };
  if (answer === "INVALID") return { available: false, reason: "INVALID", problem: "BAD_CHARACTERS" };
  return { available: false, reason: answer };
};

/** The whole read-only check for the signed-in session: local rules, then the database (limited per account there). */
export async function checkHandle(authSessionId: string, handle: string): Promise<HandleCheck> {
  const local = localHandleCheck(handle);
  if (local !== null) return local;
  return asCheck(await handleAvailability(webPool(), { authSessionId, handle }));
}

/**
 * A few available suggestions: up to `nearShown` close to what the player typed (their own text plus a short
 * number) and up to `wordsShown` from the configured word list and a random number. Nothing from the
 * account (email, phone, name) is ever used; every candidate is checked for availability by the database
 * before it is shown. `random` is injected for tests.
 */
export async function suggestHandles(
  authSessionId: string,
  typed = "",
  random: (maxExclusive: number) => number = randomInt,
): Promise<string[]> {
  const cfg = SERVER_CONFIG.handleSuggestions;
  const clean = (list: string[]) => list.filter((h) => localHandleCheck(h) === null);
  const near = clean(suggestNearHandles(typed, random, cfg.nearCandidates));
  const words = clean(suggestHandleCandidates(cfg, random, cfg.candidates)).filter((h) => !near.includes(h));
  const candidates = [...near, ...words].slice(0, cfg.maxCandidates);
  if (candidates.length === 0) return [];
  const available = new Set(await filterAvailableHandles(webPool(), { authSessionId, candidates }));
  return [
    ...near.filter((h) => available.has(h)).slice(0, cfg.nearShown),
    ...words.filter((h) => available.has(h)).slice(0, cfg.wordsShown),
  ];
}

/**
 * Suggested handles for onboarding (owner request "Get the handle name in the onboarding").
 *
 * A suggestion is a configured word, a hyphen and a number: `otter-482`. Nothing about the player
 * goes in (no email, phone, name or birthdate), because the function has no parameter that could
 * carry one: only the configuration and an injected random source. Pure: the caller supplies the
 * randomness (`randomInt(maxExclusive)` returns an integer in [0, maxExclusive)).
 *
 * Every candidate passes validateHandle, so a reserved name or look-alike never leaves here; the
 * database still decides availability (core.filter_available_handles, migration 0140).
 */
import { DomainError } from "../errors/index";
import { validateHandle } from "../screening/index";

export type HandleSuggestionConfig = {
  /** Lower-case a-z words, from configuration. */
  words: readonly string[];
  /** Smallest and largest number appended (inclusive). */
  minNumber: number;
  maxNumber: number;
};

/** Attempts per wanted handle before giving up (a tiny configuration cannot make many). */
const ATTEMPTS_PER_HANDLE = 20;

/** Up to `count` distinct, well-formed handle candidates. Fewer when the configuration cannot make that many. */
export function suggestHandleCandidates(
  config: HandleSuggestionConfig,
  randomInt: (maxExclusive: number) => number,
  count: number,
): string[] {
  if (
    !Number.isInteger(config.minNumber) ||
    !Number.isInteger(config.maxNumber) ||
    config.minNumber < 0 ||
    config.maxNumber < config.minNumber ||
    config.words.some((w) => !/^[a-z]{2,12}$/.test(w))
  ) {
    throw new DomainError("VALIDATION_FAILED", "handle suggestion configuration is not valid");
  }
  const out: string[] = [];
  if (config.words.length === 0 || count <= 0) return out;
  const span = config.maxNumber - config.minNumber + 1;
  for (let i = 0; i < count * ATTEMPTS_PER_HANDLE && out.length < count; i++) {
    const word = config.words[randomInt(config.words.length)];
    if (word === undefined) continue;
    const handle = `${word}-${config.minNumber + randomInt(span)}`;
    if (out.includes(handle) || !validateHandle(handle).ok) continue;
    out.push(handle);
  }
  return out;
}

/** Most characters of the player's own text kept before the number is added. */
const NEAR_BASE_MAX = 20;
const NEAR_BASE_MIN = 2;
const NEAR_NUMBER_MAX = 99;

/**
 * Up to `count` distinct candidates close to what the player typed: their own text (cleaned to a-z, 0-9
 * and inner hyphens) plus a short number, with or without a hyphen. The only input is the player's own
 * typed text, never their email, phone or name from the account. Text that is too short, or that is
 * refused by validateHandle once a number is added to it, yields nothing.
 */
export function suggestNearHandles(
  typed: string,
  randomInt: (maxExclusive: number) => number,
  count: number,
): string[] {
  const base = typed
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, NEAR_BASE_MAX)
    .replace(/-$/, "");
  const out: string[] = [];
  if (base.length < NEAR_BASE_MIN || count <= 0) return out;
  for (let i = 0; i < count * ATTEMPTS_PER_HANDLE && out.length < count; i++) {
    const number = 1 + randomInt(NEAR_NUMBER_MAX);
    const handle = randomInt(2) === 0 ? `${base}${number}` : `${base}-${number}`;
    if (out.includes(handle) || !validateHandle(handle).ok) continue;
    out.push(handle);
  }
  return out;
}

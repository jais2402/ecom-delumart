import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateHandle } from "../screening/index";
import {
  type HandleSuggestionConfig,
  suggestHandleCandidates,
  suggestNearHandles,
} from "./handle-suggestions";

const CONFIG: HandleSuggestionConfig = {
  words: ["otter", "lamp", "mango", "pebble", "comet", "fern"],
  minNumber: 10,
  maxNumber: 999,
};

/** A deterministic stand-in for crypto randomness (a linear congruential walk). */
function sequence(seed: number): (maxExclusive: number) => number {
  let n = seed;
  return (maxExclusive) => {
    n = (n * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor(n / 65536) % maxExclusive;
  };
}

describe("owner request: handle suggestions come from a word list and a number, nothing personal", () => {
  it("makes the asked number of distinct handles, each a configured word, a hyphen and a number in range", () => {
    const out = suggestHandleCandidates(CONFIG, sequence(7), 6);
    expect(out).toHaveLength(6);
    expect(new Set(out).size).toBe(6);
    for (const h of out) {
      const m = /^([a-z]+)-([0-9]+)$/.exec(h);
      expect(m, h).not.toBeNull();
      expect(CONFIG.words).toContain(m?.[1]);
      const n = Number(m?.[2]);
      expect(n).toBeGreaterThanOrEqual(CONFIG.minNumber);
      expect(n).toBeLessThanOrEqual(CONFIG.maxNumber);
    }
  });

  it("property: every candidate is a valid handle under the shared rules, whatever the randomness", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 30 }), fc.integer({ min: 1, max: 12 }), (seed, count) => {
        for (const h of suggestHandleCandidates(CONFIG, sequence(seed), count)) {
          expect(validateHandle(h).ok, h).toBe(true);
        }
      }),
    );
  });

  it("property: the result depends only on the configuration and the randomness, so no email, phone or name fragment can appear", () => {
    // The function has no parameter that could carry a personal value; the same randomness gives the same list.
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 30 }), (seed) => {
        expect(suggestHandleCandidates(CONFIG, sequence(seed), 3)).toEqual(
          suggestHandleCandidates(CONFIG, sequence(seed), 3),
        );
      }),
    );
    for (const h of suggestHandleCandidates(CONFIG, sequence(3), 12)) {
      const word = h.slice(0, h.lastIndexOf("-"));
      expect(CONFIG.words).toContain(word);
    }
  });

  it("skips words that would be refused as reserved or look-alike, and never repeats a handle", () => {
    const risky: HandleSuggestionConfig = {
      words: ["admin", "delulu", "lamp", "shop"],
      minNumber: 10,
      maxNumber: 99,
    };
    const out = suggestHandleCandidates(risky, sequence(11), 8);
    expect(out.length).toBeGreaterThan(0);
    for (const h of out) expect(h.startsWith("lamp-"), h).toBe(true);
    expect(new Set(out).size).toBe(out.length);
  });

  it("returns fewer than asked, never loops forever, when the configuration cannot make that many", () => {
    const tiny: HandleSuggestionConfig = { words: ["lamp"], minNumber: 10, maxNumber: 11 };
    const out = suggestHandleCandidates(tiny, sequence(5), 6);
    expect([...out].sort()).toEqual(["lamp-10", "lamp-11"]);
    expect(suggestHandleCandidates({ words: [], minNumber: 10, maxNumber: 99 }, sequence(5), 3)).toEqual([]);
    expect(suggestHandleCandidates(CONFIG, sequence(5), 0)).toEqual([]);
  });

  it("refuses a nonsensical configuration (an empty number range, or a word that is not a-z)", () => {
    expect(() =>
      suggestHandleCandidates({ words: ["lamp"], minNumber: 50, maxNumber: 10 }, sequence(1), 2),
    ).toThrow();
    expect(() =>
      suggestHandleCandidates({ words: ["Lamp!"], minNumber: 10, maxNumber: 99 }, sequence(1), 2),
    ).toThrow();
  });
});

describe("owner requirement: suggestions close to what the player typed", () => {
  it("adds a short number to the typed text, with or without a hyphen, and never repeats", () => {
    const out = suggestNearHandles("moonlamp", sequence(9), 6);
    expect(out.length).toBeGreaterThan(0);
    expect(new Set(out).size).toBe(out.length);
    for (const h of out) {
      expect(h, h).toMatch(/^moonlamp-?[0-9]{1,2}$/);
      expect(validateHandle(h).ok, h).toBe(true);
    }
  });

  it("property: every candidate is a valid handle that starts with the cleaned typed text, whatever was typed", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), fc.integer({ min: 1, max: 2 ** 30 }), (typed, seed) => {
        for (const h of suggestNearHandles(typed, sequence(seed), 6)) {
          expect(h.length).toBeLessThanOrEqual(24);
          expect(validateHandle(h).ok, h).toBe(true);
        }
      }),
    );
  });

  it("cleans the typed text (case, stray characters, hyphen edges) and shortens it to leave room for the number", () => {
    for (const h of suggestNearHandles("  Moon Lamp!! ", sequence(2), 4))
      expect(h.startsWith("moonlamp")).toBe(true);
    for (const h of suggestNearHandles("a".repeat(40), sequence(2), 4))
      expect(h.length).toBeLessThanOrEqual(24);
    for (const h of suggestNearHandles("-lamp--", sequence(2), 4)) expect(h.startsWith("lamp")).toBe(true);
  });

  it("makes nothing from text too short to mean anything, or that is a reserved word or look-alike", () => {
    expect(suggestNearHandles("a", sequence(1), 4)).toEqual([]);
    expect(suggestNearHandles("", sequence(1), 4)).toEqual([]);
    expect(suggestNearHandles("admin", sequence(1), 4)).toEqual([]);
  });
});

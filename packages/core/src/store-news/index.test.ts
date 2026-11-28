import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DomainError } from "../errors/index";
import { checkStoreNews, isInternalPath, requireStoreNews, STORE_NEWS_RULES } from "./index";

const NOW = Date.parse("2026-11-28T10:00:00Z");
const clock = { nowMs: NOW, earliestEndMs: NOW + 86_400_000 };

describe("store news (decision 27)", () => {
  it("wave 2: a short announcement with an internal link and an end date is accepted, trimmed", () => {
    const r = requireStoreNews(
      {
        text: "  Winter sale week: new rails every morning.  ",
        link: "/deals",
        endsAt: "2026-12-10T00:00:00Z",
      },
      clock,
    );
    expect(r).toEqual({
      text: "Winter sale week: new rails every morning.",
      link: "/deals",
      endsAt: "2026-12-10T00:00:00.000Z",
    });
  });

  it(`wave 2: the text is required and at most ${STORE_NEWS_RULES.maxChars} characters`, () => {
    expect(checkStoreNews({ text: "   " }, clock)).toMatchObject({
      ok: false,
      problems: [{ code: "REQUIRED" }],
    });
    expect(checkStoreNews({ text: "a".repeat(161) }, clock)).toMatchObject({
      ok: false,
      problems: [{ field: "text", code: "TOO_LONG" }],
    });
    expect(checkStoreNews({ text: "a".repeat(160) }, clock).ok).toBe(true);
  });

  it("wave 2: the text goes through the shared screening; links, emails and phone numbers are refused, no text echoed", () => {
    for (const text of ["Visit www.example.com now", "Write to news@example.com", "Call 98765 43210"]) {
      const r = checkStoreNews({ text }, clock);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(text);
    }
    expect(() => requireStoreNews({ text: "SHOUTING ABOUT EVERYTHING TODAY" }, clock)).toThrow(DomainError);
  });

  it("wave 2: the link is an internal path only", () => {
    for (const ok of [
      "/",
      "/deals",
      "/c/food-fantasies",
      "/help",
      "/p/0192f1e2-aaaa-7bbb-8ccc-123456789abc",
    ]) {
      expect(isInternalPath(ok)).toBe(true);
    }
    for (const bad of [
      "https://example.com",
      "//example.com",
      "deals",
      "/deals?x=1",
      "/deals#top",
      "/../etc",
      "/a/./b",
      "/api/v1/wallet",
      "/API",
      "javascript:alert(1)",
      "/a b",
      `/${"a".repeat(200)}`,
    ]) {
      expect(isInternalPath(bad)).toBe(false);
    }
  });

  it("wave 2: an end date must fall after the delay and within the maximum days", () => {
    expect(checkStoreNews({ text: "Hello", endsAt: "2026-11-28T12:00:00Z" }, clock)).toMatchObject({
      problems: [{ field: "endsAt", code: "TOO_SOON" }],
    });
    expect(checkStoreNews({ text: "Hello", endsAt: "2027-06-01T00:00:00Z" }, clock)).toMatchObject({
      problems: [{ field: "endsAt", code: "TOO_LATE" }],
    });
    expect(checkStoreNews({ text: "Hello", endsAt: "next week" }, clock)).toMatchObject({
      problems: [{ field: "endsAt", code: "INVALID" }],
    });
  });

  it("property: an accepted link never leaves the site (starts with one slash, no scheme, host, query or dot segment)", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (s) => {
        if (isInternalPath(s)) {
          expect(s.startsWith("/")).toBe(true);
          expect(s.startsWith("//")).toBe(false);
          expect(/[:?#\\\s]/.test(s)).toBe(false);
          expect(s.split("/")).not.toContain("..");
        }
      }),
    );
  });
});

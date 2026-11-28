import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DomainError } from "../errors/index";
import { NOT_A_CARD_NUMBER } from "../screening/attack-cases";
import {
  CONTACT_FLAG_CODES,
  CONTACT_RULES,
  CONTACT_TOPICS,
  checkContactMessage,
  requireContactMessage,
} from "./index";

describe("contact messages (decision 27)", () => {
  it("wave 2: a plain message on a fixed topic is accepted, trimmed, with no flags", () => {
    expect(
      requireContactMessage({ topic: "ORDER", message: "  My parcel took the scenic route.  " }),
    ).toEqual({
      topic: "ORDER",
      message: "My parcel took the scenic route.",
      flags: [],
    });
  });

  it("wave 2: an unknown topic, an empty or an over-long message is refused", () => {
    expect(checkContactMessage({ topic: "SPAM", message: "hi" })).toMatchObject({
      ok: false,
      problems: [{ field: "topic", code: "UNKNOWN" }],
    });
    expect(checkContactMessage({ topic: "OTHER", message: " " })).toMatchObject({
      problems: [{ field: "message", code: "REQUIRED" }],
    });
    expect(
      checkContactMessage({ topic: "OTHER", message: "x".repeat(CONTACT_RULES.bodyMaxChars + 1) }),
    ).toMatchObject({ problems: [{ field: "message", code: "TOO_LONG" }] });
    expect(checkContactMessage({ topic: "OTHER", message: "x".repeat(CONTACT_RULES.bodyMaxChars) }).ok).toBe(
      true,
    );
  });

  it("wave 2: contact details, links and card numbers are refused by the shared screening, never echoed (invariants 7 and 8)", () => {
    for (const message of [
      "Reach me at someone@example.com",
      "My number is 98765 43210",
      `Card ${NOT_A_CARD_NUMBER} was charged`,
      "See https://example.com",
    ]) {
      const r = checkContactMessage({ topic: "PAYMENT", message });
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(message);
    }
    expect(() => requireContactMessage({ topic: "OTHER", message: "write to a@b.co" })).toThrow(DomainError);
  });

  it("wave 2: words that only need a human look are accepted and kept as flags", () => {
    const r = requireContactMessage({ topic: "FEEDBACK", message: "THIS IS SO MUCH BETTER THAN BEFORE" });
    expect(r.flags).toContain("CAPS");
  });

  it("property: an accepted message's flags are only the review codes, never a reject code", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...CONTACT_TOPICS),
        fc.string({ minLength: 1, maxLength: 200 }),
        (topic, message) => {
          const r = checkContactMessage({ topic, message });
          if (r.ok) for (const f of r.value.flags) expect(CONTACT_FLAG_CODES).toContain(f);
        },
      ),
    );
  });
});

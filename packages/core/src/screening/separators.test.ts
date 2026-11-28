import { describe, expect, it } from "vitest";
import { screenText } from "./index";
import { SEPARATOR_ACCEPTS, SEPARATOR_REJECTS } from "./separator-cases";

const codes = (text: string) => screenText({ t: text }).reasons.map((r) => r.code);

/**
 * Wave 2 review, M1 and m1 (decision #27): long digit runs across any punctuation, an explicit
 * CVV/PIN/OTP with its digits, and spelled-out links. The same rules are the SQL backstop of
 * migration 0153 (core.has_long_digit_run, core.has_payment_code, core.has_spelled_link).
 */
describe("screenText: digit runs, payment codes and spelled links (wave 2 review M1, m1)", () => {
  it.each(SEPARATOR_REJECTS)("M1/m1: %s is refused (%s)", (text, code) => {
    expect(screenText({ t: text }).verdict).toBe("REJECT");
    expect(codes(text)).toContain(code);
  });

  it.each(SEPARATOR_ACCEPTS)("M1/m1: legitimate text passes: %s", (text) => {
    expect(codes(text).filter((c) => ["PHONE", "PAYMENT", "LINK", "EMAIL"].includes(c))).toEqual([]);
  });
});

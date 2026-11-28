import { screenText } from "@delulu/core";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEPARATOR_ACCEPTS, SEPARATOR_REJECTS } from "../../core/src/screening/separator-cases";
import { createTestDatabase, type TestDatabase } from "./helpers";

/**
 * Wave 2 review M1 and m1 (migration 0153; decision #27): the shared SQL rules behind every text
 * backstop agree with screenText in core, and the moderation reason (core.admin_reason, 0037) uses them.
 */
describe("text backstops: digit runs, payment codes, spelled links (migration 0153)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;

  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool;
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });

  const sql = async (text: string) =>
    (
      await pool.query<{ run: boolean; pay: boolean; link: boolean }>(
        "SELECT core.has_long_digit_run($1) AS run, core.has_payment_code($1) AS pay, core.has_spelled_link($1) AS link",
        [text],
      )
    ).rows[0];

  it("wave 2 review M1/m1: every refused case trips one of the SQL rules; every legitimate case trips none", async () => {
    for (const [text, code] of SEPARATOR_REJECTS) {
      const r = await sql(text);
      const hit = code === "PHONE" ? r?.run : code === "PAYMENT" ? r?.pay : r?.link;
      expect(hit, text).toBe(true);
    }
    for (const text of SEPARATOR_ACCEPTS)
      expect(await sql(text), text).toEqual({ run: false, pay: false, link: false });
  });

  it("property: the SQL digit-run and payment-code rules agree with screenText's PHONE and PAYMENT codes", async () => {
    const piece = fc.constantFrom(
      "1",
      "23",
      "4567",
      "98765",
      " ",
      "  ",
      ",",
      "_",
      ";",
      "-",
      "/",
      "(",
      ")",
      ".",
      "|",
      "#",
      "*",
      "₹",
      "x",
      "q",
      "cvv",
      "pin",
      "otp",
      " is ",
      "z",
    );
    await fc.assert(
      fc.asyncProperty(fc.array(piece, { maxLength: 14 }), async (parts) => {
        const text = parts.join("");
        const codes = screenText({ t: text }).reasons.map((r) => r.code);
        const r = await sql(text);
        expect(r?.run, JSON.stringify(text)).toBe(codes.includes("PHONE"));
        expect(r?.pay, JSON.stringify(text)).toBe(codes.includes("PAYMENT"));
      }),
      { numRuns: 400 },
    );
  });

  it("wave 2 review M1: a moderation reason with a number behind punctuation or a CVV is refused; ordinary reasons pass", async () => {
    const reason = (text: string) =>
      pool.query("SELECT core.admin_reason($1)", [text]).then(
        () => "ok",
        (e: { hint?: string }) => e.hint ?? "error",
      );
    expect(await reason("Contact 98765_43210 for details")).toBe("VALIDATION_FAILED");
    expect(await reason("Card 4111,1111,1111,1111 in the text")).toBe("VALIDATION_FAILED");
    expect(await reason("Hidden because the cvv 123 was posted")).toBe("VALIDATION_FAILED");
    expect(await reason("Price above ₹1,99,999, rule 12/10/2026")).toBe("ok");
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { csvCell, paiseDecimal, toCsv } from "./index";

describe("US-45: seller CSV exports", () => {
  it("writes money as exact decimal rupees from integer paise", () => {
    expect(paiseDecimal(0n)).toBe("0.00");
    expect(paiseDecimal(5n)).toBe("0.05");
    expect(paiseDecimal(10_000n)).toBe("100.00");
    expect(paiseDecimal(10_000_000_000_000n)).toBe("100000000000.00");
    expect(paiseDecimal(-150n)).toBe("-1.50");
  });

  it("property: the decimal form of any paise amount parses back to the same integer", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 18n), max: 10n ** 18n }), (p) => {
        const text = paiseDecimal(p);
        const negative = text.startsWith("-");
        const [whole = "", frac = ""] = text.replace("-", "").split(".");
        expect(frac).toHaveLength(2);
        const back = BigInt(whole) * 100n + BigInt(frac);
        expect(negative ? -back : back).toBe(p);
      }),
    );
  });

  it("quotes cells with commas, quotes and line breaks (RFC 4180)", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("neutralises spreadsheet formulas in text cells", () => {
    for (const bad of ["=1+1", "+1", "-1", "@SUM(A1)", "\tcmd", "\rcmd"]) {
      expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
    }
  });

  it("property: no text cell can begin a formula", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const cell = csvCell(text);
        const inner = cell.startsWith('"') ? cell.slice(1) : cell;
        expect(/^[=+\-@\t\r]/.test(inner)).toBe(false);
      }),
    );
  });

  it("US-45: a negative amount is a number, not a text cell: no apostrophe is added", () => {
    expect(csvCell({ paise: -500n })).toBe("-5.00");
    expect(csvCell({ paise: 12_345n })).toBe("123.45");
    expect(toCsv(["net"], [[{ paise: -500n }]])).toBe("net\r\n-5.00\r\n");
    // the same text as a string is still neutralised
    expect(csvCell("-5.00")).toBe("'-5.00");
  });

  it("writes numbers and bigints as they are and null as an empty cell", () => {
    expect(csvCell(12)).toBe("12");
    expect(csvCell(12n)).toBe("12");
    expect(csvCell(null)).toBe("");
  });

  it("builds a table with a header row and CRLF line ends", () => {
    expect(
      toCsv(
        ["day", "orders"],
        [
          ["2026-11-01", 3],
          ["2026-11-02", 0],
        ],
      ),
    ).toBe("day,orders\r\n2026-11-01,3\r\n2026-11-02,0\r\n");
  });
});

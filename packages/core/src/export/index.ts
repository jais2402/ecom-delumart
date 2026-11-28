/**
 * CSV for the seller's exports (decisions.md #20). Pure functions: rows in, text out.
 * Money is written as exact decimal rupees from integer paise (no floats); text cells that a
 * spreadsheet would read as a formula are neutralised (OWASP "CSV injection").
 */

export type CsvCell = string | number | bigint | null;

/** Integer paise as `rupees.paise` with two digits, e.g. 15000n -> "150.00". */
export function paiseDecimal(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${fraction}`;
}

/** One cell: quoted when it holds a comma, quote or line break; formula starters get a leading apostrophe. */
export function csvCell(value: CsvCell): string {
  if (value === null) return "";
  if (typeof value === "number" || typeof value === "bigint") return value.toString();
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** A header row and data rows, lines ended by CRLF (RFC 4180). */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const line = (cells: readonly CsvCell[]): string => `${cells.map(csvCell).join(",")}\r\n`;
  return line(header) + rows.map(line).join("");
}

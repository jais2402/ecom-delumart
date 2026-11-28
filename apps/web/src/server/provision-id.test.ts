import { DomainError } from "@delulu/core";
import { describe, expect, it } from "vitest";
import { keepUsernameId } from "./provision-id";

describe("owner review m3: when provisioning may fall back to a random DeluluPay id", () => {
  it("falls back only when the username's id is held", () => {
    expect(keepUsernameId(new DomainError("DELULUPAY_ID_TAKEN", "held"))).toBe(false);
  });
  it("never on a lock timeout, a busy database or any other error", () => {
    for (const code of ["BUSY", "MAINTENANCE", "CONFLICT", "VALIDATION_FAILED"] as const) {
      expect(keepUsernameId(new DomainError(code, "x")), code).toBe(true);
    }
    expect(keepUsernameId(new Error("lock timeout"))).toBe(true);
  });
});

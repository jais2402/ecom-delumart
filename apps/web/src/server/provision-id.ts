import { DomainError } from "@delulu/core";

/**
 * Whether the next provisioning attempt may still name the DeluluPay id after the username. Only the database's
 * distinct answer that `<username>@delulu` is already held (DELULUPAY_ID_TAKEN, migration 0143) switches to a random
 * id; a lock timeout or a race (BUSY) retries with the same id, so a slow database never changes a player's id.
 */
export function keepUsernameId(error: unknown): boolean {
  return !(error instanceof DomainError && error.code === "DELULUPAY_ID_TAKEN");
}

/**
 * The Super Admin's view of the daily reconciliation (migration 0131; PRD R16 data operations: reconciliation history).
 * The web calls run as app_web for the admin's session; the database function checks the Super Admin itself and
 * answers FORBIDDEN to anyone else before reading anything. The step that writes the history is in ./jobs.
 */
import { parseReconciliationRuns, type ReconciliationRun } from "@delulu/core";
import type { Pool } from "pg";
import { asWeb, one } from "./command";

export interface PurchasesSwitchView {
  enabled: boolean;
  /** When the switch last changed, ISO; null if it never has. */
  updatedAt: string | null;
  /** It is off, and a reconciliation run is what turned it off (a later manual change clears this). */
  offByReconciliation: boolean;
  /** Why a run turned it off: the books did not balance (MISMATCH) or the reconciliation itself kept failing (RUN_FAILED). */
  offReason: "MISMATCH" | "RUN_FAILED" | null;
}

export interface ReconciliationOverview {
  purchases: PurchasesSwitchView;
  /** Most recent first. */
  runs: ReconciliationRun[];
  /** Rows of the history this build could not read (skipped, not fatal). */
  unreadable: number;
  /** A clean check is repeated at most this often; the same mismatch is stored at most this often. */
  intervalSeconds: number;
  /** The last run is reported stale after this long. */
  staleSeconds: number;
}

const iso = (v: unknown): string => new Date(String(v)).toISOString();

/** The purchases switch as the console banner needs it (from core.admin_status or core.admin_reconciliation). */
export function purchasesSwitchOf(v: unknown): PurchasesSwitchView {
  const o = (v ?? {}) as Record<string, unknown>;
  return {
    enabled: o.enabled === true,
    updatedAt: o.updatedAt ? iso(o.updatedAt) : null,
    offByReconciliation: o.offByReconciliation === true,
    offReason: o.offReason === "MISMATCH" || o.offReason === "RUN_FAILED" ? o.offReason : null,
  };
}

/** The purchases switch and the most recent runs (1 to 100, default 30). Super Admin only. */
export async function adminReconciliation(
  pool: Pool,
  input: { authSessionId: string; limit?: number },
): Promise<ReconciliationOverview> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 30), 1), 100);
  return asWeb(pool, input.authSessionId, async (c) => {
    const body = await one<{
      purchases: unknown;
      runs: Record<string, unknown>[];
      intervalSeconds: number;
      staleSeconds: number;
    }>(c, "SELECT core.admin_reconciliation($1) AS r", [limit]);
    const parsed = parseReconciliationRuns(body.runs.map((run) => ({ ...run, ranAt: iso(run.ranAt) })));
    return {
      purchases: purchasesSwitchOf(body.purchases),
      runs: parsed.runs,
      unreadable: parsed.unreadable,
      intervalSeconds: Number(body.intervalSeconds),
      staleSeconds: Number(body.staleSeconds),
    };
  });
}

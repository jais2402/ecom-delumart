import "./server-only";
import { DomainError } from "@delulu/core";
import { type ReconciliationStepResult, reconciliationStep } from "@delulu/db/runtime";
import { SERVER_CONFIG } from "./config";
import { jobsPool } from "./db";

/**
 * One reconciliation run on the app_jobs pool (DATABASE_URL_JOBS), with the lock and statement timeouts from
 * SERVER_CONFIG.reconciliation. It is deliberately NOT a step of the jobs run (runJobs): the check reads every posting and
 * must never eat the jobs budget, and the jobs must never keep it from running. A failure or timeout is recorded by the
 * database (alert; after enough in a row purchases are switched off) and then thrown.
 */
export async function runReconciliation(): Promise<ReconciliationStepResult> {
  const pool = jobsPool();
  if (pool === null) throw new DomainError("MAINTENANCE", "The reconciliation has no database credential.");
  return reconciliationStep(pool, {
    lockTimeout: SERVER_CONFIG.reconciliation.lockTimeout,
    statementTimeout: SERVER_CONFIG.reconciliation.statementTimeout,
    markerLockTimeout: SERVER_CONFIG.reconciliation.lockTimeout,
    markerStatementTimeout: SERVER_CONFIG.reconciliation.markerStatementTimeout,
  });
}

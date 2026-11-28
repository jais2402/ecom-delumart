/**
 * The background jobs' database calls, run as app_jobs (LLD §9). The jobs role never acts as a
 * user (core.actor_id() is NULL for it); it may execute only the job functions: the screening
 * queue and its results (0036), the moderation safety net (0037), the rate counter and
 * idempotency record purges (0031, 0018) and the stuck-session watchdog (0030). Every job is
 * idempotent: running it twice changes nothing the first run did not.
 */
import type { ReconciliationTerm } from "@delulu/core";
import type { Pool, PoolClient } from "pg";
import { mapCommandError, one, requireUuid } from "./command";
import type { FieldCode } from "./listing";
import { withTransaction } from "./transaction";

async function asJobs<T>(
  pool: Pool,
  fn: (c: PoolClient) => Promise<T>,
  timeouts: { lockTimeout?: string; statementTimeout?: string } = {},
): Promise<T> {
  try {
    return await withTransaction(pool, fn, {
      role: "app_jobs",
      lockTimeout: timeouts.lockTimeout ?? "2s",
      statementTimeout: timeouts.statementTimeout ?? "30s",
    });
  } catch (error) {
    throw mapCommandError(error);
  }
}

export interface PendingScreening {
  submissionId: string;
  productId: string;
  versionId: string;
  kind: "FIRST" | "REVISION";
  fields: { name: string; hook: string | null; description: string; altText: string };
  submittedAt: Date;
}

/** Revisions waiting for screening, oldest first (at most `limit`, 1-100). */
export async function pendingScreenings(pool: Pool, limit: number): Promise<PendingScreening[]> {
  return asJobs(pool, async (c) => {
    const { rows } = await c.query<{
      submission_id: string;
      product_id: string;
      version_id: string;
      kind: "FIRST" | "REVISION";
      name: string;
      hook: string | null;
      description: string;
      alt_text: string;
      submitted_at: Date;
    }>("SELECT * FROM core.screening_pending($1)", [limit]);
    return rows.map((r) => ({
      submissionId: r.submission_id,
      productId: r.product_id,
      versionId: r.version_id,
      kind: r.kind,
      fields: { name: r.name, hook: r.hook, description: r.description, altText: r.alt_text },
      submittedAt: r.submitted_at,
    }));
  });
}

export type ScreeningVerdict = "OK" | "NEEDS_REVIEW" | "REJECT";

export interface ScreeningOutcome {
  outcome: "PUBLISHED" | "NEEDS_STOCK" | "REVISED" | "NEEDS_REVIEW" | "REJECTED" | "PAUSED";
  productId: string;
  versionId: string;
}

/** Applies a screening verdict to the pinned revision; CONFLICT when it is no longer pinned. */
export async function applyScreening(
  pool: Pool,
  input: { productId: string; versionId: string; verdict: ScreeningVerdict; reasons: readonly FieldCode[] },
): Promise<ScreeningOutcome> {
  requireUuid(input.productId, "productId");
  requireUuid(input.versionId, "versionId");
  return asJobs(pool, (c) =>
    one<ScreeningOutcome>(c, "SELECT core.screening_apply($1, $2, $3, $4) AS r", [
      input.productId,
      input.versionId,
      input.verdict,
      JSON.stringify(input.reasons.map((r) => ({ field: r.field, code: r.code }))),
    ]),
  );
}

export interface SafetyNetResult {
  /**
   * Some listing has waited in NEEDS_REVIEW, or is stuck in SCREENING, longer than the threshold
   * (48 h by default; 0057 counts SCREENING again).
   */
  overdue: boolean;
  /** How many have (both kinds). */
  count: number;
  /** Of them, stuck in SCREENING. */
  screeningStalled: number;
  oldestAgeSeconds: number | null;
  /** This run wrote the day's SYSTEM audit row (at most one per UTC day). */
  audited: boolean;
}

/**
 * The moderation safety net (0046): never switches publication off; when a listing has waited for
 * review too long, it records that once per UTC day in the audit chain.
 */
export async function moderationSafetyNet(pool: Pool): Promise<SafetyNetResult> {
  const r = await asJobs(pool, (c) =>
    one<{
      overdue: boolean;
      count: number | string;
      screeningStalled: number | string | null;
      oldestAgeSeconds: number | string | null;
      audited: boolean;
    }>(c, "SELECT core.moderation_safety_net() AS r", []),
  );
  return {
    overdue: r.overdue === true,
    count: Number(r.count),
    screeningStalled: Number(r.screeningStalled ?? 0),
    oldestAgeSeconds: r.oldestAgeSeconds === null ? null : Number(r.oldestAgeSeconds),
    audited: r.audited === true,
  };
}

/** Expired rate counter windows (older than two days). */
export async function purgeRateCounters(pool: Pool): Promise<number> {
  return asJobs(pool, async (c) => {
    const { rows } = await c.query<{ n: number }>("SELECT core.rate_purge() AS n");
    return Number(rows[0]?.n ?? 0);
  });
}

/** Idempotency records past their retention. */
export async function purgeIdempotencyRecords(pool: Pool): Promise<number> {
  return asJobs(pool, async (c) => {
    const { rows } = await c.query<{ n: string }>("SELECT core.purge_idempotency_records()::text AS n");
    return Number(rows[0]?.n ?? 0);
  });
}

/** Ends application backends that held locks too long (0030). */
export async function terminateStuckMoneySessions(pool: Pool): Promise<number> {
  return asJobs(pool, async (c) => {
    const { rows } = await c.query<{ n: number }>("SELECT ops.terminate_stuck_money_sessions() AS n");
    return Number(rows[0]?.n ?? 0);
  });
}

/**
 * The jobs endpoint's replay guard (0048): records the SHA-256 of an accepted request signature
 * with its signed time. True the first time; false for a replay. Throws when the database cannot
 * answer: the caller then refuses the request (fails closed).
 */
export async function acceptJobsRequest(
  pool: Pool,
  input: { signatureHash: Uint8Array; requestAt: Date },
): Promise<boolean> {
  return asJobs(pool, async (c) => {
    const { rows } = await c.query<{ ok: boolean }>("SELECT core.jobs_accept_request($1, $2) AS ok", [
      Buffer.from(input.signatureHash),
      input.requestAt,
    ]);
    return rows[0]?.ok === true;
  });
}

export interface AnalyticsRollupDay {
  day: string;
  events: number;
  rows: number;
  minVisitors: number;
}

/** Rolls up yesterday's and today's analytics events (UTC); idempotent (0052). */
export async function rollupAnalytics(
  pool: Pool,
): Promise<{ yesterday: AnalyticsRollupDay; today: AnalyticsRollupDay }> {
  const r = await asJobs(pool, (c) =>
    one<Record<string, Record<string, unknown>>>(c, "SELECT core.analytics_rollup_job() AS r", []),
  );
  const day = (d: Record<string, unknown> | undefined): AnalyticsRollupDay => ({
    day: String(d?.day ?? ""),
    events: Number(d?.events ?? 0),
    rows: Number(d?.rows ?? 0),
    minVisitors: Number(d?.minVisitors ?? 0),
  });
  return { yesterday: day(r.yesterday), today: day(r.today) };
}

/** Deletes raw analytics events past their retention (rollups are kept); returns how many. */
export async function purgeAnalyticsEvents(pool: Pool): Promise<number> {
  return asJobs(pool, async (c) => {
    const { rows } = await c.query<{ n: string }>("SELECT core.analytics_purge_job()::text AS n");
    return Number(rows[0]?.n ?? 0);
  });
}

export interface AdminActionsRun {
  /** Actions applied by this run. */
  executed: number;
  /** Actions marked FAILED by this run (a coded refusal; nothing was applied). */
  failed: number;
  /** Actions another run held, or whose lock timed out; they stay queued for the next run. */
  skipped: number;
}

/**
 * The pending_action.execute step (LLD §9, migration 0090): runs each due, still-queued Super Admin
 * action once. Idempotent and safe under concurrent runs (row locks; an action another run holds is
 * skipped); a cancelled or finished action is never run. At most `limit` (1-50) per call.
 */
export async function executeDueAdminActions(pool: Pool, limit = 10): Promise<AdminActionsRun> {
  const r = await asJobs(pool, (c) =>
    one<{ executed: number; failed: number; skipped: number }>(
      c,
      "SELECT core.admin_actions_execute_due($1) AS r",
      [limit],
    ),
  );
  return { executed: Number(r.executed), failed: Number(r.failed), skipped: Number(r.skipped) };
}

export interface MembershipExpiryRun {
  /** "Ends soon" notices written by this run. */
  expiring: number;
  /** Expiry notices (with the outbox row and the membership_expired event) written by this run. */
  expired: number;
  /** Periods a renewal took over (bookkeeping only). */
  renewed: number;
}

/**
 * The membership.expiry step (migration 0110): writes the in-app notice records for memberships ending soon or ended
 * and the outbox and analytics events of an expiry. Idempotent (each notice is written once). Benefits stop by the
 * clock at every read, whether or not this ran.
 */
export async function membershipExpiryStep(pool: Pool, limit = 200): Promise<MembershipExpiryRun> {
  const r = await asJobs(pool, (c) =>
    one<{ expiring: number; expired: number; renewed: number }>(
      c,
      "SELECT core.membership_expiry_step($1) AS r",
      [limit],
    ),
  );
  return { expiring: Number(r.expiring), expired: Number(r.expired), renewed: Number(r.renewed) };
}

export interface ReconciliationStepResult {
  /** Nothing was checked: the last run was ok and younger than the interval, or another run held the turn. */
  skipped: boolean;
  /** Another run was checking at the same moment (this one did not wait and is not a failure). */
  overlapped: boolean;
  /** A run record was written (a repeat of the same mismatch inside the interval is checked but not stored). */
  stored: boolean;
  ok: boolean;
  /** The stored run's id; null when skipped or not stored. */
  runId: string | null;
  ranAt: string;
  /** The identities that failed, by name; empty when ok or skipped. */
  failingTerms: ReconciliationTerm[];
  /** This run turned the purchases switch off. */
  switchedOff: boolean;
  /** A mismatch was found but the lock for the switch-off timed out; the run is stored and the next run retries. */
  switchOffFailed: boolean;
}

export interface ReconciliationStepOptions {
  /** PostgreSQL lock_timeout for the step (from the web server's jobs configuration). */
  lockTimeout?: string;
  /** PostgreSQL statement_timeout for the step: the check reads every posting. */
  statementTimeout?: string;
  /** lock_timeout for the two short transactions around the check (the STARTED marker, a recorded failure). */
  markerLockTimeout?: string;
  /** statement_timeout for those two: short, so a whole run (marker + check + marker) fits its route's time. */
  markerStatementTimeout?: string;
}

/**
 * The daily reconciliation (migrations 0130 to 0134), three short transactions: a committed STARTED marker (and a record of
 * any earlier attempt that never finished); the check, which judges the books in one snapshot, stores an append-only run
 * record and, on a mismatch, turns the purchases switch OFF (audited, never on) with one outbox alert; and, only if the
 * check threw or timed out, a new transaction that records the failure (alert; after enough failures in a row purchases are
 * switched off as for a mismatch). Concurrent runs take turns without waiting (an overlapping run is skipped, not failed);
 * a clean run is skipped while the last one is younger than the configured interval; a repeated mismatch is stored at most
 * once per interval, but the switch-off is re-attempted on every run. The check's lock and statement timeouts come from the
 * caller's configuration. Throws when the check failed (after recording that).
 */
export async function reconciliationStep(
  pool: Pool,
  options: ReconciliationStepOptions = {},
): Promise<ReconciliationStepResult> {
  // 1. a committed marker (and any earlier attempt that never finished is recorded as lost, with its alert)
  const marker = {
    lockTimeout: options.markerLockTimeout ?? "2s",
    statementTimeout: options.markerStatementTimeout ?? "3s",
  };
  const begun = await asJobs(
    pool,
    (c) => one<{ attemptId: string; lost: number }>(c, "SELECT core.reconciliation_begin() AS r", []),
    marker,
  );
  let r: {
    skipped: boolean;
    overlapped?: boolean;
    stored?: boolean;
    ok: boolean;
    runId?: string | null;
    ranAt: string;
    failingTerms?: ReconciliationTerm[];
    switchedOff?: boolean;
    switchOffFailed?: boolean;
  };
  try {
    // 2. the check, with its own timeouts (the raw database error is kept: a timeout and any other error are different codes)
    r = await withTransaction(
      pool,
      (c) => one<typeof r>(c, "SELECT core.reconciliation_step($1) AS r", [begun.attemptId]),
      {
        role: "app_jobs",
        lockTimeout: options.lockTimeout ?? "2s",
        statementTimeout: options.statementTimeout ?? "30s",
      },
    );
  } catch (error) {
    // 3. the failure, recorded from a new transaction (it alerts, and after enough failures in a row switches purchases
    // off); if even that cannot be written, the next run records this attempt as lost
    const code = (error as { code?: unknown }).code === "57014" ? "TIMEOUT" : "ERROR";
    try {
      await asJobs(
        pool,
        (c) => one<unknown>(c, "SELECT core.reconciliation_failed($1, $2) AS r", [begun.attemptId, code]),
        marker,
      );
    } catch {
      // recorded by the next reconciliation_begin as LOST
    }
    throw mapCommandError(error);
  }
  return {
    skipped: r.skipped === true,
    overlapped: r.overlapped === true,
    stored: r.stored === true,
    ok: r.ok === true,
    runId: r.runId ?? null,
    ranAt: new Date(r.ranAt).toISOString(),
    failingTerms: r.failingTerms ?? [],
    switchedOff: r.switchedOff === true,
    switchOffFailed: r.switchOffFailed === true,
  };
}

/** One outbox alert per episode in which the newest reconciliation run is older than the stale threshold; no scan. */
export async function reconciliationStaleCheck(pool: Pool): Promise<{ stale: boolean; alerted: boolean }> {
  const r = await asJobs(pool, (c) =>
    one<{ stale: boolean; alerted: boolean }>(c, "SELECT core.reconciliation_stale_check() AS r", []),
  );
  return { stale: r.stale === true, alerted: r.alerted === true };
}

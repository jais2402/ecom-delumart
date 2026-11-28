import { DomainError } from "@delulu/core";
import { acceptJobsRequest } from "@delulu/db/runtime";
import { z } from "zod";
import { SERVER_CONFIG } from "@/server/config";
import { RECONCILE_PATH } from "@/server/cron";
import { jobsPool } from "@/server/db";
import { env } from "@/server/env";
import { errorResponse, RequestError } from "@/server/http";
import {
  checkJobsSignature,
  JOBS_SIGNATURE_HEADER,
  JOBS_TIMESTAMP_HEADER,
  jobsSignatureHash,
} from "@/server/jobs-signature";
import { runReconciliation } from "@/server/reconcile";

/**
 * POST /api/internal/reconcile/run: one daily reconciliation run (migrations 0130 to 0134, docs/decisions.md #22), apart
 * from the jobs run so it can never use up the jobs budget. Authenticated ONLY by an HMAC signature (JOBS_SIGNING_KEY, headers
 * x-delulu-timestamp and x-delulu-signature, within 60 seconds) over "<path>\n<timestamp>.<raw body>": the path is part of the
 * signed string, so a jobs signature is useless here and this one is useless on the jobs route. A signature is accepted ONCE
 * (the database records its SHA-256, as for the jobs route) and the request is refused when the replay guard cannot be
 * reached (fail closed). No session, cookie or CSRF token is read. Body: {}. Answers {report} (names and counts only); 403
 * for any signature problem or a replay; 503 when the server has no jobs key or credential, or the replay guard is down; a
 * run that failed or timed out is recorded by the database (alert, and purchases off after enough in a row) and answered 503.
 */
// the check's statement timeout (SERVER_CONFIG.reconciliation, 50 s) is below this
export const maxDuration = 60;

const NO_STORE = "no-store";
const body = z.strictObject({});

export async function POST(request: Request): Promise<Response> {
  try {
    const { jobsSigningKey } = env();
    if (jobsSigningKey === null) throw new DomainError("MAINTENANCE", "Jobs are not enabled on this server.");
    const text = await request.text();
    if (text.length > SERVER_CONFIG.http.maxBodyBytes) {
      throw new RequestError("VALIDATION_FAILED", "The request body is too large.");
    }
    const problem = checkJobsSignature({
      key: jobsSigningKey,
      timestamp: request.headers.get(JOBS_TIMESTAMP_HEADER),
      signature: request.headers.get(JOBS_SIGNATURE_HEADER),
      body: text,
      nowMs: Date.now(),
      maxAgeSeconds: SERVER_CONFIG.jobs.signatureMaxAgeSeconds,
      path: RECONCILE_PATH,
    });
    if (problem !== null) throw new DomainError("FORBIDDEN", "Signature refused.");
    const pool = jobsPool();
    if (pool === null) throw new DomainError("MAINTENANCE", "The reconciliation has no database credential.");
    let first: boolean;
    try {
      first = await acceptJobsRequest(pool, {
        signatureHash: jobsSignatureHash(request.headers.get(JOBS_SIGNATURE_HEADER) ?? ""),
        requestAt: new Date(Number(request.headers.get(JOBS_TIMESTAMP_HEADER)) * 1000),
      });
    } catch {
      // fail closed: without the replay guard nothing runs
      throw new DomainError("MAINTENANCE", "The reconciliation is unavailable right now.");
    }
    if (!first) throw new DomainError("FORBIDDEN", "Signature refused.");
    let json: unknown = {};
    if (text.trim() !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new RequestError("VALIDATION_FAILED", "The request body is not valid JSON.");
      }
    }
    if (!body.safeParse(json).success)
      throw new RequestError("VALIDATION_FAILED", "The request is not valid.");
    const report = await runReconciliation();
    return new Response(JSON.stringify({ report }), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": NO_STORE },
    });
  } catch (error) {
    return errorResponse(error, NO_STORE);
  }
}

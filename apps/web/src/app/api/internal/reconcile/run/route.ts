import { DomainError } from "@delulu/core";
import { z } from "zod";
import { SERVER_CONFIG } from "@/server/config";
import { env } from "@/server/env";
import { errorResponse, RequestError } from "@/server/http";
import { checkJobsSignature, JOBS_SIGNATURE_HEADER, JOBS_TIMESTAMP_HEADER } from "@/server/jobs-signature";
import { runReconciliation } from "@/server/reconcile";

/**
 * POST /api/internal/reconcile/run: one daily reconciliation run (migrations 0130 to 0133, docs/decisions.md #22), apart
 * from the jobs run so it can never use up the jobs budget. Authenticated ONLY by the jobs HMAC signature (JOBS_SIGNING_KEY,
 * headers x-delulu-timestamp and x-delulu-signature, within 60 seconds); no session, cookie or CSRF token is read. There is
 * no replay guard: a replayed request only starts another run, which is idempotent (a clean recent run is skipped, an
 * overlapping run is skipped, a repeated mismatch stores nothing new). Body: {}. Answers {report} (names and counts only);
 * 403 for any signature problem; 503 when the server has no jobs key or credential; a run that failed or timed out is
 * recorded by the database (alert, and purchases off after enough in a row) and answered 503 BUSY.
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
    });
    if (problem !== null) throw new DomainError("FORBIDDEN", "Signature refused.");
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

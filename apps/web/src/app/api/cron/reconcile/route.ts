import { POST as reconcileRoute } from "@/app/api/internal/reconcile/run/route";
import { cronAuthorized, signedInternalRequest } from "@/server/cron";
import { env } from "@/server/env";

/**
 * GET /api/cron/reconcile: the Vercel Cron entry of the daily reconciliation (apps/web/vercel.json, beside the daily jobs
 * cron). Authorised ONLY by `Authorization: Bearer <CRON_SECRET>` (constant-time); 401 otherwise, 503 when the cron or the
 * jobs key is not configured. It then makes one request to the internal reconcile endpoint, signed with JOBS_SIGNING_KEY
 * like any scheduler's, and handles it in this same function. It is its own function and its own request, so the check can
 * never use up the jobs budget and the jobs can never keep it from running. The run is idempotent, so a late, doubled or
 * extra call (an external scheduler as well) is harmless.
 */
export const dynamic = "force-dynamic";
// the check's statement timeout (SERVER_CONFIG.reconciliation, 50 s) is below this
export const maxDuration = 60;

const NO_STORE = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  const { cronSecret, jobsSigningKey, appOrigin } = env();
  if (!cronAuthorized(request.headers.get("authorization"), cronSecret)) {
    return new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), { status: 401, headers: NO_STORE });
  }
  if (jobsSigningKey === null) {
    return new Response(JSON.stringify({ error: { code: "MAINTENANCE" } }), {
      status: 503,
      headers: NO_STORE,
    });
  }
  const response = await reconcileRoute(
    signedInternalRequest(appOrigin, "/api/internal/reconcile/run", jobsSigningKey, Date.now()),
  );
  // names and counts only
  return new Response(await response.text(), { status: response.status, headers: NO_STORE });
}

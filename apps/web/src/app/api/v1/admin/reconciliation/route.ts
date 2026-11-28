import { adminReconciliation } from "@delulu/db/runtime";
import { z } from "zod";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/admin/reconciliation?limit=: the daily reconciliation's history, newest first (Super Admin only; the
 * database answers FORBIDDEN to anyone else before reading anything), and the purchases switch with whether a
 * reconciliation run is what turned it off. Each run carries its time, whether the books balanced, the NAMES of the
 * identities that failed, whether it switched purchases off, and the totals it saw (money as decimal strings, counts
 * as numbers). Names no person. Private and never cached. Turning purchases back on is the existing
 * POST /api/v1/admin/switches/purchases.
 */
const query = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).optional() });

export const GET = route(
  { auth: "session", query, rateLimits: [{ rule: RATE_RULES.adminActor }] },
  async ({ session, query: q }) => {
    const view = await adminReconciliation(webPool(), {
      authSessionId: session.id,
      ...(q.limit === undefined ? {} : { limit: q.limit }),
    });
    return {
      json: {
        purchases: view.purchases,
        intervalSeconds: view.intervalSeconds,
        staleSeconds: view.staleSeconds,
        unreadable: view.unreadable,
        runs: view.runs.map((r) => ({
          id: r.id,
          ranAt: r.ranAt,
          ok: r.ok,
          failingTerms: r.failingTerms,
          switchedOff: r.switchedOff,
          totals: Object.fromEntries(
            Object.entries(r.totals).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]),
          ),
        })),
      },
    };
  },
);

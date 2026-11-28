import { z } from "zod";
import { suggestHandles } from "@/server/handles";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/onboarding/handle/suggestions {q?}: a few usernames that are free right now: up to three close to
 * what the player has typed (`q`, their own text plus a short number) and up to two from a configured word list
 * and a random number. Never the player's email, phone or name from the account. A POST so the typed text stays out
 * of URLs and logs. Private and uncacheable like every answer behind a session. Limited per client address here and
 * per account in the database (core.filter_available_handles, 0140 and 0142: every candidate counts against the
 * daily budget shared with the availability check).
 */
export const POST = route(
  {
    auth: "session",
    body: z.strictObject({ q: z.string().max(40).optional() }),
    rateLimits: [{ rule: RATE_RULES.handleSuggestAddress }],
  },
  async ({ body, session }) => ({ json: { suggestions: await suggestHandles(session.id, body.q ?? "") } }),
);

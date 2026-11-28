import { z } from "zod";
import { suggestHandles } from "@/server/handles";
import { route } from "@/server/http";

/**
 * GET /api/v1/onboarding/handle/suggestions?q=: a few usernames that are free right now: up to three close to
 * what the player has typed (`q`, their own text plus a short number) and up to two from a configured word list
 * and a random number. Never the player's email, phone or name from the account. Private and uncacheable like
 * every answer behind a session; limited per account in the database (core.filter_available_handles, 0140).
 */
export const GET = route(
  { auth: "session", query: z.strictObject({ q: z.string().max(40).optional() }) },
  async ({ query, session }) => ({ json: { suggestions: await suggestHandles(session.id, query.q ?? "") } }),
);

import { z } from "zod";
import { checkHandle } from "@/server/handles";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/onboarding/handle/check {handle}: is this handle free for the signed-in player?
 * Answers {available: true} or {available: false, reason}, where reason is INVALID (the format; with
 * `problem`), NOT_ALLOWED (a reserved name, a look-alike of one, or text that fails the screen) or
 * TAKEN. Nothing about who holds a taken handle. Same rules as saving it (shared core rules, then
 * core.handle_availability in the database, 0140). Limited per account in the database
 * (RATE_LIMITED), so it cannot be used to walk the handle space. Read-only; a POST so the typed
 * handle stays out of URLs and logs.
 */
export const POST = route(
  {
    auth: "session",
    body: z.strictObject({ handle: z.string().max(64) }),
    rateLimits: [{ rule: RATE_RULES.handleCheckAddress }],
  },
  async ({ body, session }) => ({ json: await checkHandle(session.id, body.handle) }),
);

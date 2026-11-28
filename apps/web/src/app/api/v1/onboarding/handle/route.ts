import { DomainError } from "@delulu/core";
import { recordHandle } from "@delulu/db/runtime";
import { z } from "zod";
import { payPool } from "@/server/db";
import { checkHandle, HANDLE_REASON_MESSAGES, localHandleCheck } from "@/server/handles";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { onboardingView } from "@/server/views";

/**
 * POST /api/v1/onboarding/handle {handle}: the onboarding step that chooses the player's public
 * handle (the name shown on reviews, the shop and the profile; never an email or phone). Available
 * after the phone step. A username is chosen once: another value is USERNAME_LOCKED (409); the same one again is accepted.
 *
 * Refusals carry the reason in `error.details.reason`: VALIDATION_FAILED for a malformed handle
 * (INVALID), HANDLE_TAKEN for a reserved name or look-alike or text that fails the screen
 * (NOT_ALLOWED) and for a handle someone holds (TAKEN). The database decides under a lock
 * (core.record_handle, 0140), so two people choosing the same handle at once get one winner.
 */
export const POST = route(
  {
    auth: "session",
    body: z.strictObject({ handle: z.string().max(64) }),
    rateLimits: [{ rule: RATE_RULES.handleSetAddress }, { rule: RATE_RULES.handleSetActor }],
  },
  async ({ body, session }) => {
    const local = localHandleCheck(body.handle);
    if (local !== null) {
      if (local.reason === "INVALID") {
        throw new DomainError("VALIDATION_FAILED", HANDLE_REASON_MESSAGES.INVALID, {
          reason: "INVALID",
          problem: local.problem,
        });
      }
      throw new DomainError(
        local.reason === "DELULUPAY_ID" ? "VALIDATION_FAILED" : "HANDLE_TAKEN",
        HANDLE_REASON_MESSAGES[local.reason],
        { reason: local.reason },
      );
    }
    try {
      const status = await recordHandle(payPool(), { authSessionId: session.id, handle: body.handle });
      return { json: { onboarding: onboardingView(status) } };
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== "HANDLE_TAKEN") throw error;
      // the database refused: say which rule, with a fresh check (taken or not allowed)
      let reason: "NOT_ALLOWED" | "TAKEN" = "TAKEN";
      try {
        const again = await checkHandle(session.id, body.handle);
        if (!again.available && again.reason === "NOT_ALLOWED") reason = "NOT_ALLOWED";
      } catch {
        // the check is limited too: keep the generic reason
      }
      throw new DomainError("HANDLE_TAKEN", HANDLE_REASON_MESSAGES[reason], { reason });
    }
  },
);

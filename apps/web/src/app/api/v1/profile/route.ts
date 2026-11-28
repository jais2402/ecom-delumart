import { DomainError, type ScreenReason, screenText } from "@delulu/core";
import { recordHandle, updateProfile } from "@delulu/db/runtime";
import { z } from "zod";
import { clientAddress } from "@/server/client-address";
import { payPool, webPool } from "@/server/db";
import { env } from "@/server/env";
import { route } from "@/server/http";
import { enforceRate, RATE_RULES } from "@/server/rate-limit";

const body = z.strictObject({
  handle: z
    .string()
    .regex(/^[a-z0-9-]{3,24}$/)
    .optional(),
  privacy: z
    .strictObject({
      publicShelf: z.boolean().optional(),
      showCollectorLevel: z.boolean().optional(),
      showHandleOnPurchases: z.boolean().optional(),
    })
    .optional(),
  researchOptOut: z.boolean().optional(),
});

/**
 * POST /api/v1/profile {handle?, privacy?, researchOptOut?}: changes the caller's own handle,
 * privacy switches and research opt-out through core.update_profile, which validates every field.
 * A handle goes through core.record_handle (migrations 0142 and 0143; core.update_profile takes no handle): a taken or
 * reserved one is CONFLICT, a different one once set is USERNAME_LOCKED. Privacy and opt-out are applied FIRST and the
 * handle after them, so a refused handle leaves the other changes saved (the response is then the error). A handle is
 * limited like the onboarding step: per client address and per account, besides the database's daily budget. Only the fields given change, so an empty body returns
 * the current profile. The response names exactly these fields and nothing else.
 *
 * A handle is public text (seventh review, 5a): it is screened here with screenText and refused
 * (VALIDATION_FAILED with reasons) unless OK; the database refuses reserved and look-alike handles
 * (CONFLICT) and keeps the strict charset.
 */
export const POST = route(
  {
    auth: "session",
    body,
    rateLimits: [{ rule: RATE_RULES.handleSetActor, when: (b) => b.handle !== undefined }],
  },
  async ({ body: b, session, request }) => {
    if (b.handle !== undefined) {
      const screened = screenText({ handle: b.handle });
      if (screened.verdict !== "OK") {
        throw new DomainError("VALIDATION_FAILED", "Some fields need changes.", {
          reasons: screened.reasons.map((r: ScreenReason) => ({ field: r.field, code: r.code })),
        });
      }
    }
    const profile = await updateProfile(webPool(), {
      authSessionId: session.id,
      ...(b.privacy === undefined ? {} : { privacy: b.privacy }),
      ...(b.researchOptOut === undefined ? {} : { researchOptOut: b.researchOptOut }),
    });
    let handle = profile.handle;
    if (b.handle !== undefined) {
      // a username is set once, through the same step (and the same daily budget and limits) as in onboarding; a refused
      // handle keeps this route's earlier answer (CONFLICT), a different one is USERNAME_LOCKED
      await enforceRate(RATE_RULES.handleSetAddress, clientAddress(request, env().trustedProxyHops));
      try {
        await recordHandle(payPool(), { authSessionId: session.id, handle: b.handle });
        handle = b.handle;
      } catch (error) {
        if (error instanceof DomainError && error.code === "HANDLE_TAKEN") {
          throw new DomainError("CONFLICT", "This handle is not available.");
        }
        throw error;
      }
    }
    return {
      json: {
        handle,
        privacy: {
          publicShelf: profile.privacy.publicShelf,
          showCollectorLevel: profile.privacy.showCollectorLevel,
          showHandleOnPurchases: profile.privacy.showHandleOnPurchases,
        },
        researchOptOut: profile.researchOptOut,
      },
    };
  },
);

import { DomainError, requireContactMessage } from "@delulu/core";
import { sessionActor, submitContactMessage, uuidv7 } from "@delulu/db/runtime";
import { requireChallenge } from "@/server/captcha";
import { contactBody, contactEmailBinding } from "@/server/contact";
import { encryptField } from "@/server/crypto";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { enforceRate, RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/contact {topic, message, replyEmail?, challenge?}: the public "Contact us" form
 * (decision #27). Signed in or out. Order: the per-address limit (before anything else), then the
 * sender (a live sign-in session from the cookie, else nobody) and the per-account limit, then the
 * message's shape and screening (a REJECT is refused with [{field, code}], no text echoed; review-only
 * codes are kept as flags), then the Turnstile challenge (action "contact"), and only then the
 * database. Signed in, the account is the way back and no address is taken; signed out, an optional
 * reply address is sealed with FIELD_KEY (bound to the message id) so the database holds ciphertext
 * only. The address is never logged or returned. Answers {id} only.
 */
export const POST = route(
  { auth: "anonymous", body: contactBody, rateLimits: [{ rule: RATE_RULES.contactAddress }] },
  async ({ body, cookieSessionId }) => {
    const actor =
      cookieSessionId === null ? null : await sessionActor(webPool(), { authSessionId: cookieSessionId });
    if (actor !== null) await enforceRate(RATE_RULES.contactActor, actor.userId);
    const replyEmail = body.replyEmail ?? null;
    if (actor !== null && replyEmail !== null) {
      throw new DomainError("VALIDATION_FAILED", "Signed in, we reply to your account.", {
        reasons: [{ field: "replyEmail", code: "SIGNED_IN" }],
      });
    }
    const checked = requireContactMessage({ topic: body.topic, message: body.message });
    await requireChallenge(body.challenge, "contact");
    const id = uuidv7();
    const sealed = replyEmail === null ? null : encryptField(replyEmail.trim(), contactEmailBinding(id));
    const r = await submitContactMessage(webPool(), {
      authSessionId: actor === null ? null : cookieSessionId,
      id,
      topic: checked.topic,
      message: checked.message,
      flags: checked.flags,
      replyEmailSealed: sealed,
    });
    return { status: 201, json: { id: r.id } };
  },
);

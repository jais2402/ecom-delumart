import { DomainError } from "@delulu/core";
import { revealContactEmailSealed } from "@delulu/db/runtime";
import { contactEmailBinding } from "@/server/contact";
import { decryptField } from "@/server/crypto";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * POST /api/v1/admin/messages/{id}/reveal-email: the reply address a signed-out sender gave (decision
 * #27). Super Admin only, with a sign-in within the last five minutes (REAUTH_REQUIRED); the database
 * writes an audit row for every reveal. The address is opened here with FIELD_KEY, returned once,
 * private and never stored in a cache, and never logged. A POST because it is an audited action.
 */
export const POST = route(
  {
    auth: "session",
    rateLimits: [{ rule: RATE_RULES.adminActor }, { rule: RATE_RULES.contactRevealActor }],
  },
  async ({ params, session }) => {
    const id = pathId(params);
    const sealed = await revealContactEmailSealed(webPool(), { authSessionId: session.id, id });
    let email: string;
    try {
      email = decryptField(sealed, contactEmailBinding(id));
    } catch {
      // a key rotation or a tampered row: name nothing
      throw new DomainError("NOT_FOUND", "The reply address cannot be opened.");
    }
    return { json: { email } };
  },
);

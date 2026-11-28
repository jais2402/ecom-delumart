import { adminContactMessage } from "@delulu/db/runtime";
import { contactDetailView } from "@/server/contact";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/admin/messages/{id}: one message with its full text and, for a signed-in sender, their
 * public username (Super Admin only). Never the reply address (see reveal-email). Private.
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.adminActor }] },
  async ({ params, session }) => ({
    json: {
      message: contactDetailView(
        await adminContactMessage(webPool(), { authSessionId: session.id, id: pathId(params) }),
      ),
    },
  }),
);

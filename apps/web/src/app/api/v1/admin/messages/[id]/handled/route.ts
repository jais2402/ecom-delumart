import { markContactMessageHandled } from "@delulu/db/runtime";
import { contactDetailView } from "@/server/contact";
import { webPool } from "@/server/db";
import { pathId, route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/** POST /api/v1/admin/messages/{id}/handled: marks a message handled (Super Admin only; audited; CONFLICT once it is). */
export const POST = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.adminActor }] },
  async ({ params, session }) => ({
    json: {
      message: contactDetailView(
        await markContactMessageHandled(webPool(), { authSessionId: session.id, id: pathId(params) }),
      ),
    },
  }),
);

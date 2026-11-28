import { adminContactMessages } from "@delulu/db/runtime";
import { contactPageView, messagesQuery } from "@/server/contact";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/**
 * GET /api/v1/admin/messages?status=OPEN|HANDLED|ALL&page=: the "Contact us" messages, newest first
 * (Super Admin only; FORBIDDEN for anyone else; decision #27). Topic, status, flags, an excerpt and
 * whether a reply address exists: never the address. Private.
 */
export const GET = route(
  { auth: "session", query: messagesQuery, rateLimits: [{ rule: RATE_RULES.adminActor }] },
  async ({ session, query: q }) => ({
    json: contactPageView(
      await adminContactMessages(webPool(), {
        authSessionId: session.id,
        status: q.status ?? "OPEN",
        page: q.page,
      }),
    ),
  }),
);

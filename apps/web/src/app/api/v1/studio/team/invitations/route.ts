import { inviteWorker } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { inviteBody } from "@/server/team";

/**
 * POST /api/v1/studio/team/invitations {handle}: the owner invites a person by their public handle (never an
 * email or phone). Anyone who cannot be invited is 404 NOT_FOUND; a full team is 409 TEAM_FULL.
 */
export const POST = route(
  { auth: "session", body: inviteBody, rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ body, session }) => {
    const made = await inviteWorker(webPool(), { authSessionId: session.id, handle: body.handle });
    return { status: 201, json: { id: made.memberId, expiresAt: made.expiresAt.toISOString() } };
  },
);

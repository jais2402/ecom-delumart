import { myTeamInvitations } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { invitationsView } from "@/server/team";

/**
 * GET /api/v1/me/team: the signed-in person's own invitations to join a shop team and their current
 * place on one (store name and handle only: nothing about the inviter or the rest of the team).
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.studioReadActor }] },
  async ({ session }) => {
    return { json: invitationsView(await myTeamInvitations(webPool(), { authSessionId: session.id })) };
  },
);

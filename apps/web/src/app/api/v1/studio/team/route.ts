import { myTeam } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";
import { teamView } from "@/server/team";

/**
 * GET /api/v1/studio/team: the owner's Team page (limits, members, waiting invitations, excluded former
 * workers, price proposals, unpublished drafts, recent team audit). People appear by public handle only.
 * A worker or a stranger gets 403 COMPANY_FEE_REQUIRED like every owner read.
 */
export const GET = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.studioReadActor }] },
  async ({ session }) => {
    return { json: teamView(await myTeam(webPool(), { authSessionId: session.id })) };
  },
);

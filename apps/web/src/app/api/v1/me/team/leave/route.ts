import { leaveTeam } from "@delulu/db/runtime";
import { webPool } from "@/server/db";
import { route } from "@/server/http";
import { RATE_RULES } from "@/server/rate-limit";

/** POST /api/v1/me/team/leave: a worker leaves their team (they become an excluded former worker). */
export const POST = route(
  { auth: "session", rateLimits: [{ rule: RATE_RULES.teamActor }] },
  async ({ session }) => {
    await leaveTeam(webPool(), { authSessionId: session.id });
    return { json: { left: true } };
  },
);

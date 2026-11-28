/**
 * The Super Admin's store announcement ("store news", migration 0151; docs/decisions.md #27). A
 * publish or a clear is a delayed action of the queue of decision #16: proposed here (recent sign-in,
 * a reason), cancelled with cancelAdminAction, run by the jobs role. The text is checked and screened
 * by the web server first (requireStoreNews in core) and checked again by the database.
 */
import type { Pool } from "pg";
import type { AdminActionView } from "./admin-actions";
import { asWeb, one } from "./command";

interface Session {
  authSessionId: string;
}

/** What the storefront shows: the live text and its link. Nothing else is public. */
export interface PublicStoreNews {
  text: string;
  link: string | null;
}

export interface AdminStoreNews {
  serverNow: string;
  delaySeconds: number;
  rules: { maxChars: number; maxDays: number };
  current: { text: string; link: string | null; endsAt: string | null; publishedAt: string } | null;
  /** The waiting publish or clear (at most one). */
  pending: AdminActionView[];
}

/** Proposes publishing an announcement; it shows after the delay (24 hours) until `endsAt` or a clear. */
export function proposeStoreNews(
  pool: Pool,
  input: Session & { text: string; link: string | null; endsAt: string | null; reason: string },
): Promise<AdminActionView> {
  return asWeb(pool, input.authSessionId, (c) =>
    one<AdminActionView>(c, "SELECT core.admin_action_propose('store_news.publish', $1::jsonb, $2) AS r", [
      JSON.stringify({ key: "store_news", text: input.text, link: input.link, endsAt: input.endsAt }),
      input.reason,
    ]),
  );
}

/** Proposes clearing the live announcement (CONFLICT when nothing is live). */
export function proposeStoreNewsClear(
  pool: Pool,
  input: Session & { reason: string },
): Promise<AdminActionView> {
  return asWeb(pool, input.authSessionId, (c) =>
    one<AdminActionView>(c, "SELECT core.admin_action_propose('store_news.clear', $1::jsonb, $2) AS r", [
      JSON.stringify({ key: "store_news" }),
      input.reason,
    ]),
  );
}

/** The console's view: the live announcement, the waiting change and the rules (Super Admin only). */
export function adminStoreNews(pool: Pool, input: Session): Promise<AdminStoreNews> {
  return asWeb(pool, input.authSessionId, (c) =>
    one<AdminStoreNews>(c, "SELECT core.admin_store_news() AS r", []),
  );
}

/** The live announcement's text and link, or null. Public: no session, no time, no person. */
export function publicStoreNews(pool: Pool): Promise<PublicStoreNews | null> {
  return asWeb(pool, null, async (c) => {
    const { rows } = await c.query<{ r: { text: unknown; link: unknown } | null }>(
      "SELECT core.public_store_news() AS r",
    );
    const r = rows[0]?.r ?? null;
    if (r === null || typeof r.text !== "string") return null;
    return { text: r.text, link: typeof r.link === "string" ? r.link : null };
  });
}

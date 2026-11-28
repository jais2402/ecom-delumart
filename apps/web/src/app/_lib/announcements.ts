import type { AnnouncementItem } from "./admin-actions";
import { api } from "./api";

/**
 * The storefront banner's data (GET /api/v1/announcements, public, no session): the economy changes
 * announced lately and the Super Admin's live store announcement (its text and link only; decision
 * #27). Kept for a minute in memory so moving between pages does not refetch; a failure shows no
 * banner (it is news, never a blocker).
 */
const TTL_MS = 60_000;

/** The live store announcement: free text the Super Admin published, and an optional path on this site. */
export interface StoreNewsItem {
  text: string;
  link: string | null;
}

interface Answer {
  items: AnnouncementItem[];
  news: StoreNewsItem | null;
}

let cached: { at: number; answer: Answer } | null = null;

const SAFE_PATH = /^\/[A-Za-z0-9._~/-]*$/;

function newsOf(raw: unknown): StoreNewsItem | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as { text?: unknown; link?: unknown };
  if (typeof r.text !== "string" || r.text === "") return null;
  // the server only stores internal paths; a link that is not one is dropped here too
  const link =
    typeof r.link === "string" && SAFE_PATH.test(r.link) && !r.link.startsWith("//") ? r.link : null;
  return { text: r.text, link };
}

async function load(now: () => number): Promise<Answer> {
  if (cached !== null && now() - cached.at < TTL_MS) return cached.answer;
  try {
    const raw = await api<{ items: AnnouncementItem[]; news?: unknown }>("/api/v1/announcements");
    const answer = { items: raw.items, news: newsOf(raw.news ?? null) };
    cached = { at: now(), answer };
    return answer;
  } catch {
    return { items: [], news: null };
  }
}

export async function loadAnnouncements(now: () => number = Date.now): Promise<AnnouncementItem[]> {
  return (await load(now)).items;
}

/** The live store announcement, or null (none, or the request failed). */
export async function loadStoreNews(now: () => number = Date.now): Promise<StoreNewsItem | null> {
  return (await load(now)).news;
}

/** Test seam: forget the cached answer. */
export function resetAnnouncementsForTests(): void {
  cached = null;
}

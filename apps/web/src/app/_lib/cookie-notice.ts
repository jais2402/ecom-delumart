import { type PrefStore, readPref, writePref } from "./local-pref";

/** localStorage key that remembers the cookie and storage notice was dismissed. */
export const NOTICE_KEY = "dm.notice.cookies.v1";

/** Where the notice points: the cookies section of the (draft) privacy notice. */
export const NOTICE_HREF = "/legal/privacy#cookies";

/** Flow and operator pages where the notice stays out of the way; it shows on the next page instead. */
const QUIET_ON = ["/sign-in", "/checkout", "/onboarding", "/console", "/studio", "/workspace"] as const;

export function noticeHiddenOn(pathname: string): boolean {
  return QUIET_ON.some((base) => pathname === base || pathname.startsWith(`${base}/`));
}

export function isNoticeDismissed(store?: PrefStore | null): boolean {
  return (store === undefined ? readPref(NOTICE_KEY) : readPref(NOTICE_KEY, store)) === "1";
}

/** True when the dismissal was stored; false when storage is unavailable (the notice then shows again next visit). */
export function dismissNotice(store?: PrefStore | null): boolean {
  return store === undefined ? writePref(NOTICE_KEY, "1") : writePref(NOTICE_KEY, "1", store);
}

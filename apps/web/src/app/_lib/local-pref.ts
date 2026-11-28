/**
 * Small per-visitor conveniences kept in localStorage (a remembered layout, a dismissed notice).
 * Storage can be missing, full or blocked (private windows, cleared site data), so every read and
 * write is wrapped: the page then simply uses its default. Values here are never personal data and
 * never read by the server. `store` is injectable for tests.
 */
export interface PrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStore(): PrefStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readPref(key: string, store: PrefStore | null = browserStore()): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** True when the value was stored. */
export function writePref(key: string, value: string, store: PrefStore | null = browserStore()): boolean {
  try {
    if (!store) return false;
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

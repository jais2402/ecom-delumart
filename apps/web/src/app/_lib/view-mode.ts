import { useEffect, useState } from "react";
import { type PrefStore, readPref, writePref } from "./local-pref";

export type BrowseView = "grid" | "list";

/** localStorage key of the remembered layout of category and search results. */
export const VIEW_KEY = "dm.view.v1";

/** The stored layout, or "grid" for anything missing or not one of the two. */
export function readView(store?: PrefStore | null): BrowseView {
  return (store === undefined ? readPref(VIEW_KEY) : readPref(VIEW_KEY, store)) === "list" ? "list" : "grid";
}

export function writeView(view: BrowseView, store?: PrefStore | null): boolean {
  return store === undefined ? writePref(VIEW_KEY, view) : writePref(VIEW_KEY, view, store);
}

/**
 * The layout of a result list, grid by default and remembered in this browser once the visitor
 * chooses. The stored value is read after the first render so the server and browser markup match.
 */
export function useBrowseView() {
  const [view, setView] = useState<BrowseView>("grid");
  useEffect(() => setView(readView()), []);
  const choose = (next: BrowseView) => {
    setView(next);
    writeView(next);
  };
  return [view, choose] as const;
}

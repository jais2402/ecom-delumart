import { describe, expect, it } from "vitest";
import { LOCAL_CART_KEY } from "./cart-store";
import { dismissNotice, isNoticeDismissed, NOTICE_HREF, NOTICE_KEY, noticeHiddenOn } from "./cookie-notice";
import { PRIVACY } from "./legal-content";
import { RECENT_KEY } from "./recently-viewed";
import { VIEW_KEY } from "./view-mode";

const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};

describe("the cookie and storage notice", () => {
  it("shows until dismissed, then remembers it", () => {
    const store = memory();
    expect(isNoticeDismissed(store)).toBe(false);
    expect(dismissNotice(store)).toBe(true);
    expect(store.data.get(NOTICE_KEY)).toBe("1");
    expect(isNoticeDismissed(store)).toBe(true);
  });
  it("does not fail without storage: it shows again, and says the dismissal did not stick", () => {
    expect(isNoticeDismissed(null)).toBe(false);
    expect(dismissNotice(null)).toBe(false);
  });
  it("stays out of the way on checkout and operator pages only", () => {
    expect(noticeHiddenOn("/checkout/abc")).toBe(true);
    expect(noticeHiddenOn("/console")).toBe(true);
    expect(noticeHiddenOn("/")).toBe(false);
    expect(noticeHiddenOn("/checkoutx")).toBe(false);
    expect(noticeHiddenOn("/legal/privacy")).toBe(false);
  });
  it("points at the privacy draft's cookies section, which lists what the site really stores", () => {
    const [path, anchor] = NOTICE_HREF.split("#");
    expect(path).toBe("/legal/privacy");
    const section = PRIVACY.sections.find((s) => s.id === anchor);
    expect(section).toBeDefined();
    const text = (section?.blocks ?? [])
      .flatMap((b) => (typeof b === "string" ? [b] : [...b.list]))
      .join("\n");
    for (const name of [
      "dm_session",
      "dm_csrf",
      "dm_auth_flow",
      LOCAL_CART_KEY,
      RECENT_KEY,
      "dm.checkout.",
      "dm.creator-celebrated.",
      VIEW_KEY,
      NOTICE_KEY,
    ]) {
      expect(text).toContain(name);
    }
    expect(text).toMatch(/Global Privacy Control or Do Not Track/);
    expect(text).toMatch(/Draft for legal review/);
  });
});

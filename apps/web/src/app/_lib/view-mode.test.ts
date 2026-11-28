import { describe, expect, it } from "vitest";
import { readPref, writePref } from "./local-pref";
import { readView, VIEW_KEY, writeView } from "./view-mode";

const memory = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
};
const unavailable = {
  getItem: () => {
    throw new Error("storage unavailable");
  },
  setItem: () => {
    throw new Error("storage unavailable");
  },
};

describe("the remembered result layout", () => {
  it("is the grid until the visitor chooses the list", () => {
    const store = memory();
    expect(readView(store)).toBe("grid");
    expect(writeView("list", store)).toBe(true);
    expect(store.data.get(VIEW_KEY)).toBe("list");
    expect(readView(store)).toBe("list");
    writeView("grid", store);
    expect(readView(store)).toBe("grid");
  });
  it("ignores a stored value that is not a layout", () => {
    const store = memory();
    store.setItem(VIEW_KEY, "<script>");
    expect(readView(store)).toBe("grid");
  });
  it("works without storage: the grid, and a write that says it did not stick", () => {
    expect(readView(unavailable)).toBe("grid");
    expect(writeView("list", unavailable)).toBe(false);
    expect(readView(null)).toBe("grid");
    expect(readPref("x", null)).toBeNull();
    expect(writePref("x", "y", null)).toBe(false);
  });
});

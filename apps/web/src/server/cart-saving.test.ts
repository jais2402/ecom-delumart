import type { Cart, CartLine } from "@delulu/db/runtime";
import { describe, expect, it } from "vitest";
import { cartLineView, cartView } from "./views";

const line = (over: Partial<CartLine> = {}): CartLine => ({
  productId: "p1",
  versionId: "v1",
  name: "Pocket Comet",
  hook: null,
  altText: "",
  templateId: 1,
  pricePaise: 40_000n,
  category: "impossible-tech",
  sellerKey: "SEED",
  sellerName: "DeluluMart Originals",
  available: true,
  offersExpress: false,
  zapAvailable: false,
  freeStandardDelivery: false,
  issue: null,
  addedAt: new Date("2026-11-27T10:00:00Z"),
  ...over,
});

describe("cart line saving (server side)", () => {
  it("carries the usual price and the saving as integer paise strings when the usual price is higher", () => {
    const view = cartLineView(line(), 50_000n);
    expect(view.usualPricePaise).toBe("50000");
    expect(view.savingPaise).toBe("10000");
  });
  it("stays exact beyond what a double holds", () => {
    const view = cartLineView(line({ pricePaise: 90_000_000_000_000_001n }), 90_000_000_000_000_003n);
    expect(view.savingPaise).toBe("2");
  });
  it("carries neither when there is no usual price, or it is not above the price", () => {
    expect(cartLineView(line())).toMatchObject({ usualPricePaise: null, savingPaise: null });
    expect(cartLineView(line(), 40_000n)).toMatchObject({ usualPricePaise: null, savingPaise: null });
    expect(cartLineView(line(), 30_000n)).toMatchObject({ usualPricePaise: null, savingPaise: null });
  });
  it("cartView hands each line its own usual price", () => {
    const cart = { lines: [line(), line({ productId: "p2", name: "Plain" })] } as unknown as Cart;
    const view = cartView(cart, null, null, 20, new Map([["p1", 50_000n]]));
    const lines = view.groups[0]?.lines ?? [];
    expect(lines.map((l) => l.savingPaise)).toEqual(["10000", null]);
  });
});

import { describe, expect, it } from "vitest";
import { addedAnnouncement, quickCartHiddenOn, quickCartHiddenOnPhoneOn } from "./quick-cart";

describe("quick cart visibility", () => {
  it.each([
    "/cart",
    "/checkout/abc",
    "/sign-in",
    "/onboarding/phone",
    "/console/orders",
    "/studio/products",
    "/workspace",
  ])("is hidden on %s", (path) => {
    expect(quickCartHiddenOn(path)).toBe(true);
  });
  it.each(["/", "/p/123", "/c/art", "/search", "/account/orders", "/cartoons", "/studios"])(
    "is allowed on %s",
    (path) => {
      expect(quickCartHiddenOn(path)).toBe(false);
    },
  );
  it("is hidden on phones only under /p", () => {
    expect(quickCartHiddenOnPhoneOn("/p/123")).toBe(true);
    expect(quickCartHiddenOnPhoneOn("/pricing")).toBe(false);
    expect(quickCartHiddenOnPhoneOn("/")).toBe(false);
  });
});

describe("addedAnnouncement", () => {
  it("names the count and the server total", () => {
    expect(addedAnnouncement(2, "₹4,999")).toBe("Added to cart. 2 items, total ₹4,999");
    expect(addedAnnouncement(1, "₹10")).toBe("Added to cart. 1 item, total ₹10");
  });
  it("leaves the total out when the server has not priced the cart", () => {
    expect(addedAnnouncement(1, null)).toBe("Added to cart. 1 item.");
  });
});

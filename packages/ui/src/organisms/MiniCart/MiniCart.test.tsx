import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MiniCart, type MiniCartProps } from "./MiniCart";

const line = {
  id: "1",
  name: "Monsoon in a Jar",
  sellerName: "Cloud Nine Emporium",
  href: "/p/1",
  hue: 210,
  pricePaise: 499_900n,
};

function setup(props: Partial<MiniCartProps> = {}) {
  return render(
    <MiniCart
      label="Cart, 1 item"
      trigger={<span>icon</span>}
      cartHref="/cart"
      checkoutHref="/cart"
      shopHref="/"
      lines={[line]}
      totalPaise={499_900n}
      onRemove={() => {}}
      {...props}
    />,
  );
}

describe("MiniCart", () => {
  it("is a link named by the cart count that opens a panel titled Your cart", async () => {
    setup();
    const trigger = screen.getByRole("link", { name: "Cart, 1 item" });
    await userEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Your cart" })).toBeInTheDocument();
  });
  it("lists rows with name, seller, price and a Remove button, with no quantity control", async () => {
    const onRemove = vi.fn();
    setup({ onRemove });
    await userEvent.click(screen.getByRole("link", { name: "Cart, 1 item" }));
    const panel = screen.getByRole("dialog");
    expect(within(panel).getByRole("link", { name: "Monsoon in a Jar" })).toHaveAttribute("href", "/p/1");
    expect(within(panel).getByText("Cloud Nine Emporium")).toBeInTheDocument();
    expect(within(panel).queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: /quantity|increase|decrease/i }),
    ).not.toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Remove Monsoon in a Jar" }));
    expect(onRemove).toHaveBeenCalledWith("1");
  });
  it("shows the sale colour and the struck reference price only when one is above the price", async () => {
    const { unmount } = setup();
    await userEvent.click(screen.getByRole("link", { name: "Cart, 1 item" }));
    expect(document.querySelector(".line-through")).toBeNull();
    unmount();
    setup({ lines: [{ ...line, referencePricePaise: 699_900n }] });
    await userEvent.click(screen.getByRole("link", { name: "Cart, 1 item" }));
    expect(document.querySelector(".line-through")).not.toBeNull();
    expect(document.querySelector(".text-accent")).not.toBeNull();
  });
  it("shows the total, then View cart and Checkout links", async () => {
    setup({ checkoutHref: "/sign-in?next=%2Fcart" });
    await userEvent.click(screen.getByRole("link", { name: "Cart, 1 item" }));
    const panel = screen.getByRole("dialog");
    expect(within(panel).getByText("Total:")).toBeInTheDocument();
    expect(within(panel).getAllByText("₹4,999")).toHaveLength(2);
    expect(within(panel).getByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
    expect(within(panel).getByRole("link", { name: "Checkout" })).toHaveAttribute(
      "href",
      "/sign-in?next=%2Fcart",
    );
  });
  it("says there is no total yet when it is not known", async () => {
    setup({ totalPaise: null, noTotalNote: "Totals appear after you sign in." });
    await userEvent.click(screen.getByRole("link", { name: "Cart, 1 item" }));
    expect(screen.queryByText("Total:")).not.toBeInTheDocument();
    expect(screen.getByText("Totals appear after you sign in.")).toBeInTheDocument();
  });
  it("is empty with a link to shop", async () => {
    setup({ lines: [], totalPaise: null });
    await userEvent.click(screen.getByRole("link", { name: "Cart, 1 item" }));
    expect(screen.getByText("Your cart is empty.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Shop DeluluMart" })).toHaveAttribute("href", "/");
  });
});

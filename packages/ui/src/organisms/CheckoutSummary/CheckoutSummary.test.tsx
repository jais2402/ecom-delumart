import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CheckoutSummary } from "./CheckoutSummary";

const items = [
  { id: "a", name: "Pocket Comet", hue: 220, note: "Sold by Velvet Rope Co" },
  { id: "b", name: "Monsoon in a Jar", hue: 20 },
];

function setup(over: Partial<Parameters<typeof CheckoutSummary>[0]> = {}) {
  return render(
    <CheckoutSummary
      itemCount={2}
      itemsTotalPaise={150_000n}
      deliveryFeePaise={0n}
      totalPaise={150_000n}
      items={items}
      changeHref="/cart"
      cta={<button type="button">Pay now</button>}
      {...over}
    />,
  );
}

describe("CheckoutSummary", () => {
  it("is a region named Order summary with counted items, free delivery and a total", () => {
    setup();
    const region = screen.getByRole("region", { name: "Order summary" });
    expect(within(region).getByText("Items (2)")).toBeInTheDocument();
    expect(within(region).getByText("Free")).toBeInTheDocument();
    expect(within(region).getByText("Total")).toBeInTheDocument();
  });
  it("shows a delivery fee and a discount row only when there is one", () => {
    const { rerender } = setup();
    expect(screen.queryByText("Discount")).toBeNull();
    rerender(
      <CheckoutSummary
        itemCount={2}
        itemsTotalPaise={150_000n}
        discountPaise={10_000n}
        deliveryFeePaise={4_900n}
        totalPaise={144_900n}
        items={items}
        changeHref="/cart"
        cta={<button type="button">Pay now</button>}
      />,
    );
    expect(screen.getByText("Discount")).toBeInTheDocument();
    expect(screen.queryByText("Free")).toBeNull();
  });
  it("lists items with a photo count badge and a Change cart link", () => {
    setup();
    const list = screen.getByRole("region", { name: "Items" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("Sold by Velvet Rope Co")).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Change cart" })).toHaveAttribute("href", "/cart");
    expect(within(list).getAllByText(/quantity 1/)).toHaveLength(2);
  });
  it("folds its details behind a toggle that shows the total, and keeps the pay button in view", async () => {
    setup();
    const toggle = screen.getByRole("button", { name: /Order summary/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent(/fictional rupees/);
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Pay now" })).toBeInTheDocument();
  });
});

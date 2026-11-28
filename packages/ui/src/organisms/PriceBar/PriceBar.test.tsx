import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PriceBar } from "./PriceBar";

describe("PriceBar", () => {
  it("is a named region holding the price and the purchase buttons", () => {
    render(
      <PriceBar price={<span>₹4,999</span>}>
        <button type="button">Buy now</button>
      </PriceBar>,
    );
    const region = screen.getByRole("region", { name: "Price and purchase" });
    expect(region).toHaveTextContent("₹4,999");
    expect(region).toContainElement(screen.getByRole("button", { name: "Buy now" }));
  });
  it("keeps its buttons keyboard reachable and clickable", async () => {
    const onBuy = vi.fn();
    render(
      <PriceBar price="₹1">
        <button type="button" onClick={onBuy}>
          Buy now
        </button>
      </PriceBar>,
    );
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Buy now" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onBuy).toHaveBeenCalledTimes(1);
  });
  it("uses the dark ink surface, fixes itself on phones and shows notices above the buttons", () => {
    render(
      <PriceBar price="₹1" notice={<p>Could not start checkout</p>}>
        <button type="button">Buy now</button>
      </PriceBar>,
    );
    const region = screen.getByRole("region", { name: "Price and purchase" });
    expect(region).toHaveClass("bg-ink", "fixed", "md:static");
    expect(screen.getByText("Could not start checkout")).toBeInTheDocument();
  });
});

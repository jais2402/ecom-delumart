import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { HeaderPopover } from "./HeaderPopover";

function Example() {
  return (
    <div>
      <HeaderPopover href="/cart" label="Cart, 2 items" trigger={<span>icon</span>} panelLabel="Your cart">
        <button type="button">Inside</button>
      </HeaderPopover>
      <button type="button">Outside</button>
    </div>
  );
}

describe("HeaderPopover", () => {
  it("is a link by name with the panel closed, and keeps its address", () => {
    render(<Example />);
    const trigger = screen.getByRole("link", { name: "Cart, 2 items" });
    expect(trigger).toHaveAttribute("href", "/cart");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("opens with the keyboard, lets Tab reach the panel, and Escape closes it and returns focus", async () => {
    render(<Example />);
    const trigger = screen.getByRole("link", { name: "Cart, 2 items" });
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog", { name: "Your cart" })).toBeInTheDocument();
    await userEvent.tab(); // the phone sheet's close button comes first
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Inside" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
  it("closes on a press outside", async () => {
    render(<Example />);
    await userEvent.click(screen.getByRole("link", { name: "Cart, 2 items" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("has a close button for the phone sheet", async () => {
    render(<Example />);
    await userEvent.click(screen.getByRole("link", { name: "Cart, 2 items" }));
    await userEvent.click(screen.getByRole("button", { name: "Close your cart" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

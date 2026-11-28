import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { QuickCartBar, type QuickCartBarProps } from "./QuickCartBar";

const line = (n: number) => ({
  id: `id-${n}`,
  name: `Product ${n}`,
  linePricePaise: 100_000n * BigInt(n),
  href: `/p/id-${n}`,
});

function setup(props: Partial<QuickCartBarProps> = {}) {
  return render(
    <QuickCartBar
      lines={[line(1)]}
      itemCount={1}
      totalPaise={100_000n}
      cartHref="/cart"
      actionHref="/cart"
      actionLabel="View cart"
      onRemove={() => {}}
      {...props}
    />,
  );
}

describe("QuickCartBar", () => {
  it("is a region named Quick cart with the action link, the total and a chip per line", () => {
    setup();
    const bar = screen.getByRole("region", { name: "Quick cart" });
    expect(bar.tagName).toBe("SECTION");
    expect(within(bar).getByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
    expect(within(bar).getByText("Total")).toBeInTheDocument();
    expect(within(bar).getByText("Product 1")).toBeInTheDocument();
    // phone summary: "1 item · ₹1,000"
    expect(within(bar).getByText("1 item")).toBeInTheDocument();
  });
  it("shows the first 3 lines and a +N more link to the cart", () => {
    setup({ lines: [1, 2, 3, 4, 5].map(line), itemCount: 5 });
    const bar = screen.getByRole("region", { name: "Quick cart" });
    expect(within(bar).getAllByRole("listitem")).toHaveLength(4);
    expect(within(bar).queryByText("Product 4")).not.toBeInTheDocument();
    const more = within(bar).getByRole("link", { name: "+2 more, view cart" });
    expect(more).toHaveAttribute("href", "/cart");
    expect(more).toHaveTextContent("+2 more");
  });
  it("shows no +N more chip when every line fits", () => {
    setup({ lines: [1, 2, 3].map(line), itemCount: 3 });
    expect(screen.queryByText(/more$/)).not.toBeInTheDocument();
  });
  it("removes a line from its chip's button, named after the product", async () => {
    const onRemove = vi.fn();
    setup({ onRemove });
    await userEvent.click(screen.getByRole("button", { name: "Remove Product 1 from cart" }));
    expect(onRemove).toHaveBeenCalledWith("id-1");
  });
  it("reaches every control by keyboard, in order, without trapping focus", async () => {
    setup();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: /^1 item/ })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Product 1" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Remove Product 1 from cart" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "View cart" })).toHaveFocus();
    await userEvent.tab();
    expect(document.body).toHaveFocus();
  });
  it("says there is no total yet instead of a figure when none is known", () => {
    setup({ totalPaise: null, noTotalNote: "Totals appear after you sign in." });
    expect(screen.queryByText("Total")).not.toBeInTheDocument();
    expect(screen.getByText("Totals appear after you sign in.")).toBeInTheDocument();
  });
  it("labels the button Checkout when told to, and can hide itself on phones", () => {
    setup({ actionLabel: "Checkout", hideOnPhone: true });
    expect(screen.getByRole("link", { name: "Checkout" })).toBeInTheDocument();
    const bar = screen.getByRole("region", { name: "Quick cart" });
    expect(bar).toHaveClass("max-md:hidden");
    expect(bar).toHaveAttribute("data-quick-cart", "desktop");
  });
  it("merges a className", () => {
    setup({ className: "extra" });
    expect(screen.getByRole("region", { name: "Quick cart" })).toHaveClass("extra", "fixed");
  });
});

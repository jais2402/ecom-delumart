import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { QuickCartChip, type QuickCartChipProps } from "./QuickCartChip";

function setup(props: Partial<QuickCartChipProps> = {}) {
  return render(
    <ul>
      <QuickCartChip name="Monsoon in a Jar" linePricePaise={499_900n} onRemove={() => {}} {...props} />
    </ul>,
  );
}

describe("QuickCartChip", () => {
  it("shows the name and the line price", () => {
    setup();
    expect(screen.getByText("Monsoon in a Jar")).toBeInTheDocument();
    expect(screen.getByText("₹4,999")).toBeInTheDocument();
  });
  it("prefixes the quantity only when it is more than 1", () => {
    const { unmount } = setup();
    expect(screen.queryByText(/×/)).not.toBeInTheDocument();
    unmount();
    setup({ quantity: 2 });
    expect(screen.getByText("2 × Monsoon in a Jar")).toBeInTheDocument();
  });
  it("names the remove button after the product and calls onRemove when pressed", async () => {
    const onRemove = vi.fn();
    setup({ onRemove });
    await userEvent.click(screen.getByRole("button", { name: "Remove Monsoon in a Jar from cart" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
  it("links the name when an address is given", () => {
    setup({ href: "/p/1" });
    expect(screen.getByRole("link", { name: "Monsoon in a Jar" })).toHaveAttribute("href", "/p/1");
  });
});

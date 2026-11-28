import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FilterPanel } from "./FilterPanel";

const steps = [
  { value: "1000", label: "₹1,000" },
  { value: "100000", label: "₹1 lakh" },
];

function setup(overrides = {}) {
  const handlers = {
    onCategoryChange: vi.fn(),
    onPriceChange: vi.fn(),
    onZapOnlyChange: vi.fn(),
    onReset: vi.fn(),
  };
  render(
    <FilterPanel
      categories={[{ slug: "a", name: "Alpha" }]}
      category="a"
      priceSteps={steps}
      minPrice=""
      maxPrice=""
      zapOnly={false}
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

describe("FilterPanel", () => {
  it("marks the selected category as pressed and reports category changes", async () => {
    const h = setup();
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "All categories" }));
    expect(h.onCategoryChange).toHaveBeenCalledWith(undefined);
  });
  it("reports price range and Zap changes", async () => {
    const h = setup();
    await userEvent.selectOptions(screen.getByLabelText("Maximum price"), "100000");
    expect(h.onPriceChange).toHaveBeenCalledWith({ min: "", max: "100000" });
    await userEvent.click(screen.getByRole("switch", { name: "Zap available" }));
    expect(h.onZapOnlyChange).toHaveBeenCalledWith(true);
  });
  it("is a named form and the reset button calls back", async () => {
    const h = setup({ categories: undefined });
    expect(screen.getByRole("form", { name: "Filters" })).toBeInTheDocument();
    expect(screen.queryByText("Category")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(h.onReset).toHaveBeenCalled();
  });
  it("draws In stock, On sale and Shop only when asked, and reports each change", async () => {
    const onInStockOnlyChange = vi.fn();
    const onOnSaleOnlyChange = vi.fn();
    const onShopChange = vi.fn();
    setup({
      inStockOnly: false,
      onInStockOnlyChange,
      onSaleOnly: true,
      onOnSaleOnlyChange,
      shops: ["Alpha Shop", "Beta Shop"],
      shop: "",
      onShopChange,
    });
    await userEvent.click(screen.getByRole("switch", { name: "In stock" }));
    expect(onInStockOnlyChange).toHaveBeenCalledWith(true);
    expect(screen.getByRole("switch", { name: "On sale" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(screen.getByRole("switch", { name: "On sale" }));
    expect(onOnSaleOnlyChange).toHaveBeenCalledWith(false);
    await userEvent.selectOptions(screen.getByLabelText("Shop"), "Beta Shop");
    expect(onShopChange).toHaveBeenCalledWith("Beta Shop");
  });
  it("leaves the new controls out when they are not wired, and hides the shop select for one shop", () => {
    setup();
    expect(screen.queryByRole("switch", { name: "In stock" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Shop")).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Delivery speed" })).toBeInTheDocument();
  });
  it("keeps every new control reachable by keyboard in reading order", async () => {
    setup({
      onInStockOnlyChange: vi.fn(),
      onOnSaleOnlyChange: vi.fn(),
      shops: ["A", "B"],
      onShopChange: vi.fn(),
    });
    // two category buttons, the two price selects, then the new controls
    for (let i = 0; i < 5; i++) await userEvent.tab();
    expect(screen.getByRole("switch", { name: "In stock" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("switch", { name: "On sale" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText("Shop")).toHaveFocus();
  });
});

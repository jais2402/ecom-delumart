import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ViewToggle } from "./ViewToggle";

describe("ViewToggle", () => {
  it("is a named group of two buttons with only the chosen view pressed", () => {
    render(<ViewToggle value="grid" onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "Result layout" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Grid view" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute("aria-pressed", "false");
  });
  it("reports the view on click and on Enter after tabbing there", async () => {
    const onChange = vi.fn();
    render(<ViewToggle value="grid" onChange={onChange} />);
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "List view" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("list");
    await userEvent.click(screen.getByRole("button", { name: "Grid view" }));
    expect(onChange).toHaveBeenLastCalledWith("grid");
  });
  it("keeps 44px targets and merges the class name", () => {
    render(<ViewToggle value="list" onChange={() => {}} className="extra" />);
    expect(screen.getByRole("group")).toHaveClass("extra");
    for (const button of screen.getAllByRole("button"))
      expect(button).toHaveClass("min-h-touch", "min-w-touch");
  });
});

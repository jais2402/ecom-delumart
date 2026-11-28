import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PillDots } from "./PillDots";

describe("PillDots", () => {
  it("names the group and every dot, and marks the current one", () => {
    render(<PillDots count={3} current={1} onSelect={() => {}} />);
    expect(screen.getByRole("group", { name: "Choose a slide" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Show slide 2 of 3" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "Show slide 1 of 3" })).not.toHaveAttribute("aria-current");
  });
  it("selects a dot with the keyboard", async () => {
    const onSelect = vi.fn();
    render(<PillDots count={3} current={0} onSelect={onSelect} />);
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith(1);
  });
  it("keeps a 44px touch target on each dot", () => {
    render(<PillDots count={2} current={0} onSelect={() => {}} />);
    expect(screen.getByRole("button", { name: "Show slide 1 of 2" })).toHaveClass(
      "min-h-touch",
      "min-w-touch",
    );
  });
});

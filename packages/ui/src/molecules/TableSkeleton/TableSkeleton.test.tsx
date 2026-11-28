import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TableSkeleton } from "./TableSkeleton";

describe("TableSkeleton", () => {
  it("announces the label once and marks the block busy", () => {
    const { container } = render(<TableSkeleton label="Loading your orders" rows={3} columns={4} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your orders");
    expect(container.firstElementChild).toHaveAttribute("aria-busy", "true");
  });
  it("draws the requested number of placeholder cells and no interactive controls", () => {
    const { container } = render(<TableSkeleton label="Loading" rows={2} columns={3} />);
    // a header row of 3 plus 2 body rows of 3, all hidden from assistive tech
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(9);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
  it("merges className", () => {
    const { container } = render(<TableSkeleton label="x" className="extra" />);
    expect(container.firstElementChild).toHaveClass("extra");
  });
});

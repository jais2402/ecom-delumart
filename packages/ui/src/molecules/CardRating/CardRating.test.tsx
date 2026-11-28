import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardRating } from "./CardRating";

describe("CardRating", () => {
  it("shows stars and the review count", () => {
    render(<CardRating averageTenths={49} count={41} />);
    expect(screen.getByText("(41)")).toBeInTheDocument();
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });
  it("is named once, with the exact average and the count", () => {
    render(<CardRating averageTenths={43} count={12} />);
    expect(screen.getByRole("img", { name: "4.3 out of 5 stars, 12 reviews" })).toBeInTheDocument();
  });
  it("says review in the singular", () => {
    render(<CardRating averageTenths={50} count={1} />);
    expect(screen.getByRole("img", { name: "5.0 out of 5 stars, 1 review" })).toBeInTheDocument();
  });
  it("draws nothing without reviews, and merges className", () => {
    const { container, rerender } = render(<CardRating averageTenths={0} count={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<CardRating averageTenths={40} count={3} className="mt-1" />);
    expect(container.firstElementChild).toHaveClass("mt-1");
  });
});

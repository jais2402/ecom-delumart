import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { RatingSummary } from "./RatingSummary";

describe("RatingSummary", () => {
  it("shows the average and the count from integer tenths", () => {
    render(<RatingSummary averageTenths={49} count={41} />);
    expect(screen.getByText("4.9")).toBeInTheDocument();
    expect(screen.getByText("(41)")).toBeInTheDocument();
  });
  it("is a link to the reviews whose name carries what is shown, reachable by keyboard", async () => {
    render(<RatingSummary averageTenths={49} count={41} href="#reviews-heading" />);
    await userEvent.tab();
    const link = screen.getByRole("link", { name: "Rated 4.9 (41) reviews" });
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute("href", "#reviews-heading");
  });
  it("says review in the singular and draws nothing without reviews", () => {
    const { rerender, container } = render(<RatingSummary averageTenths={50} count={1} />);
    expect(screen.getByText("review")).toBeInTheDocument();
    rerender(<RatingSummary averageTenths={0} count={0} />);
    expect(container).toBeEmptyDOMElement();
  });
});

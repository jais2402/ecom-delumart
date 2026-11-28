import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ReviewsPreview } from "./ReviewsPreview";

const items = [
  { id: "1", handle: "mira", rating: 5, dateLabel: "28 Nov 2026", body: "Lovely." },
  { id: "2", handle: null, rating: 4, dateLabel: "27 Nov 2026" },
];

describe("ReviewsPreview", () => {
  it("is a region named with the total count and lists the latest reviews", () => {
    render(<ReviewsPreview count={41} items={items} seeMoreHref="#reviews-heading" />);
    expect(screen.getByRole("region", { name: "Reviews (41)" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("@mira")).toBeInTheDocument();
  });
  it("has a keyboard-reachable See more link named for what it opens", async () => {
    render(<ReviewsPreview count={41} items={items} seeMoreHref="#reviews-heading" />);
    await userEvent.tab();
    const link = screen.getByRole("link", { name: "See more reviews" });
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute("href", "#reviews-heading");
  });
  it("draws nothing when there are no reviews", () => {
    const { container } = render(<ReviewsPreview count={0} items={[]} seeMoreHref="#x" />);
    expect(container).toBeEmptyDOMElement();
  });
});

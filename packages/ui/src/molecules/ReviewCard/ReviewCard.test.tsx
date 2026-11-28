import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReviewCard } from "./ReviewCard";

describe("ReviewCard", () => {
  it("shows the handle, the date, the stars with an accessible name and the words", () => {
    render(<ReviewCard handle="mira" rating={4} dateLabel="28 Nov 2026" body="Lovely jar." />);
    expect(screen.getByText("@mira")).toBeInTheDocument();
    expect(screen.getByText("28 Nov 2026")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Rated 4 out of 5" })).toBeInTheDocument();
    expect(screen.getByText("Lovely jar.")).toBeInTheDocument();
  });
  it("draws the initial as decoration, not as a second name", () => {
    render(<ReviewCard handle="mira" rating={5} dateLabel="1 Jan 2026" />);
    expect(screen.getByText("M")).toHaveAttribute("aria-hidden", "true");
  });
  it("falls back to Verified owner when the author has no public handle", () => {
    render(<ReviewCard handle={null} rating={3} dateLabel="1 Jan 2026" />);
    expect(screen.getByText("Verified owner")).toBeInTheDocument();
  });
});

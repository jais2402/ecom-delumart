import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { BentoTile } from "./BentoTile";

const tile = {
  badge: "Deals",
  title: "On sale now",
  text: "Real reductions, in one place.",
  cta: { label: "See deals", href: "/deals" },
  tone: "pink",
  art: { hue: 330, seed: "deals", motif: "luxury" },
} as const;

describe("BentoTile", () => {
  it("shows the badge, a heading of the chosen level and the line", () => {
    render(<BentoTile {...tile} headingLevel={2} />);
    expect(screen.getByText("Deals")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "On sale now" })).toBeInTheDocument();
    expect(screen.getByText("Real reductions, in one place.")).toBeInTheDocument();
  });
  it("has one pill link named with its label and the title, reachable by keyboard", async () => {
    render(<BentoTile {...tile} />);
    await userEvent.tab();
    const link = screen.getByRole("link", { name: "See deals: On sale now" });
    expect(link).toHaveFocus();
    expect(link).toHaveAttribute("href", "/deals");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
  it("takes a soft token colour for its tone and merges a className", () => {
    const { container } = render(<BentoTile {...tile} tone="green" shape="tall" className="md:row-span-2" />);
    expect(container.firstElementChild).toHaveClass("bg-success-soft", "flex-col", "md:row-span-2");
  });
});

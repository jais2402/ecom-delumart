import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CategoryBanner } from "./CategoryBanner";

const base = {
  name: "Impossible Tech",
  blurb: "Gadgets that should not work.",
  count: 12,
  hue: 210,
  seed: "tech",
  motif: "tech",
} as const;

describe("CategoryBanner", () => {
  it("has the category name as the one h1, with its line and product count", () => {
    render(<CategoryBanner {...base} />);
    expect(screen.getByRole("heading", { level: 1, name: "Impossible Tech" })).toBeInTheDocument();
    expect(screen.getByText("Gadgets that should not work.")).toBeInTheDocument();
    expect(screen.getByText("12 products")).toBeInTheDocument();
  });
  it("uses the category's photo from our own origin when it has one, as decoration", () => {
    const { container } = render(<CategoryBanner {...base} imageSrc="/products/phone.jpg" />);
    const img = container.querySelector("img");
    expect(img).toHaveAttribute("src", "/products/phone.jpg");
    expect(img).toHaveAttribute("alt", "");
  });
  it("says product in the singular and falls back to generated art", () => {
    const { container } = render(<CategoryBanner {...base} count={1} />);
    expect(screen.getByText("1 product")).toBeInTheDocument();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

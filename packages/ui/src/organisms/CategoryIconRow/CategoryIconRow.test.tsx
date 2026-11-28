import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CategoryIconRow } from "./CategoryIconRow";

const categories = [
  { slug: "tech", name: "Impossible Tech", href: "/c/tech", motif: "tech", count: 12 },
  { slug: "magic", name: "Everyday Magic", href: "/c/magic", motif: "magic", count: 9 },
] as const;

describe("CategoryIconRow", () => {
  it("is a named navigation with one link per category", () => {
    render(<CategoryIconRow categories={categories} />);
    const nav = screen.getByRole("navigation", { name: "Shop by category" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Impossible Tech 12 items" })).toHaveAttribute("href", "/c/tech");
    expect(screen.getByRole("link", { name: "Everyday Magic 9 items" })).toBeInTheDocument();
  });
  it("walks the links with Tab", async () => {
    render(<CategoryIconRow categories={categories} />);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Impossible Tech 12 items" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Everyday Magic 9 items" })).toHaveFocus();
  });
  it("has previous and next buttons with names", () => {
    render(<CategoryIconRow categories={categories} />);
    expect(screen.getByRole("button", { name: "Previous in Shop by category" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next in Shop by category" })).toBeInTheDocument();
  });
});

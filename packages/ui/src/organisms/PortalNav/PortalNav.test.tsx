import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Package } from "lucide-react";
import { describe, expect, it } from "vitest";
import { PortalNav } from "./PortalNav";

const groups = [
  { label: "Overview", items: [{ label: "Overview", href: "/studio/overview" }] },
  {
    label: "Catalogue",
    items: [
      { label: "Products", href: "/studio/products", icon: Package },
      { label: "Pricing", href: "/studio/pricing" },
    ],
  },
  { label: "Team", items: [] },
] as const;

describe("PortalNav", () => {
  it("is a named navigation with a labelled list per group, leaving empty groups out", () => {
    render(<PortalNav label="Partner Portal" groups={groups} currentHref="/studio/pricing" />);
    const nav = screen.getByRole("navigation", { name: "Partner Portal" });
    expect(within(nav).getByRole("list", { name: "Catalogue" })).toBeInTheDocument();
    expect(within(nav).queryByRole("list", { name: "Team" })).not.toBeInTheDocument();
    expect(within(nav).getAllByRole("link")).toHaveLength(3);
  });
  it("marks the current page and nothing else", () => {
    render(<PortalNav label="Partner Portal" groups={groups} currentHref="/studio/pricing" />);
    expect(screen.getByRole("link", { name: "Pricing" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Products" })).not.toHaveAttribute("aria-current");
  });
  it("reaches every link by keyboard in order", async () => {
    render(<PortalNav label="Partner Portal" groups={groups} />);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Overview" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Products" })).toHaveFocus();
  });
});

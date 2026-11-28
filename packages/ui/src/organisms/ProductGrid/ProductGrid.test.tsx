import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProductGrid } from "./ProductGrid";

const item = (id: string, name: string) => ({
  id,
  href: `/p/${id}`,
  name,
  hook: "hook",
  hue: 100,
  pricePaise: 100_00n,
  storeName: "Store",
});

describe("ProductGrid", () => {
  it("renders one list item per product", () => {
    render(<ProductGrid items={[item("a", "Alpha"), item("b", "Beta")]} label="Results" />);
    const list = screen.getByRole("list", { name: "Results" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Beta" })).toBeInTheDocument();
  });
  it("shows an empty state with a heading when there are no products", () => {
    render(<ProductGrid items={[]} emptyTitle="No matches" />);
    expect(screen.getByRole("heading", { name: "No matches" })).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
  it("shows placeholder cards and a polite loading message while loading", () => {
    render(<ProductGrid items={[]} loading loadingCount={3} label="Results" />);
    expect(screen.getByRole("list", { name: "Results" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("status")).toHaveTextContent("Loading products");
  });
  it("lists one row per product in the list layout and keeps every card a link", () => {
    const { container } = render(
      <ProductGrid items={[item("a", "Alpha"), item("b", "Beta")]} label="Results" layout="list" />,
    );
    const list = screen.getByRole("list", { name: "Results" });
    expect(list).toHaveClass("flex-col");
    expect(list).not.toHaveClass("grid");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(container.querySelectorAll("article.flex-row")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Alpha" })).toHaveAttribute("href", "/p/a");
  });
  it("defaults to the grid", () => {
    render(<ProductGrid items={[item("a", "Alpha")]} label="Results" />);
    expect(screen.getByRole("list", { name: "Results" })).toHaveClass("grid");
  });
});

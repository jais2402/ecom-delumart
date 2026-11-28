import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PromoBento } from "./PromoBento";

const art = { hue: 10, seed: "s", motif: "tech" } as const;
const tall = {
  badge: "Deals",
  title: "On sale",
  text: "Real reductions.",
  cta: { label: "See deals", href: "/deals" },
  tone: "pink",
  art,
} as const;
const a = {
  badge: "Zap",
  title: "Fast delivery",
  text: "In minutes.",
  cta: { label: "How it works", href: "/help#delivery" },
  tone: "blue",
  art,
} as const;
const b = {
  badge: "Sell",
  title: "Open a shop",
  text: "Reach shoppers.",
  cta: { label: "Start", href: "/sell" },
  tone: "green",
  art,
} as const;

describe("PromoBento", () => {
  it("renders the tall tile and the two beside it, each with its own heading", () => {
    render(<PromoBento tall={tall} side={[a, b]} />);
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(3);
    expect(screen.getByRole("heading", { name: "On sale" })).toBeInTheDocument();
  });
  it("links each tile to its own page, in order, by keyboard", async () => {
    render(<PromoBento tall={tall} side={[a, b]} />);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "See deals: On sale" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "How it works: Fast delivery" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Start: Open a shop" })).toHaveAttribute("href", "/sell");
  });
  it("gives the tall tile two rows from 768px", () => {
    const { container } = render(<PromoBento tall={tall} side={[a, b]} />);
    expect(container.querySelector("article")).toHaveClass("md:row-span-2");
  });
});

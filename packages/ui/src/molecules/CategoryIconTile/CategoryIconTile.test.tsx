import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CategoryIconTile } from "./CategoryIconTile";

describe("CategoryIconTile", () => {
  it("is one link named with the category and its item count", () => {
    render(<CategoryIconTile href="/c/tech" name="Impossible Tech" motif="tech" count={12} />);
    const link = screen.getByRole("link", { name: "Impossible Tech 12 items" });
    expect(link).toHaveAttribute("href", "/c/tech");
  });
  it("is reachable and focusable with the keyboard", async () => {
    render(<CategoryIconTile href="/c/tech" name="Impossible Tech" motif="tech" count={1} />);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Impossible Tech 1 item" })).toHaveFocus();
  });
  it("leaves the count out when it is not known, and keeps the icon decorative", () => {
    const { container } = render(<CategoryIconTile href="/c/x" name="Everyday Magic" motif="magic" />);
    expect(screen.getByRole("link", { name: "Everyday Magic" })).toBeInTheDocument();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

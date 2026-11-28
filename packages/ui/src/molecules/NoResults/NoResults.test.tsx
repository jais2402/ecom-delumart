import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { NoResults } from "./NoResults";

describe("NoResults", () => {
  it("says what was searched for, then offers 'Did you mean' names and departments as links", () => {
    render(
      <NoResults
        query="monsoom"
        alternatives={[{ label: "Monsoon in a Jar", href: "/search?q=Monsoon%20in%20a%20Jar" }]}
        departments={[{ label: "Everyday Magic", href: "/c/everyday-magic" }]}
      />,
    );
    expect(screen.getByRole("region", { name: "No products found" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No products found for “monsoom”" })).toBeInTheDocument();
    expect(screen.getByText("Did you mean")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Monsoon in a Jar" })).toHaveAttribute(
      "href",
      "/search?q=Monsoon%20in%20a%20Jar",
    );
    expect(screen.getByRole("link", { name: "Everyday Magic" })).toHaveAttribute("href", "/c/everyday-magic");
  });
  it("falls back to a hint when there are no close names, and its links are keyboard reachable", async () => {
    render(<NoResults query="zzz" departments={[{ label: "Everyday Magic", href: "/c/everyday-magic" }]} />);
    expect(screen.queryByText("Did you mean")).not.toBeInTheDocument();
    expect(screen.getByText(/Try a shorter word/)).toBeInTheDocument();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Everyday Magic" })).toHaveFocus();
  });
});

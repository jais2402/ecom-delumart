import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Panel } from "./Panel";

describe("Panel", () => {
  it("renders a region named by its title, with the description and body", () => {
    render(
      <Panel id="brand" title="Brand progress" description="Two targets">
        <p>Body</p>
      </Panel>,
    );
    expect(screen.getByRole("region", { name: "Brand progress" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Brand progress" })).toBeInTheDocument();
    expect(screen.getByText("Two targets")).toBeInTheDocument();
    expect(screen.getByText("Body")).toBeInTheDocument();
  });
  it("keeps actions beside the title reachable by keyboard", async () => {
    render(
      <Panel id="orders" title="Recent orders" actions={<a href="/studio/orders">View all</a>}>
        x
      </Panel>,
    );
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "View all" })).toHaveFocus();
  });
  it("merges className", () => {
    render(
      <Panel aria-label="Plain" className="extra">
        x
      </Panel>,
    );
    expect(screen.getByRole("region", { name: "Plain" })).toHaveClass("extra", "bg-surface");
  });
});

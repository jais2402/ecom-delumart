import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MediaRow } from "./MediaRow";

describe("MediaRow", () => {
  it("renders the title, meta line and media inside a list item", () => {
    render(
      <ul>
        <MediaRow
          media={<span data-testid="thumb" />}
          title={<a href="/studio/1">Moon crater snow globe</a>}
          meta={<span>Draft</span>}
          trailing={<a href="/studio/1">Finish and submit</a>}
        />
      </ul>,
    );
    const item = screen.getByRole("listitem");
    expect(within(item).getByRole("link", { name: "Moon crater snow globe" })).toBeInTheDocument();
    expect(within(item).getByText("Draft")).toBeInTheDocument();
    expect(within(item).getByTestId("thumb")).toBeInTheDocument();
  });
  it("keeps links reachable by keyboard in order", async () => {
    render(
      <ul>
        <MediaRow title={<a href="/a">First</a>} trailing={<a href="/b">Second</a>} />
      </ul>,
    );
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "First" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Second" })).toHaveFocus();
  });
  it("merges className", () => {
    render(
      <ul>
        <MediaRow title="x" className="extra" />
      </ul>,
    );
    expect(screen.getByRole("listitem")).toHaveClass("extra");
  });
});

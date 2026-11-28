import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DisclosurePanel } from "./DisclosurePanel";

describe("DisclosurePanel", () => {
  it("is open by default and names its toggle after the heading", () => {
    render(<DisclosurePanel title="Description">Words</DisclosurePanel>);
    expect(screen.getByRole("heading", { level: 2, name: "Description" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Description" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Words")).toBeVisible();
  });
  it("closes and opens with the keyboard", async () => {
    render(<DisclosurePanel title="Delivery">Rows</DisclosurePanel>);
    await userEvent.tab();
    const toggle = screen.getByRole("button", { name: "Delivery" });
    expect(toggle).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Rows")).not.toBeVisible();
    await userEvent.keyboard(" ");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });
  it("can start closed", () => {
    render(
      <DisclosurePanel title="More" defaultOpen={false}>
        Hidden
      </DisclosurePanel>,
    );
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-expanded", "false");
  });
});

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FaqItem } from "./FaqItem";

describe("FaqItem", () => {
  it("names its button after the question and shows the answer only when open", () => {
    const { rerender } = render(
      <FaqItem id="q" question="How long?" open={false} onOpenChange={() => {}}>
        Two days.
      </FaqItem>,
    );
    expect(screen.getByRole("heading", { level: 3, name: "How long?" })).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "How long?" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Two days.")).not.toBeVisible();
    rerender(
      <FaqItem id="q" question="How long?" open onOpenChange={() => {}}>
        Two days.
      </FaqItem>,
    );
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Two days.")).toBeVisible();
  });
  it("asks to toggle with the mouse and with Enter and Space", async () => {
    const onOpenChange = vi.fn();
    render(
      <FaqItem id="q" question="Why?" open={false} onOpenChange={onOpenChange} className="extra">
        Because.
      </FaqItem>,
    );
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Why?" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    await userEvent.click(screen.getByRole("button", { name: "Why?" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(onOpenChange).toHaveBeenCalledTimes(3);
    expect(document.getElementById("q")).toHaveClass("extra");
  });
});

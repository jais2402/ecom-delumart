import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NoticeBar } from "./NoticeBar";

describe("NoticeBar", () => {
  it("is a named region with its message and link", () => {
    render(
      <NoticeBar label="Cookies and storage" dismissLabel="Got it" onDismiss={() => {}}>
        We keep it small. <a href="/legal/privacy#cookies">Read more</a>
      </NoticeBar>,
    );
    const region = screen.getByRole("region", { name: "Cookies and storage" });
    expect(region).toHaveTextContent("We keep it small.");
    expect(screen.getByRole("link", { name: "Read more" })).toHaveAttribute("href", "/legal/privacy#cookies");
  });
  it("calls onDismiss from the mouse and from the keyboard", async () => {
    const onDismiss = vi.fn();
    render(
      <NoticeBar label="Notice" dismissLabel="Got it" onDismiss={onDismiss} className="extra">
        Hello
      </NoticeBar>,
    );
    expect(screen.getByRole("region")).toHaveClass("extra");
    const button = screen.getByRole("button", { name: "Got it" });
    expect(button).toHaveClass("min-h-touch");
    await userEvent.tab();
    expect(button).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(button);
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});

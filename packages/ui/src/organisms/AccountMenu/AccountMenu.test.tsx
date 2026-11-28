import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./AccountMenu";

const links = [
  { id: "orders", label: "Orders", href: "/account/orders" },
  { id: "selling", label: "Sell on DeluluMart", href: "/sell" },
] as const;

describe("AccountMenu", () => {
  it("shows only a person icon named Account, no username, until it is opened", () => {
    render(<AccountMenu username="dreamer" href="/account" links={links} onSignOut={() => {}} />);
    const trigger = screen.getByRole("link", { name: "Account" });
    expect(trigger).toHaveAttribute("href", "/account");
    expect(trigger).toHaveTextContent("");
    expect(screen.queryByText("dreamer")).not.toBeInTheDocument();
  });
  it("opens with the username, the links and a Sign out button that calls back", async () => {
    const onSignOut = vi.fn();
    render(<AccountMenu username="dreamer" href="/account" links={links} onSignOut={onSignOut} />);
    await userEvent.click(screen.getByRole("link", { name: "Account" }));
    const panel = screen.getByRole("dialog", { name: "Account menu" });
    expect(within(panel).getByText("dreamer")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Orders" })).toHaveAttribute("href", "/account/orders");
    expect(within(panel).getByRole("link", { name: "Sell on DeluluMart" })).toHaveAttribute("href", "/sell");
    await userEvent.click(within(panel).getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
  it("says 'Your account' when there is no username, and Escape closes it with focus back on the trigger", async () => {
    render(<AccountMenu username={null} href="/account" links={links} onSignOut={() => {}} />);
    const trigger = screen.getByRole("link", { name: "Account" });
    await userEvent.click(trigger);
    expect(screen.getByText("Your account")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

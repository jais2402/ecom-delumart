import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { WalletIcon } from "../../atoms/Icon";
import { CheckoutSection } from "./CheckoutSection";

describe("CheckoutSection", () => {
  it("is a region named by its title, with the content inside", () => {
    render(
      <CheckoutSection title="Who's paying" icon={WalletIcon}>
        <p>Your account</p>
      </CheckoutSection>,
    );
    const region = screen.getByRole("region", { name: "Who's paying" });
    expect(region).toHaveTextContent("Your account");
    expect(screen.getByRole("heading", { level: 2, name: "Who's paying" })).toBeInTheDocument();
  });
  it("keeps the icon decorative and the actions keyboard reachable", async () => {
    const { container } = render(
      <CheckoutSection title="Delivery address" icon={WalletIcon} actions={<a href="/x">Manage addresses</a>}>
        x
      </CheckoutSection>,
    );
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Manage addresses" })).toHaveFocus();
  });
  it("lets the heading take focus for validation", () => {
    render(
      <CheckoutSection title="Payment" icon={WalletIcon}>
        x
      </CheckoutSection>,
    );
    const heading = screen.getByRole("heading", { name: "Payment" });
    heading.focus();
    expect(heading).toHaveFocus();
  });
});

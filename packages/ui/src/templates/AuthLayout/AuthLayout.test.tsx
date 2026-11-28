import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AuthLayout } from "./AuthLayout";

const footerLinks = [
  { name: "Help", href: "/help" },
  { name: "Delivery", href: "/help#delivery" },
  { name: "Payments", href: "/help#buying" },
  { name: "Terms", href: "/legal/terms" },
];

describe("AuthLayout", () => {
  it("has the logo link, a store link, a main region, footer links and the aside panel", () => {
    render(
      <AuthLayout footerLinks={footerLinks} aside={<h2>Why DeluluMart</h2>} banner={<p>Fictional money</p>}>
        <h1>Welcome</h1>
      </AuthLayout>,
    );
    expect(screen.getByRole("link", { name: "DeluluMart" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Go to the store" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("main")).toContainElement(screen.getByRole("heading", { name: "Welcome" }));
    expect(screen.getByRole("main")).toContainElement(screen.getByText("Fictional money"));
    const nav = screen.getByRole("navigation", { name: "Help and policies" });
    for (const link of footerLinks) {
      expect(screen.getByRole("link", { name: link.name })).toHaveAttribute("href", link.href);
    }
    expect(nav).toBeInTheDocument();
    const aside = screen.getByRole("complementary");
    expect(aside).toHaveClass("hidden", "lg:flex");
  });
  it("leaves out the aside when none is given, and the skip link is the first tab stop", async () => {
    render(
      <AuthLayout footerLinks={footerLinks}>
        <h1>Welcome</h1>
      </AuthLayout>,
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveFocus();
  });
});

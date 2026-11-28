import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SignInPanel } from "./SignInPanel";

const noop = () => Promise.resolve();

describe("SignInPanel", () => {
  it("renders one h1, the Google button and a labelled email field", () => {
    render(<SignInPanel onGoogle={noop} onEmailSubmit={noop} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Email address/ })).toHaveAttribute("autocomplete", "email");
  });

  it("showGoogle={false} leaves out the Google button and keeps the email form", () => {
    render(<SignInPanel onGoogle={noop} onEmailSubmit={noop} showGoogle={false} />);
    expect(screen.queryByRole("button", { name: "Continue with Google" })).toBeNull();
    expect(screen.queryByText("or use an email link")).toBeNull();
    expect(screen.getByLabelText(/Email address/)).toBeInTheDocument();
  });

  it("rejects an invalid email, ties the error to the field and does not submit", async () => {
    const onEmailSubmit = vi.fn(noop);
    render(<SignInPanel onGoogle={noop} onEmailSubmit={onEmailSubmit} />);
    const field = screen.getByRole("textbox", { name: /Email address/ });
    await userEvent.type(field, "not-an-email{Enter}");
    expect(onEmailSubmit).not.toHaveBeenCalled();
    expect(field).toHaveAttribute("aria-invalid", "true");
    const message = screen.getByText(/Enter a valid email address/);
    expect(field.getAttribute("aria-describedby")).toContain(message.id);
  });

  it("submits a valid email with Enter", async () => {
    const onEmailSubmit = vi.fn(noop);
    render(<SignInPanel onGoogle={noop} onEmailSubmit={onEmailSubmit} />);
    await userEvent.type(screen.getByRole("textbox", { name: /Email address/ }), "asha@example.com{Enter}");
    expect(onEmailSubmit).toHaveBeenCalledWith("asha@example.com");
  });

  it("calls onGoogle from the Google button", async () => {
    const onGoogle = vi.fn(noop);
    render(<SignInPanel onGoogle={onGoogle} onEmailSubmit={noop} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(onGoogle).toHaveBeenCalledOnce();
  });

  it("shows the check-your-inbox state and a server error", () => {
    const { rerender } = render(
      <SignInPanel onGoogle={noop} onEmailSubmit={noop} sentTo="asha@example.com" />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeInTheDocument();
    expect(screen.getByText("asha@example.com")).toBeInTheDocument();
    rerender(<SignInPanel onGoogle={noop} onEmailSubmit={noop} error="Try again later." />);
    expect(screen.getByRole("alert")).toHaveTextContent("Try again later.");
  });
  it("says no email is sent when the local development provider is active", () => {
    render(<SignInPanel onGoogle={noop} onEmailSubmit={noop} devMode />);
    expect(screen.getByText("Local development sign-in: no email is sent.")).toBeInTheDocument();
    expect(screen.queryByText(/We email you/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in locally" })).toBeInTheDocument();
  });
  it("says Welcome with one line of invitation and keeps the fictional-money line", () => {
    render(<SignInPanel onGoogle={noop} onEmailSubmit={noop} />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome" })).toBeInTheDocument();
    expect(screen.getByText("Sign in or create an account to start shopping")).toBeInTheDocument();
    expect(screen.getByText(/fictional money/)).toBeInTheDocument();
  });
  it("after the email is sent shows the address with a Change link that goes back", async () => {
    const onUseDifferentEmail = vi.fn();
    render(
      <SignInPanel
        onGoogle={noop}
        onEmailSubmit={noop}
        sentTo="asha@example.com"
        onUseDifferentEmail={onUseDifferentEmail}
        afterSent={<p>code entry</p>}
      />,
    );
    expect(screen.getByText("code entry")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Change email address" }));
    expect(onUseDifferentEmail).toHaveBeenCalledOnce();
  });
});

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { type HandleCheckResult, HandleForm } from "./HandleForm";

const noop = () => Promise.resolve();
const free = (): Promise<HandleCheckResult> => Promise.resolve({ available: true });

function setup(over: Partial<Parameters<typeof HandleForm>[0]> = {}) {
  const onCheck = vi.fn(free);
  const onSubmit = vi.fn(noop);
  render(<HandleForm onCheck={onCheck} onSubmit={onSubmit} debounceMs={5} {...over} />);
  return { onCheck, onSubmit };
}

describe("HandleForm", () => {
  it("owner request: says in one line what a username is, with a labelled field and a format hint", () => {
    setup();
    expect(screen.getByRole("heading", { level: 1, name: "Choose your username" })).toBeInTheDocument();
    expect(screen.getByText(/your public name on reviews, your shop and your profile/i)).toHaveTextContent(
      /never your email or phone/i,
    );
    const input = screen.getByLabelText("Username");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("maxlength", "24");
    expect(screen.getByText(/You choose it once/)).toBeInTheDocument();
    expect(screen.getByText(/3 to 24 lowercase letters, numbers and hyphens/i)).toBeInTheDocument();
  });

  it("owner request: checks as the player types, debounced, with the lower-cased handle, and says Available in a status region", async () => {
    const { onCheck } = setup({ debounceMs: 150 });
    await userEvent.type(screen.getByLabelText("Username"), "Otter-482");
    expect(await screen.findByText(/otter-482 is available/i)).toBeInTheDocument();
    expect(onCheck).toHaveBeenCalledTimes(1); // typing fast makes one check for the final text
    expect(onCheck).toHaveBeenCalledWith("otter-482");
    expect(screen.getByLabelText("Username")).toHaveValue("otter-482");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/available/i);
    expect(screen.getByLabelText("Username").getAttribute("aria-describedby")).toContain(status.id);
  });

  it("owner request: shows why a handle is refused (taken, not allowed, too fast) and marks the field invalid", async () => {
    const onCheck = vi.fn((handle: string): Promise<HandleCheckResult> => {
      const reason = { "lamp-12": "TAKEN", "lamp-123": "NOT_ALLOWED", "lamp-1234": "RATE_LIMITED" }[handle];
      return Promise.resolve(
        reason === undefined ? { available: true } : { available: false, reason: reason as "TAKEN" },
      );
    });
    setup({ onCheck });
    const input = screen.getByLabelText("Username");
    await userEvent.type(input, "lamp-12");
    expect(await screen.findByText("That username is taken. Try another one.")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(input, "3");
    expect(await screen.findByText("That username is not allowed. Try another one.")).toBeInTheDocument();
    await userEvent.type(input, "4");
    expect(await screen.findByText(/checking too fast/i)).toBeInTheDocument();
  });

  it("owner request: obvious format mistakes are shown at once without asking the server", async () => {
    const { onCheck } = setup({ debounceMs: 100 });
    const input = screen.getByLabelText("Username");
    await userEvent.type(input, "lamp--one");
    expect(await screen.findByText(/single hyphens/i)).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, "lamp one");
    expect(await screen.findByText(/letters, numbers and hyphens only/i)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(onCheck).not.toHaveBeenCalled();
  });

  it("owner request: does not submit a handle known to be unavailable; submits an available one", async () => {
    const onCheck = vi.fn(
      (h: string): Promise<HandleCheckResult> =>
        Promise.resolve(h === "lamp-123" ? { available: false, reason: "TAKEN" } : { available: true }),
    );
    const { onSubmit } = setup({ onCheck });
    const input = screen.getByLabelText("Username");
    await userEvent.type(input, "lamp-123");
    await screen.findByText("That username is taken. Try another one.");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    await userEvent.clear(input);
    await userEvent.type(input, "lamp-124");
    await screen.findByText(/lamp-124 is available/i);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSubmit).toHaveBeenCalledWith("lamp-124");
  });

  it("owner request: an empty or too short handle asks for 3 to 24 characters on submit", async () => {
    const { onSubmit } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/at least 3 characters/i)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("owner request: offers suggestions as buttons that fill and check the field, and a way to ask for others", async () => {
    const onMoreSuggestions = vi.fn();
    const { onCheck } = setup({ suggestions: ["otter-482", "mango-17"], onMoreSuggestions });
    expect(screen.getByRole("group", { name: "Suggested usernames" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Use otter-482" }));
    expect(screen.getByLabelText("Username")).toHaveValue("otter-482");
    await waitFor(() => expect(onCheck).toHaveBeenCalledWith("otter-482"));
    await userEvent.click(screen.getByRole("button", { name: "Show other suggestions" }));
    expect(onMoreSuggestions).toHaveBeenCalledTimes(1);
  });

  it("owner request: shows no suggestion group when there are none, and the server's error above the form", () => {
    setup({ suggestions: [], error: "Something went wrong. Try again." });
    expect(screen.queryByRole("group", { name: "Suggested usernames" })).toBeNull();
    expect(screen.getByText("Something went wrong. Try again.")).toBeInTheDocument();
  });

  it("owner request: ignores a slow answer for an earlier handle", async () => {
    let releaseFirst: (r: HandleCheckResult) => void = () => undefined;
    const onCheck = vi.fn((h: string): Promise<HandleCheckResult> => {
      if (h !== "lamp-11") return Promise.resolve({ available: true });
      return new Promise((resolve) => {
        releaseFirst = resolve;
      });
    });
    setup({ onCheck });
    const input = screen.getByLabelText("Username");
    await userEvent.type(input, "lamp-11");
    await waitFor(() => expect(onCheck).toHaveBeenCalledWith("lamp-11"));
    await userEvent.type(input, "2");
    await screen.findByText(/lamp-112 is available/i);
    releaseFirst({ available: false, reason: "TAKEN" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/taken/i)).toBeNull();
    expect(screen.getByText(/lamp-112 is available/i)).toBeInTheDocument();
  });

  it("owner request: a failed check says so and does not block submitting (the server decides)", async () => {
    const onCheck = vi.fn(() => Promise.reject(new Error("offline")));
    const { onSubmit } = setup({ onCheck });
    await userEvent.type(screen.getByLabelText("Username"), "lamp-125");
    expect(await screen.findByText(/could not check/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSubmit).toHaveBeenCalledWith("lamp-125");
  });

  it("owner requirement: asks for suggestions close to the typed text after a pause, from two characters", async () => {
    const onSuggest = vi.fn();
    setup({ onSuggest, debounceMs: 60 });
    await userEvent.type(screen.getByLabelText("Username"), "m");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(onSuggest).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Username"), "oon");
    await waitFor(() => expect(onSuggest).toHaveBeenLastCalledWith("moon"));
  });

  it("owner review m2: says a DeluluPay-id-shaped username looks like a DeluluPay ID", async () => {
    const onCheck = vi.fn(
      (): Promise<HandleCheckResult> => Promise.resolve({ available: false, reason: "DELULUPAY_ID" }),
    );
    setup({ onCheck });
    await userEvent.type(screen.getByLabelText("Username"), "dm-abcdefghij");
    expect(
      await screen.findByText("That looks like a DeluluPay ID. Pick another username."),
    ).toBeInTheDocument();
  });
});

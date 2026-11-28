import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResendCountdown } from "./ResendCountdown";

async function tick(seconds: number) {
  for (let i = 0; i < seconds; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
}

describe("ResendCountdown", () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it("counts down in the line, then offers a Send again button that resends and restarts", async () => {
    const onResend = vi.fn().mockResolvedValue(undefined);
    render(<ResendCountdown seconds={3} onResend={onResend} />);
    expect(screen.getByText(/Didn’t get the code\?/)).toBeInTheDocument();
    expect(screen.getByText("Send again in 3 s")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send again" })).not.toBeInTheDocument();
    await tick(3);
    const button = screen.getByRole("button", { name: "Send again" });
    await userEvent.click(button);
    expect(onResend).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Send again in 3 s")).toBeInTheDocument();
  });
  it("keeps the countdown when the resend fails", async () => {
    const onResend = vi.fn().mockRejectedValue(new Error("nope"));
    render(<ResendCountdown seconds={1} onResend={onResend} />);
    await tick(1);
    await userEvent.click(screen.getByRole("button", { name: "Send again" }));
    expect(screen.getByRole("button", { name: "Send again" })).toBeInTheDocument();
  });
});

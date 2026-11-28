"use client";

import { type ComponentPropsWithRef, useEffect, useState } from "react";
import { cn } from "../../lib/cn";

export type ResendCountdownProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  /** Seconds to wait before sending again; the count starts when this mounts and after each resend. */
  seconds: number;
  /** Sends the code again. The countdown restarts when it resolves; the page shows its error. */
  onResend: () => Promise<void>;
  pending?: boolean;
};

/**
 * "Didn't get the code? Send again in N s", which turns into a "Send again" button when the wait
 * is over. A screen reader hears it every ten seconds and at zero, not every second.
 */
export function ResendCountdown({
  seconds,
  onResend,
  pending = false,
  className,
  ...props
}: ResendCountdownProps) {
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => setRemaining((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);

  async function resend() {
    try {
      await onResend();
      setRemaining(seconds);
    } catch {
      // the page shows the server's error
    }
  }

  const announce =
    remaining === 0
      ? "You can send the code again now."
      : remaining % 10 === 0
        ? `You can send the code again in ${remaining} seconds.`
        : null;

  return (
    <div className={cn("font-body text-sm text-fg-muted", className)} {...props}>
      <p>
        Didn’t get the code?{" "}
        {remaining > 0 ? (
          <span>Send again in {remaining} s</span>
        ) : (
          <button
            type="button"
            disabled={pending}
            onClick={() => void resend()}
            className="inline-flex min-h-touch items-center rounded-md font-medium text-action underline underline-offset-2 hover:text-action-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            Send again
          </button>
        )}
      </p>
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
    </div>
  );
}

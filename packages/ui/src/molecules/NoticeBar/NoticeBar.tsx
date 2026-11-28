import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "../../lib/cn";

export type NoticeBarProps = Omit<ComponentPropsWithRef<"section">, "children"> & {
  /** Accessible name of the region. */
  label: string;
  /** The message; may contain a link. */
  children: ReactNode;
  /** Text of the dismiss button. */
  dismissLabel: string;
  onDismiss: () => void;
};

/**
 * A small, non-blocking notice fixed to the bottom of the screen with one dismiss button. It sits
 * above the mobile tab bar and the quick cart bar (the Daydream base styles lift it, using the
 * `data-notice-bar` attribute) and never takes focus or traps it.
 */
export function NoticeBar({ label, children, dismissLabel, onDismiss, className, ...props }: NoticeBarProps) {
  return (
    <section
      aria-label={label}
      data-notice-bar=""
      className={cn(
        "fixed inset-x-0 bottom-[var(--notice-bar-bottom,0px)] z-20 border-t border-border bg-surface font-body text-sm text-fg shadow-bar",
        className,
      )}
      {...props}
    >
      <div className="mx-auto flex max-w-content flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1 [&_a]:inline-flex [&_a]:min-h-touch [&_a]:items-center [&_a]:text-action [&_a]:underline">
          {children}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex min-h-touch shrink-0 items-center justify-center self-start rounded-pill bg-action px-5 text-sm font-semibold text-fg-on-action sm:self-auto"
        >
          {dismissLabel}
        </button>
      </div>
    </section>
  );
}

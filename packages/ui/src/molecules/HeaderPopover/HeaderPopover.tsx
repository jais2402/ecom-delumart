"use client";

import { X } from "lucide-react";
import { type ComponentPropsWithRef, type FocusEvent, type MouseEvent, type ReactNode, useId } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";
import { useDismissable } from "../../lib/useDismissable";

export type HeaderPopoverProps = Omit<ComponentPropsWithRef<"div">, "children" | "title"> & {
  /** Where the trigger goes when JavaScript is not running, or when it is opened in a new tab. */
  href: string;
  /** The trigger's accessible name. */
  label: string;
  /** What the trigger shows (an icon, a badge); decorative, the label carries the name. */
  trigger: ReactNode;
  triggerClassName?: string;
  /** Accessible name of the panel, also its visible title in the phone sheet. */
  panelLabel: string;
  /** The panel's contents. */
  children: ReactNode;
  /** Extra classes for the panel, e.g. its desktop width. */
  panelClassName?: string;
  /** Which edge of the trigger the desktop panel lines up with. */
  align?: "right" | "left";
};

/**
 * A header link that, when pressed normally, opens a small panel under it instead of leaving the
 * page (a modified click, a middle click or no JavaScript still follows the link). The panel is
 * non-modal: Tab moves into it, Escape closes it and puts focus back on the trigger, and so does a
 * press outside or Tab moving out. Below 768px the panel is a bottom sheet with its own close button.
 */
export function HeaderPopover({
  href,
  label,
  trigger,
  triggerClassName,
  panelLabel,
  children,
  panelClassName,
  align = "right",
  className,
  ...props
}: HeaderPopoverProps) {
  const panelId = useId();
  const { open, setOpen, close, trigger: triggerRef, rootProps } = useDismissable<HTMLAnchorElement>();

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setOpen((value) => !value);
  }

  // Only Tab moving to another element closes the panel here; a pointer press outside is handled by
  // the hook, and an element removed under focus (a remove button) must not close it.
  function onBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget as Node | null;
    if (open && next && !event.currentTarget.contains(next)) setOpen(false);
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the wrapper only listens for Escape and focus leaving, on behalf of the trigger and panel inside it
    <div
      className={cn("relative", className)}
      {...props}
      ref={rootProps.ref}
      onKeyDown={rootProps.onKeyDown}
      onBlur={onBlur}
    >
      <a
        ref={triggerRef}
        href={href}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onClick}
        className={triggerClassName}
      >
        {trigger}
      </a>
      {open ? (
        <>
          <div
            aria-hidden="true"
            onClick={() => close(false)}
            className="fixed inset-0 z-40 bg-ink/50 md:hidden"
          />
          <div
            id={panelId}
            role="dialog"
            aria-label={panelLabel}
            className={cn(
              "fixed inset-x-0 bottom-0 z-50 max-h-[85vh] overflow-y-auto rounded-t-xl border border-border bg-surface pb-[env(safe-area-inset-bottom)] text-left text-fg shadow-overlay md:absolute md:inset-x-auto md:top-full md:bottom-auto md:mt-2 md:max-h-[70vh] md:w-80 md:rounded-lg md:pb-0",
              align === "right" ? "md:right-0" : "md:left-0",
              panelClassName,
            )}
          >
            <div className="flex items-center justify-between border-b border-border px-4 md:hidden">
              <span className="font-body text-base font-bold">{panelLabel}</span>
              <button
                type="button"
                aria-label={`Close ${panelLabel.toLowerCase()}`}
                onClick={() => close(true)}
                className="inline-flex min-h-touch min-w-touch items-center justify-center rounded-pill hover:bg-surface-raised"
              >
                <Icon icon={X} />
              </button>
            </div>
            {children}
          </div>
        </>
      ) : null}
    </div>
  );
}

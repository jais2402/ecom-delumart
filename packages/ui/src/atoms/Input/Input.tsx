import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";

/** Shared look for text-like form controls. */
/**
 * Shared field styles. focus-within draws the focus ring even when focus sits inside the control's
 * own parts (date and time inputs move it into their segments, where :focus-visible on the input
 * itself does not match).
 */
export const fieldClasses =
  "min-h-touch w-full rounded-md border border-border-strong bg-surface px-3 font-body text-base text-fg placeholder:text-fg-muted disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus";

export type InputProps = ComponentPropsWithRef<"input"> & {
  invalid?: boolean;
};

export function Input({ className, invalid, type = "text", ...props }: InputProps) {
  return (
    <input
      type={type}
      aria-invalid={invalid ? true : props["aria-invalid"]}
      className={cn(fieldClasses, className)}
      {...props}
    />
  );
}

"use client";

import {
  type ChangeEvent,
  type ClipboardEvent,
  type ComponentPropsWithRef,
  type KeyboardEvent,
  useRef,
} from "react";
import { cn } from "../../lib/cn";

export type CodeBoxesProps = Omit<ComponentPropsWithRef<"fieldset">, "onChange" | "children"> & {
  /** The group's accessible name, e.g. "Sign-in code". */
  label: string;
  /** The digits so far (only digits, at most `length`). */
  value: string;
  onChange: (value: string) => void;
  length?: number;
  disabled?: boolean;
  invalid?: boolean;
  /** Id of text that describes the group, such as a hint or an error. */
  describedBy?: string;
};

const digitsOnly = (text: string, length: number) => text.replace(/\D/g, "").slice(0, length);

/**
 * A code entered as separate single-digit boxes. Typing a digit moves on to the next box, Backspace
 * in an empty box moves back, the arrow keys move between boxes, and pasting a whole code fills
 * every box. The group is named by `label` and each box is "Digit N of M"; phones get the numeric
 * keyboard and the first box offers the one-time-code autofill.
 */
export function CodeBoxes({
  label,
  value,
  onChange,
  length = 6,
  disabled = false,
  invalid = false,
  describedBy,
  className,
  ...props
}: CodeBoxesProps) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const focusBox = (index: number) => {
    const box = refs.current[Math.max(0, Math.min(length - 1, index))];
    box?.focus();
    box?.select();
  };

  function setDigit(index: number, text: string) {
    let typed = digitsOnly(text, length);
    // a digit typed into a box that already holds one replaces it
    if (typed.length === 2 && (value[index] ?? "") !== "") typed = typed.slice(-1);
    const next = value.split("");
    while (next.length < index) next.push("");
    if (typed === "") {
      next[index] = "";
      onChange(next.join("").slice(0, length));
      return;
    }
    // more than one digit arriving at once (autofill, paste into a box) fills from this box on
    const chars = typed.split("");
    chars.forEach((char, offset) => {
      if (index + offset < length) next[index + offset] = char;
    });
    onChange(next.join("").slice(0, length));
    focusBox(Math.min(index + chars.length, length - 1));
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
    if (event.key === "Backspace" && (value[index] ?? "") === "") {
      event.preventDefault();
      if (index > 0) {
        const next = value.split("");
        next[index - 1] = "";
        onChange(next.join("").slice(0, length));
        focusBox(index - 1);
      }
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusBox(index - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      focusBox(index + 1);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = digitsOnly(event.clipboardData.getData("text"), length);
    if (pasted === "") return;
    event.preventDefault();
    onChange(pasted);
    focusBox(pasted.length >= length ? length - 1 : pasted.length);
  }

  return (
    <fieldset
      {...(describedBy ? { "aria-describedby": describedBy } : {})}
      className={cn("m-0 flex min-w-0 flex-col gap-2 border-0 p-0", className)}
      {...props}
    >
      <legend className="mb-2 p-0 font-body text-sm font-medium text-fg">{label}</legend>
      <div className="flex gap-2">
        {Array.from({ length }, (_, index) => (
          <input
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed boxes, position is identity
            key={index}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete={index === 0 ? "one-time-code" : "off"}
            maxLength={index === 0 ? length : 2}
            aria-label={`Digit ${index + 1} of ${length}`}
            aria-invalid={invalid || undefined}
            disabled={disabled}
            value={value[index] ?? ""}
            onChange={(event: ChangeEvent<HTMLInputElement>) => setDigit(index, event.target.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            onPaste={onPaste}
            onFocus={(event) => event.target.select()}
            className={cn(
              "h-12 min-w-0 flex-1 rounded-md border bg-surface text-center font-mono text-xl text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50 min-h-touch",
              invalid ? "border-danger" : "border-border-strong",
            )}
          />
        ))}
      </div>
    </fieldset>
  );
}

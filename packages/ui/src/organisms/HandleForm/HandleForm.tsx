"use client";

import { type HandleProblem, validateHandle } from "@delulu/core";
import {
  type ComponentPropsWithRef,
  type FormEvent,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "../../atoms/Button";
import { Heading } from "../../atoms/Heading";
import { Input } from "../../atoms/Input";
import { Label } from "../../atoms/Label";
import { cn } from "../../lib/cn";
import { Alert } from "../../molecules/Alert";

/** What the availability check answers (the web server's /onboarding/handle/check). */
export type HandleCheckResult =
  | { available: true }
  | { available: false; reason: "INVALID" | "NOT_ALLOWED" | "TAKEN" | "RATE_LIMITED" | "DELULUPAY_ID" };

export const HANDLE_CHECK_DEBOUNCE_MS = 400;

export type HandleFormProps = Omit<ComponentPropsWithRef<"div">, "children" | "onSubmit"> & {
  /** Saves the chosen handle (already lower case). */
  onSubmit: (handle: string) => Promise<void>;
  /** Asks the server whether a handle is free; called after the player pauses typing. */
  onCheck: (handle: string) => Promise<HandleCheckResult>;
  /** Available usernames to offer, made from the typed text and a word list, never from account details. */
  suggestions?: readonly string[];
  /** Asks for other suggestions. */
  onMoreSuggestions?: () => void;
  /** Called after the player pauses typing (2 or more characters), to refresh the suggestions close to the text. */
  onSuggest?: (typed: string) => void;
  pending?: boolean;
  error?: string | null;
  debounceMs?: number;
  headingRef?: Ref<HTMLHeadingElement>;
};

const MIN_CHARS = 3;
const MAX_CHARS = 24;

const REFUSED: Record<"INVALID" | "NOT_ALLOWED" | "TAKEN" | "RATE_LIMITED" | "DELULUPAY_ID", string> = {
  INVALID: "A username is 3 to 24 lowercase letters, numbers and single hyphens.",
  NOT_ALLOWED: "That username is not allowed. Try another one.",
  TAKEN: "That username is taken. Try another one.",
  DELULUPAY_ID: "That looks like a DeluluPay ID. Pick another username.",
  RATE_LIMITED: "You are checking too fast. Wait a moment, then keep typing.",
};

const LOCAL: Record<HandleProblem, string | null> = {
  TOO_SHORT: null,
  TOO_LONG: "A username is at most 24 characters.",
  BAD_CHARACTERS: "Use letters, numbers and hyphens only.",
  HYPHEN_EDGE: "A username cannot start or end with a hyphen.",
  DOUBLE_HYPHEN: "Use single hyphens only, between letters or numbers.",
  RESERVED: REFUSED.NOT_ALLOWED,
};

type Status =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "local"; message: string }
  | { kind: "failed" }
  | { kind: "result"; handle: string; result: HandleCheckResult };

export function HandleForm({
  onSubmit,
  onCheck,
  suggestions = [],
  onMoreSuggestions,
  onSuggest,
  pending = false,
  error,
  debounceMs = HANDLE_CHECK_DEBOUNCE_MS,
  headingRef,
  className,
  ...props
}: HandleFormProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const statusId = `${id}-status`;
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const checkRef = useRef(onCheck);
  checkRef.current = onCheck;
  const suggestRef = useRef(onSuggest);
  suggestRef.current = onSuggest;

  // Suggestions close to what is typed, after a pause (not on every key)
  useEffect(() => {
    if (value.length < 2) return;
    const timer = setTimeout(() => suggestRef.current?.(value), debounceMs);
    return () => clearTimeout(timer);
  }, [value, debounceMs]);

  // Check after a pause in typing. Each change cancels the earlier wait and ignores its answer.
  useEffect(() => {
    setSubmitError(null);
    if (value.length < MIN_CHARS) {
      setStatus({ kind: "idle" });
      return;
    }
    const local = validateHandle(value);
    if (!local.ok) {
      const message = LOCAL[local.code];
      setStatus(message === null ? { kind: "idle" } : { kind: "local", message });
      return;
    }
    setStatus({ kind: "checking" });
    let current = true;
    const timer = setTimeout(() => {
      checkRef.current(value).then(
        (result) => {
          if (current) setStatus({ kind: "result", handle: value, result });
        },
        () => {
          if (current) setStatus({ kind: "failed" });
        },
      );
    }, debounceMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [value, debounceMs]);

  function change(raw: string) {
    setValue(raw.toLowerCase().slice(0, MAX_CHARS));
  }

  const refused =
    status.kind === "local"
      ? status.message
      : status.kind === "result" && !status.result.available
        ? REFUSED[status.result.reason]
        : null;
  const availableNow = status.kind === "result" && status.result.available ? status.handle : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (value.length < MIN_CHARS) {
      setSubmitError("A username needs at least 3 characters.");
      inputRef.current?.focus();
      return;
    }
    if (refused !== null) {
      inputRef.current?.focus();
      return;
    }
    setSubmitError(null);
    void onSubmit(value).catch(() => undefined);
  }

  let statusText: string | null = null;
  if (status.kind === "checking") statusText = "Checking...";
  else if (status.kind === "failed") statusText = "We could not check that just now. You can still continue.";
  else if (availableNow !== null) statusText = `${availableNow} is available.`;
  else if (refused !== null) statusText = refused;
  else if (submitError !== null) statusText = submitError;

  const invalid = refused !== null || submitError !== null;

  return (
    <div className={cn("flex flex-col gap-4", className)} {...props}>
      <Heading level={1} size="md" tabIndex={-1} ref={headingRef}>
        Choose your username
      </Heading>
      <p className="font-body text-base text-fg">
        Your username is your public name on reviews, your shop and your profile. It is never your email or
        phone. You choose it once, so pick one you will want to keep.
      </p>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor={id}>Username</Label>
          <Input
            id={id}
            ref={inputRef}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            maxLength={MAX_CHARS}
            invalid={invalid}
            aria-describedby={`${hintId} ${statusId}`}
            value={value}
            onChange={(event) => change(event.target.value)}
          />
          <p id={hintId} className="font-body text-sm text-fg-muted">
            3 to 24 lowercase letters, numbers and hyphens. It cannot be changed later.
          </p>
          <p
            id={statusId}
            role="status"
            aria-live="polite"
            className={cn(
              "min-h-5 font-body text-sm font-medium",
              invalid ? "text-danger" : availableNow !== null ? "text-success" : "text-fg-muted",
            )}
          >
            {statusText}
          </p>
        </div>
        {suggestions.length > 0 ? (
          <fieldset className="flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="mb-1 font-body text-sm text-fg-muted">Suggested usernames</legend>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((suggestion) => (
                <Button
                  key={suggestion}
                  variant="secondary"
                  size="sm"
                  aria-label={`Use ${suggestion}`}
                  onClick={() => {
                    change(suggestion);
                    inputRef.current?.focus();
                  }}
                >
                  {suggestion}
                </Button>
              ))}
              {onMoreSuggestions ? (
                <Button variant="ghost" size="sm" onClick={onMoreSuggestions}>
                  Show other suggestions
                </Button>
              ) : null}
            </div>
          </fieldset>
        ) : null}
        <Button type="submit" variant="cta" size="lg" loading={pending}>
          Continue
        </Button>
      </form>
    </div>
  );
}

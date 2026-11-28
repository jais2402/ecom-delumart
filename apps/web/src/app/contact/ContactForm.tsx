"use client";

import { CONTACT_RULES, CONTACT_TOPIC_LABELS, CONTACT_TOPICS, type ContactTopic } from "@delulu/core";
import { Alert, Button, FormField, Input, Select, Textarea } from "@delulu/ui";
import { type FormEvent, useState } from "react";
import { Challenge } from "../_components/Challenge";
import { ApiError, api } from "../_lib/api";
import { useSession } from "../_lib/session-store";
import { studioErrorText } from "../_lib/studio";

const chars = (s: string) => [...s.trim()].length;

const REASON_TEXT: Record<string, string> = {
  LINK: "Remove the link.",
  EMAIL: "Remove the email address (use the reply address field instead).",
  PHONE: "Remove the phone number or long number.",
  PAYMENT: "Remove payment details such as card numbers or PINs.",
  BLOCKED_TERM: "Rephrase: a word here is not allowed.",
  INVISIBLE: "Remove hidden characters.",
  CONTROL_CHARACTERS: "Remove special control characters.",
};

/**
 * The "Contact us" form (decision #27): a topic, a message and, only when signed out, an optional
 * reply address. Signed in, a reply goes to the account, so no address is asked for. The security
 * check (Turnstile) appears when the deployment asks for one; its token is used once.
 */
export function ContactForm({ challengeSiteKey }: { challengeSiteKey: string | null }) {
  const session = useSession();
  const signedIn = session.status === "signedIn";
  const [topic, setTopic] = useState<ContactTopic | "">("");
  const [text, setText] = useState("");
  const [email, setEmail] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);

  const topicProblem = topic === "" ? "Choose a topic." : null;
  const textProblem =
    chars(text) === 0
      ? "Write your message."
      : chars(text) > CONTACT_RULES.bodyMaxChars
        ? `Use ${CONTACT_RULES.bodyMaxChars} characters or fewer.`
        : null;
  const emailProblem =
    !signedIn && email.trim() !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ? "Enter an email address like name@example.com, or leave it empty."
      : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShown(true);
    setError(null);
    if (topicProblem || textProblem || emailProblem) return;
    if (challengeSiteKey !== null && challenge === null) {
      setError("Complete the security check below first.");
      return;
    }
    setBusy(true);
    const token = challenge;
    setChallenge(null);
    setGeneration((g) => g + 1);
    try {
      await api("/api/v1/contact", {
        method: "POST",
        body: {
          topic,
          message: text.trim(),
          ...(!signedIn && email.trim() !== "" ? { replyEmail: email.trim() } : {}),
          ...(token === null ? {} : { challenge: token }),
        },
      });
      setSent(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === "VALIDATION_FAILED" && Array.isArray(e.details.reasons)) {
        const codes = (e.details.reasons as { code?: unknown }[]).map((r) => String(r.code));
        setError(
          [...new Set(codes.map((c) => REASON_TEXT[c] ?? "Change the message and try again."))].join(" "),
        );
      } else setError(studioErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (sent)
    return (
      <Alert tone="success" title="Message sent">
        Thank you.{" "}
        {signedIn ? "We will reply in your account." : "If you left an address, we may write back."}
      </Alert>
    );

  return (
    <form
      aria-label="Contact us"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex max-w-reading flex-col gap-4 rounded-lg bg-surface p-5 md:p-6"
    >
      <FormField label="Topic" required error={shown ? topicProblem : null}>
        {(control) => (
          <Select {...control} value={topic} onChange={(e) => setTopic(e.target.value as ContactTopic | "")}>
            <option value="">Choose a topic</option>
            {CONTACT_TOPICS.map((t) => (
              <option key={t} value={t}>
                {CONTACT_TOPIC_LABELS[t]}
              </option>
            ))}
          </Select>
        )}
      </FormField>
      <FormField
        label="Message"
        required
        hint={`${chars(text)} of ${CONTACT_RULES.bodyMaxChars} characters. No links, phone numbers or card numbers.`}
        error={shown ? textProblem : null}
      >
        {(control) => (
          <Textarea {...control} rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        )}
      </FormField>
      {signedIn ? null : (
        <FormField
          label="Reply address (optional)"
          hint="Only if you would like an answer. It is stored encrypted and shown only to the team member who replies."
          error={shown ? emailProblem : null}
        >
          {(control) => (
            <Input
              {...control}
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </FormField>
      )}
      <Challenge siteKey={challengeSiteKey} action="contact" onToken={setChallenge} generation={generation} />
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Button type="submit" disabled={busy} className="self-start">
        Send message
      </Button>
    </form>
  );
}

"use client";

import { formatCountdown, STORE_NEWS_RULES } from "@delulu/core";
import { Alert, Button, FormField, Heading, Input, Text, Textarea } from "@delulu/ui";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type AdminActionItem, actionErrorText, formatWhen } from "../../_lib/admin-actions";
import { api } from "../../_lib/api";
import { studioErrorText } from "../../_lib/studio";
import { PageHeading } from "../PageHeading";
import { type ConsoleAccess, ConsoleFrame, ConsoleGate, isDenied } from "./ConsoleFrame";
import { WaitingCard } from "./PendingActionsScreen";

const REASON = { min: 5, max: 500 } as const;

interface StoreNewsOverview {
  serverNow: string;
  delaySeconds: number;
  rules: { maxChars: number; maxDays: number };
  current: { text: string; link: string | null; endsAt: string | null; publishedAt: string } | null;
  pending: AdminActionItem[];
}

const chars = (s: string) => [...s.trim()].length;

/**
 * /console/store-news: the store announcement shown in the storefront's "Store news" bar beside the
 * automatic fee notices (decision #27). Publishing and clearing go through the 24-hour delayed,
 * cancellable queue (decision #16): nothing changes from this page at once. The text is screened on
 * the server (no links or contact details in it; the link field takes a page of this site).
 */
export function StoreNewsScreen() {
  const [access, setAccess] = useState<ConsoleAccess>("checking");
  const [data, setData] = useState<StoreNewsOverview | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<StoreNewsOverview>("/api/v1/admin/store-news"));
      setAccess("allowed");
    } catch (error) {
      if (isDenied(error)) setAccess("denied");
      else {
        setMessage(studioErrorText(error));
        setAccess("error");
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (access !== "allowed" || data === null)
    return (
      <ConsoleGate
        access={access === "allowed" ? "checking" : access}
        message={message}
        onRetry={() => void load()}
      />
    );

  const delayText = formatCountdown(data.delaySeconds);
  const done = (text: string) => {
    setNotice(text);
    void load();
  };

  return (
    <ConsoleFrame current="/console/store-news">
      <div className="flex flex-col gap-6">
        <PageHeading>Store news</PageHeading>
        <Text size="sm" muted>
          A short note for every shopper, shown in the Store news bar beside the fee notices. Publishing or
          clearing it waits {delayText} and can be cancelled until then.
        </Text>
        <span role="status" aria-live="polite" className="sr-only">
          {notice ?? ""}
        </span>
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <section
          aria-labelledby="sn-current"
          className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
        >
          <Heading level={2} size="sm" id="sn-current">
            Showing now
          </Heading>
          {data.current === null ? (
            <Text size="sm" muted>
              Nothing. Shoppers see only the automatic fee notices.
            </Text>
          ) : (
            <>
              <Text className="break-words">{data.current.text}</Text>
              <Text size="sm" muted>
                {data.current.link === null ? "No link." : `Links to ${data.current.link}.`}{" "}
                {data.current.endsAt === null ? "No end date." : `Ends ${formatWhen(data.current.endsAt)}.`}
              </Text>
              {data.pending.length === 0 ? <ClearForm delayText={delayText} onDone={done} /> : null}
            </>
          )}
        </section>

        {data.pending.length > 0 ? (
          <section aria-labelledby="sn-waiting" className="flex flex-col gap-3">
            <Heading level={2} size="sm" id="sn-waiting">
              Waiting
            </Heading>
            {data.pending.map((a) => (
              <WaitingCard key={a.id} action={a} serverNow={Date.parse(data.serverNow)} onDone={done} />
            ))}
          </section>
        ) : (
          <PublishForm rules={data.rules} delayText={delayText} onDone={done} />
        )}
      </div>
    </ConsoleFrame>
  );
}

function reasonProblemOf(reason: string): string | null {
  const n = chars(reason);
  if (n < REASON.min) return `Give a reason of at least ${REASON.min} characters.`;
  if (n > REASON.max) return `Use ${REASON.max} characters or fewer.`;
  return null;
}

function PublishForm({
  rules,
  delayText,
  onDone,
}: {
  rules: StoreNewsOverview["rules"];
  delayText: string;
  onDone: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const [link, setLink] = useState("");
  const [ends, setEnds] = useState("");
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const max = Math.min(rules.maxChars, STORE_NEWS_RULES.maxChars);
  const textProblem =
    chars(text) === 0
      ? "Write the announcement."
      : chars(text) > max
        ? `Use ${max} characters or fewer.`
        : null;
  const linkProblem =
    link.trim() !== "" && !link.trim().startsWith("/") ? "Use a page of this site, such as /deals." : null;
  const endsAt = ends === "" ? null : new Date(ends);
  const endsProblem = endsAt !== null && Number.isNaN(endsAt.getTime()) ? "Choose a date and time." : null;
  const reasonProblem = reasonProblemOf(reason);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShown(true);
    setError(null);
    if (textProblem || linkProblem || endsProblem || reasonProblem) return;
    setBusy(true);
    try {
      await api("/api/v1/admin/store-news", {
        method: "POST",
        body: {
          text: text.trim(),
          link: link.trim() === "" ? null : link.trim(),
          endsAt: endsAt === null ? null : endsAt.toISOString(),
          reason: reason.trim(),
        },
      });
      setText("");
      setLink("");
      setEnds("");
      setReason("");
      setShown(false);
      onDone(`Proposed: publish the store news. It shows after ${delayText}, unless you cancel it.`);
    } catch (e) {
      setError(actionErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Publish store news"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-3"
    >
      <Heading level={2} size="sm">
        Publish new store news
      </Heading>
      <FormField
        label="Announcement"
        required
        hint={`${chars(text)} of ${max} characters. One line; no links, emails or phone numbers.`}
        error={shown ? textProblem : null}
      >
        {(control) => (
          <Textarea {...control} rows={2} value={text} onChange={(e) => setText(e.target.value)} />
        )}
      </FormField>
      <FormField
        label="Link (optional)"
        hint="A page of this site, such as /deals."
        error={shown ? linkProblem : null}
      >
        {(control) => (
          <Input {...control} autoComplete="off" value={link} onChange={(e) => setLink(e.target.value)} />
        )}
      </FormField>
      <FormField
        label="Ends (optional)"
        hint={`After the ${delayText} wait and within ${rules.maxDays} days. Leave empty to keep it until it is cleared.`}
        error={shown ? endsProblem : null}
      >
        {(control) => (
          <Input {...control} type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} />
        )}
      </FormField>
      <FormField
        label="Reason"
        required
        hint={`${chars(reason)} of ${REASON.max} characters. It is kept in the audit log; no links or contact details.`}
        error={shown ? reasonProblem : null}
      >
        {(control) => (
          <Textarea {...control} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        )}
      </FormField>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Button type="submit" disabled={busy} className="self-start">
        Propose store news
      </Button>
    </form>
  );
}

function ClearForm({ delayText, onDone }: { delayText: string; onDone: (text: string) => void }) {
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonProblem = reasonProblemOf(reason);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setShown(true);
    setError(null);
    if (reasonProblem) return;
    setBusy(true);
    try {
      await api("/api/v1/admin/store-news/clear", { method: "POST", body: { reason: reason.trim() } });
      setReason("");
      setShown(false);
      onDone(`Proposed: clear the store news. It disappears after ${delayText}, unless you cancel it.`);
    } catch (e) {
      setError(actionErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Clear store news"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-3"
    >
      <FormField
        label="Reason for clearing"
        required
        hint="It is kept in the audit log; no links or contact details."
        error={shown ? reasonProblem : null}
      >
        {(control) => (
          <Textarea {...control} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        )}
      </FormField>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      <Button type="submit" variant="secondary" disabled={busy} className="self-start">
        Propose clearing
      </Button>
    </form>
  );
}

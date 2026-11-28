"use client";

import { CONTACT_TOPIC_LABELS, type ContactTopic } from "@delulu/core";
import { Alert, Badge, Button, EmptyState, FilterTabs, Heading, Pagination, Text } from "@delulu/ui";
import { useCallback, useEffect, useState } from "react";
import { formatWhen } from "../../_lib/admin-actions";
import { ApiError, api } from "../../_lib/api";
import { studioErrorText } from "../../_lib/studio";
import { PageHeading } from "../PageHeading";
import { type ConsoleAccess, ConsoleFrame, ConsoleGate, isDenied } from "./ConsoleFrame";

type Status = "OPEN" | "HANDLED" | "ALL";

interface MessageSummary {
  id: string;
  topic: ContactTopic;
  status: "OPEN" | "HANDLED";
  flags: string[];
  signedIn: boolean;
  hasReplyEmail: boolean;
  createdAt: string;
  handledAt: string | null;
  excerpt: string;
}

interface MessageDetail extends Omit<MessageSummary, "excerpt"> {
  body: string;
  username: string | null;
}

interface MessagePage {
  items: MessageSummary[];
  page: number;
  totalPages: number;
  total: number;
  openCount: number;
}

const FLAG_TEXT: Record<string, string> = {
  OFFICIAL: "Sounds official",
  BRAND: "Names a brand",
  CAPS: "Shouting",
  WATCH: "Worth a look",
};

const topicText = (t: string) => CONTACT_TOPIC_LABELS[t as ContactTopic] ?? t;

/**
 * /console/messages: the "Contact us" messages (decision #27). Lists never show a reply address; the
 * detail shows the text and, for a signed-in sender, their public username. Revealing a signed-out
 * sender's reply address needs a sign-in within the last five minutes and is written to the audit log
 * every time. Marking a message handled is audited too.
 */
export function MessagesScreen() {
  const [access, setAccess] = useState<ConsoleAccess>("checking");
  const [status, setStatus] = useState<Status>("OPEN");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<MessagePage | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await api<MessagePage>(`/api/v1/admin/messages?status=${status}&page=${page}`));
      setAccess("allowed");
    } catch (error) {
      if (isDenied(error)) setAccess("denied");
      else {
        setMessage(studioErrorText(error));
        setAccess("error");
      }
    }
  }, [status, page]);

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

  return (
    <ConsoleFrame current="/console/messages">
      <div className="flex flex-col gap-6">
        <PageHeading>Messages</PageHeading>
        <Text size="sm" muted>
          What shoppers sent through Contact us. {data.openCount} open.
        </Text>
        <FilterTabs
          label="Show messages"
          options={[
            { key: "OPEN", label: "Open" },
            { key: "HANDLED", label: "Handled" },
            { key: "ALL", label: "All" },
          ]}
          value={status}
          onChange={(key) => {
            setStatus(key as Status);
            setPage(1);
            setSelected(null);
          }}
        />
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section aria-labelledby="msg-list" className="flex min-w-0 flex-col gap-3">
            <Heading level={2} size="sm" id="msg-list">
              {status === "OPEN"
                ? "Open messages"
                : status === "HANDLED"
                  ? "Handled messages"
                  : "All messages"}
            </Heading>
            {data.items.length === 0 ? (
              <EmptyState title="No messages here" description="New messages appear here as they arrive." />
            ) : (
              <ul className="flex flex-col gap-2">
                {data.items.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      aria-pressed={selected === m.id}
                      onClick={() => setSelected(m.id)}
                      className="flex min-h-touch w-full flex-col gap-1 rounded-lg border border-border bg-surface p-3 text-left hover:bg-action-soft aria-pressed:border-action"
                    >
                      <span className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold">{topicText(m.topic)}</span>
                        <Badge tone={m.status === "OPEN" ? "info" : "neutral"}>
                          {m.status === "OPEN" ? "Open" : "Handled"}
                        </Badge>
                        {m.flags.map((f) => (
                          <Badge key={f} tone="warning">
                            {FLAG_TEXT[f] ?? f}
                          </Badge>
                        ))}
                      </span>
                      <span className="break-words text-sm">{m.excerpt}</span>
                      <span className="text-fg-muted text-xs">
                        {formatWhen(m.createdAt)} · {m.signedIn ? "Signed in" : "Signed out"}
                        {m.hasReplyEmail ? " · Left a reply address" : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {data.totalPages > 1 ? (
              <Pagination page={data.page} pageCount={data.totalPages} onPageChange={(p) => setPage(p)} />
            ) : null}
          </section>
          <section aria-labelledby="msg-detail" className="flex min-w-0 flex-col gap-3">
            <Heading level={2} size="sm" id="msg-detail">
              Message
            </Heading>
            {selected === null ? (
              <Text size="sm" muted>
                Choose a message to read it.
              </Text>
            ) : (
              <MessageDetailPanel key={selected} id={selected} onChanged={() => void load()} />
            )}
          </section>
        </div>
      </div>
    </ConsoleFrame>
  );
}

function MessageDetailPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ message: MessageDetail }>(`/api/v1/admin/messages/${id}`)
      .then((r) => {
        if (live) setDetail(r.message);
      })
      .catch((e: unknown) => {
        if (live) setError(studioErrorText(e));
      });
    return () => {
      live = false;
    };
  }, [id]);

  async function reveal() {
    setBusy(true);
    setError(null);
    try {
      setEmail(
        (
          await api<{ email: string }>(`/api/v1/admin/messages/${id}/reveal-email`, {
            method: "POST",
            body: {},
          })
        ).email,
      );
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "REAUTH_REQUIRED"
          ? "Sign in again to see the reply address (it needs a sign-in within the last five minutes)."
          : studioErrorText(e),
      );
    } finally {
      setBusy(false);
    }
  }

  async function markHandled() {
    setBusy(true);
    setError(null);
    try {
      setDetail(
        (
          await api<{ message: MessageDetail }>(`/api/v1/admin/messages/${id}/handled`, {
            method: "POST",
            body: {},
          })
        ).message,
      );
      onChanged();
    } catch (e) {
      setError(studioErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (detail === null) return error ? <Alert tone="danger">{error}</Alert> : <Text size="sm">Loading…</Text>;
  return (
    <article
      aria-label={`Message about ${topicText(detail.topic)}`}
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <Text size="sm" muted>
        {topicText(detail.topic)} · {formatWhen(detail.createdAt)} ·{" "}
        {detail.signedIn
          ? detail.username
            ? `Signed in as @${detail.username}`
            : "Signed in"
          : "Signed out"}
      </Text>
      <Text className="whitespace-pre-wrap break-words">{detail.body}</Text>
      {detail.hasReplyEmail ? (
        email === null ? (
          <Button variant="secondary" className="self-start" disabled={busy} onClick={() => void reveal()}>
            Show reply address
          </Button>
        ) : (
          <Text size="sm">
            Reply address: <span className="break-all font-semibold">{email}</span>
          </Text>
        )
      ) : (
        <Text size="sm" muted>
          {detail.signedIn ? "No reply address: the sender was signed in." : "No reply address given."}
        </Text>
      )}
      {detail.status === "OPEN" ? (
        <Button className="self-start" disabled={busy} onClick={() => void markHandled()}>
          Mark handled
        </Button>
      ) : (
        <Badge tone="neutral" className="self-start">
          Handled {detail.handledAt ? formatWhen(detail.handledAt) : ""}
        </Badge>
      )}
      {error ? <Alert tone="danger">{error}</Alert> : null}
    </article>
  );
}

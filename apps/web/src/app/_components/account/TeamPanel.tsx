"use client";

import { Alert, Button, EmptyState, Heading, Text } from "@delulu/ui";
import { useState } from "react";
import { api } from "../../_lib/api";
import { formatWhen } from "../../_lib/orders";
import { type InvitationsResponse, teamErrorText } from "../../_lib/team";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { PageHeading } from "../PageHeading";

/**
 * /account/team: invitations to join a shop's team, answered here, in the invitee's own account, and the
 * person's current place on a team. A shop team member sees only the drafts they are assigned.
 */
export function TeamPanel() {
  const loaded = useApiGet<InvitationsResponse>("/api/v1/me/team");
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function respond(inviteId: string, accept: boolean) {
    setBusy(inviteId + String(accept));
    setMessage(null);
    try {
      const r = await api<{ state: string }>(`/api/v1/me/team/invitations/${inviteId}`, {
        method: "POST",
        body: { accept },
      });
      setMessage({
        tone: r.state === "EXPIRED" ? "danger" : "success",
        text:
          r.state === "ACTIVE"
            ? "You joined the team. Open your workspace to see the drafts you are given."
            : r.state === "DECLINED"
              ? "You declined the invitation."
              : "That invitation has expired. Ask the shop to send a new one.",
      });
      loaded.reload();
    } catch (e) {
      setMessage({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function blockInviter(inviteId: string) {
    setBusy(`block${inviteId}`);
    setMessage(null);
    try {
      await api(`/api/v1/me/team/invitations/${inviteId}/block`, { method: "POST" });
      setMessage({ tone: "success", text: "You declined and blocked invitations from that shop." });
      loaded.reload();
    } catch (e) {
      setMessage({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function unblock(companyId: string) {
    setBusy(`unblock${companyId}`);
    setMessage(null);
    try {
      await api(`/api/v1/me/team/blocks/${companyId}`, { method: "DELETE" });
      setMessage({ tone: "success", text: "Invitations from that shop can reach you again." });
      loaded.reload();
    } catch (e) {
      setMessage({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function leave() {
    setBusy("leave");
    setMessage(null);
    try {
      await api("/api/v1/me/team/leave", { method: "POST" });
      setMessage({ tone: "success", text: "You left the team." });
      loaded.reload();
    } catch (e) {
      setMessage({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeading>Shop team</PageHeading>
      <Text muted>
        A shop owner can invite you by your public handle. You choose whether to join. A team member sees only
        the drafts the owner gives them and can propose a price on them. They cannot see the shop's orders,
        earnings or coupons, and cannot buy from that shop or use its coupons, now or after they leave.
      </Text>
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      {loaded.status === "loading" ? <LoadingBlock rows={2} label="Loading your invitations" /> : null}
      {loaded.status === "error" ? <ErrorBlock message={loaded.message} onRetry={loaded.reload} /> : null}
      {loaded.status === "ready" && loaded.data.membership ? (
        <section
          aria-labelledby="tp-current"
          className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4"
        >
          <Heading level={2} size="sm" id="tp-current">
            Your place on a team
          </Heading>
          <Text>
            You work with{" "}
            {loaded.data.membership.storeHandle ? (
              <a href={`/store/${loaded.data.membership.storeHandle}`} className="text-action underline">
                {loaded.data.membership.storeName}
              </a>
            ) : (
              loaded.data.membership.storeName
            )}{" "}
            since {formatWhen(loaded.data.membership.since)}.
          </Text>
          <div className="flex flex-wrap gap-2">
            <a href="/workspace" className="inline-flex min-h-touch items-center text-action underline">
              Open your workspace
            </a>
            <Button variant="secondary" loading={busy === "leave"} onClick={() => void leave()}>
              Leave the team
            </Button>
          </div>
        </section>
      ) : null}
      {loaded.status === "ready" ? (
        <section aria-labelledby="tp-invites" className="flex flex-col gap-3">
          <Heading level={2} size="sm" id="tp-invites">
            Invitations
          </Heading>
          {loaded.data.invitations.length === 0 ? (
            <EmptyState
              title="No invitations right now"
              description="When a shop invites you, it will show here."
            />
          ) : (
            <ul aria-label="Invitations" className="flex list-none flex-col gap-2 p-0">
              {loaded.data.invitations.map((i) => (
                <li
                  key={i.inviteId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="break-words font-medium">{i.storeName}</span>
                    <span className="text-sm text-fg-muted">
                      Sent {formatWhen(i.invitedAt)}. Open until {formatWhen(i.expiresAt)}.
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    <Button
                      loading={busy === `${i.inviteId}true`}
                      aria-label={`Accept the invitation from ${i.storeName}`}
                      onClick={() => void respond(i.inviteId, true)}
                    >
                      Accept
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy !== null}
                      aria-label={`Decline the invitation from ${i.storeName}`}
                      onClick={() => void respond(i.inviteId, false)}
                    >
                      Decline
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={busy !== null}
                      aria-label={`Decline and block invitations from ${i.storeName}`}
                      onClick={() => void blockInviter(i.inviteId)}
                    >
                      Decline and block
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {loaded.data.blocked.length > 0 ? (
            <>
              <Heading level={2} size="sm" id="tp-blocked">
                Shops whose invitations you blocked
              </Heading>
              <ul aria-labelledby="tp-blocked" className="flex list-none flex-col gap-2 p-0">
                {loaded.data.blocked.map((b) => (
                  <li
                    key={b.companyId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3"
                  >
                    <span className="break-words">{b.storeName}</span>
                    <Button
                      variant="secondary"
                      loading={busy === `unblock${b.companyId}`}
                      aria-label={`Allow invitations from ${b.storeName} again`}
                      onClick={() => void unblock(b.companyId)}
                    >
                      Allow again
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

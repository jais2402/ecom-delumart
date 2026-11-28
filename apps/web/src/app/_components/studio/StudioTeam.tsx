"use client";

import { Alert, Badge, Button, DataTable, FormField, Heading, Input, Price, Select, Text } from "@delulu/ui";
import { type FormEvent, useState } from "react";
import { api } from "../../_lib/api";
import { parsePaise } from "../../_lib/money";
import { formatWhen } from "../../_lib/orders";
import { AUDIT_TEXT, type TeamResponse, teamErrorText } from "../../_lib/team";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { ConfirmDialog } from "./ConfirmDialog";
import { PortalTitle } from "./PortalTitle";

type Notice = { tone: "success" | "danger"; text: string } | null;
type Confirm = { kind: "remove" | "revoke"; memberId: string; handle: string } | null;

const money = (v: string) => <Price amountPaise={parsePaise(v)} display="exact" />;

/**
 * /studio/team (owner only): invite a worker by public handle, see who has joined and who is waiting,
 * remove a worker, assign drafts, decide the prices workers propose, and read the team's audit trail.
 * A worker never reaches this page: they have /workspace.
 */
export function StudioTeam() {
  const loaded = useApiGet<TeamResponse>("/api/v1/studio/team");
  const [notice, setNotice] = useState<Notice>(null);
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    setNotice(null);
    try {
      await action();
      setNotice({ tone: "success", text: done });
      loaded.reload();
    } catch (e) {
      setNotice({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(null);
    }
  }

  function invite(event: FormEvent) {
    event.preventDefault();
    const value = handle.trim().toLowerCase();
    if (value === "") return;
    void run(
      "invite",
      async () => {
        await api("/api/v1/studio/team/invitations", { method: "POST", body: { handle: value } });
        setHandle("");
      },
      `Invitation sent to ${value}. They can accept it in their own account.`,
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PortalTitle>Team</PortalTitle>
      <Text size="sm" muted>
        Invite people by their public handle. A worker sees only the drafts you assign to them, whether a
        draft's stock plan supports Zap, and can propose a price on it. They never see orders, earnings,
        coupons or shipping, and cannot change a live price. You and your team can never buy from this shop or
        use its coupons, and that stays true for anyone you remove.
      </Text>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {loaded.status === "loading" ? <LoadingBlock rows={4} label="Loading your team" /> : null}
      {loaded.status === "error" ? <ErrorBlock message={loaded.message} onRetry={loaded.reload} /> : null}
      {loaded.status === "ready" ? (
        <Body
          t={loaded.data}
          handle={handle}
          setHandle={setHandle}
          invite={invite}
          busy={busy}
          askConfirm={setConfirm}
          decide={(proposalId, approve) =>
            void run(
              `decide-${proposalId}`,
              () => api(`/api/v1/studio/team/proposals/${proposalId}`, { method: "POST", body: { approve } }),
              approve ? "The price is now on the draft." : "The proposal was rejected.",
            )
          }
          assign={(productId, memberId) =>
            void run(
              `assign-${productId}`,
              () =>
                api(`/api/v1/studio/products/${productId}/assignment`, { method: "PUT", body: { memberId } }),
              memberId === null ? "The draft was taken back." : "The draft was assigned.",
            )
          }
        />
      ) : null}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={
          confirm?.kind === "remove"
            ? `Remove ${confirm.handle}?`
            : `Withdraw the invitation to ${confirm?.handle ?? ""}?`
        }
        description={
          confirm?.kind === "remove"
            ? "They lose their view of your drafts and their pending proposals are withdrawn. They still cannot buy from your shop or use its coupons."
            : "They will no longer see the invitation."
        }
        confirmLabel={confirm?.kind === "remove" ? "Remove" : "Withdraw"}
        danger={confirm?.kind === "remove"}
        busy={busy !== null && busy.startsWith(confirm?.kind ?? "-")}
        onConfirm={() => {
          if (!confirm) return;
          const { kind, memberId, handle: who } = confirm;
          setConfirm(null);
          void run(
            `${kind}-${memberId}`,
            () =>
              api(`/api/v1/studio/team/${kind === "remove" ? "members" : "invitations"}/${memberId}`, {
                method: "DELETE",
              }),
            kind === "remove"
              ? `${who} was removed from your team.`
              : `The invitation to ${who} was withdrawn.`,
          );
        }}
      />
    </div>
  );
}

function Body({
  t,
  handle,
  setHandle,
  invite,
  busy,
  askConfirm,
  decide,
  assign,
}: {
  t: TeamResponse;
  handle: string;
  setHandle: (v: string) => void;
  invite: (e: FormEvent) => void;
  busy: string | null;
  askConfirm: (c: Confirm) => void;
  decide: (proposalId: string, approve: boolean) => void;
  assign: (productId: string, memberId: string | null) => void;
}) {
  const full = t.limits.seatsUsed >= t.limits.maxMembers;
  return (
    <>
      <section aria-labelledby="tm-invite" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-invite">
          Invite someone
        </Heading>
        <form onSubmit={invite} className="flex max-w-md flex-col gap-3">
          <FormField
            label="Public handle"
            hint={`${t.limits.seatsUsed} of ${t.limits.maxMembers} places used by people and waiting invitations. An invitation lasts ${t.limits.inviteTtlDays} days.`}
          >
            {(control) => (
              <Input
                {...control}
                value={handle}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={24}
                onChange={(e) => setHandle(e.target.value)}
              />
            )}
          </FormField>
          <div>
            <Button type="submit" loading={busy === "invite"} disabled={full || handle.trim() === ""}>
              Send invitation
            </Button>
          </div>
          {full ? (
            <Text size="sm" muted>
              The team is full. Remove someone or withdraw an invitation first.
            </Text>
          ) : null}
        </form>
      </section>

      <section aria-labelledby="tm-members" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-members">
          People on your team
        </Heading>
        <DataTable
          caption="People on your team"
          emptyTitle="No one has joined yet"
          emptyDescription="Invite someone by their public handle."
          rows={t.members}
          rowKey={(m) => m.memberId}
          columns={[
            {
              key: "handle",
              header: "Handle",
              cell: (m) => <span className="break-words">{m.handle ?? "No handle"}</span>,
            },
            { key: "since", header: "Joined", cell: (m) => formatWhen(m.since) },
            {
              key: "drafts",
              header: "Assigned drafts",
              cell: (m) => (m.drafts.length === 0 ? "None" : m.drafts.map((d) => d.name).join(", ")),
            },
            {
              key: "actions",
              header: "Actions",
              align: "right",
              cell: (m) => (
                <Button
                  variant="secondary"
                  loading={busy === `remove-${m.memberId}`}
                  aria-label={`Remove ${m.handle ?? "this person"} from the team`}
                  onClick={() =>
                    askConfirm({ kind: "remove", memberId: m.memberId, handle: m.handle ?? "this person" })
                  }
                >
                  Remove
                </Button>
              ),
            },
          ]}
        />
      </section>

      <section aria-labelledby="tm-pending" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-pending">
          Waiting invitations
        </Heading>
        <DataTable
          caption="Invitations waiting for an answer"
          emptyTitle="No invitations are waiting"
          rows={t.pending}
          rowKey={(p) => p.memberId}
          columns={[
            {
              key: "handle",
              header: "Handle",
              cell: (p) => <span className="break-words">{p.handle ?? "No handle"}</span>,
            },
            { key: "sent", header: "Sent", cell: (p) => formatWhen(p.invitedAt) },
            { key: "expires", header: "Expires", cell: (p) => formatWhen(p.expiresAt) },
            {
              key: "actions",
              header: "Actions",
              align: "right",
              cell: (p) => (
                <Button
                  variant="secondary"
                  loading={busy === `revoke-${p.memberId}`}
                  aria-label={`Withdraw the invitation to ${p.handle ?? "this person"}`}
                  onClick={() =>
                    askConfirm({ kind: "revoke", memberId: p.memberId, handle: p.handle ?? "this person" })
                  }
                >
                  Withdraw
                </Button>
              ),
            },
          ]}
        />
      </section>

      <section aria-labelledby="tm-proposals" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-proposals">
          Price proposals
        </Heading>
        <Text size="sm" muted>
          Approving puts the price on the draft. It never changes a live listing's price.
        </Text>
        <DataTable
          caption="Price proposals from workers"
          emptyTitle="No proposals are waiting"
          rows={t.proposals}
          rowKey={(p) => p.proposalId}
          columns={[
            { key: "draft", header: "Draft", cell: (p) => <span className="break-words">{p.name}</span> },
            { key: "worker", header: "From", cell: (p) => p.workerHandle ?? "A worker" },
            {
              key: "current",
              header: "Draft price",
              align: "right",
              cell: (p) => money(p.currentPricePaise),
            },
            { key: "proposed", header: "Proposed", align: "right", cell: (p) => money(p.proposedPricePaise) },
            {
              key: "actions",
              header: "Actions",
              align: "right",
              cell: (p) => (
                <span className="flex flex-wrap justify-end gap-2">
                  <Button
                    loading={busy === `decide-${p.proposalId}`}
                    aria-label={`Approve the proposed price for ${p.name}`}
                    onClick={() => decide(p.proposalId, true)}
                  >
                    Approve
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={busy === `decide-${p.proposalId}`}
                    aria-label={`Reject the proposed price for ${p.name}`}
                    onClick={() => decide(p.proposalId, false)}
                  >
                    Reject
                  </Button>
                </span>
              ),
            },
          ]}
        />
      </section>

      <section aria-labelledby="tm-drafts" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-drafts">
          Assign drafts
        </Heading>
        <Text size="sm" muted>
          Only unpublished drafts can be assigned. A worker sees the drafts assigned to them and nothing else.
        </Text>
        <DataTable
          caption="Unpublished drafts and who they are assigned to"
          emptyTitle="You have no unpublished drafts"
          rows={t.drafts}
          rowKey={(d) => d.productId}
          columns={[
            { key: "name", header: "Draft", cell: (d) => <span className="break-words">{d.name}</span> },
            { key: "price", header: "Price", align: "right", cell: (d) => money(d.pricePaise) },
            {
              key: "assigned",
              header: "Assigned to",
              cell: (d) => (
                <Select
                  aria-label={`Assign ${d.name} to`}
                  value={d.memberId ?? ""}
                  disabled={busy === `assign-${d.productId}` || t.members.length === 0}
                  onChange={(e) => assign(d.productId, e.target.value === "" ? null : e.target.value)}
                >
                  <option value="">No one</option>
                  {t.members.map((m) => (
                    <option key={m.memberId} value={m.memberId}>
                      {m.handle ?? "No handle"}
                    </option>
                  ))}
                </Select>
              ),
            },
          ]}
        />
      </section>

      <section aria-labelledby="tm-former" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-former">
          Former workers
        </Heading>
        <Text size="sm" muted>
          They no longer see your drafts. For buying and coupons they stay on the same footing as the team:
          they cannot buy from this shop or redeem its coupons.
        </Text>
        <DataTable
          caption="Former workers"
          emptyTitle="No former workers"
          rows={t.former}
          rowKey={(f) => f.memberId}
          columns={[
            {
              key: "handle",
              header: "Handle",
              cell: (f) => <span className="break-words">{f.handle ?? "No handle"}</span>,
            },
            {
              key: "state",
              header: "How they left",
              cell: (f) => <Badge tone="neutral">{f.state === "REMOVED" ? "Removed by you" : "Left"}</Badge>,
            },
            { key: "ended", header: "When", cell: (f) => formatWhen(f.endedAt) },
          ]}
        />
      </section>

      <section aria-labelledby="tm-audit" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="tm-audit">
          Recent team activity
        </Heading>
        <DataTable
          caption="Recent team activity"
          emptyTitle="Nothing has happened yet"
          rows={t.audit}
          rowKey={(a) => `${a.at}-${a.action}-${a.memberHandle ?? ""}-${a.productId ?? ""}`}
          columns={[
            { key: "at", header: "When", cell: (a) => formatWhen(a.at) },
            {
              key: "what",
              header: "What",
              cell: (a) => (
                <span className="break-words">
                  {a.byOwner ? "You" : (a.actorHandle ?? "A worker")} {AUDIT_TEXT[a.action] ?? a.action}
                  {a.memberHandle && a.memberHandle !== a.actorHandle ? ` ${a.memberHandle}` : ""}
                </span>
              ),
            },
            {
              key: "price",
              header: "Price",
              align: "right",
              cell: (a) => (a.pricePaise === null ? "" : money(a.pricePaise)),
            },
          ]}
        />
      </section>
    </>
  );
}

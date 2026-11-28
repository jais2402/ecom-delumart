"use client";

import {
  Alert,
  Badge,
  Button,
  EmptyState,
  FictionLabel,
  FormField,
  Heading,
  Input,
  Price,
  Text,
} from "@delulu/ui";
import { type FormEvent, useState } from "react";
import { ApiError, api } from "../../_lib/api";
import { parsePaise } from "../../_lib/money";
import { formatWhen } from "../../_lib/orders";
import { teamErrorText, type WorkspaceResponse, ZAP_TEXT } from "../../_lib/team";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { PageHeading } from "../PageHeading";

type Draft = WorkspaceResponse["drafts"][number];

/** /workspace: the worker's drafts (only the ones assigned to them), with a price proposal on each. */
export function WorkerDrafts() {
  const loaded = useApiGet<WorkspaceResponse>("/api/v1/workspace/drafts");
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <PageHeading>My drafts</PageHeading>
        <FictionLabel>All amounts are fictional</FictionLabel>
      </div>
      {loaded.status === "loading" ? <LoadingBlock rows={3} label="Loading your drafts" /> : null}
      {loaded.status === "error" ? (
        loaded.error instanceof ApiError && loaded.error.status === 404 ? (
          <EmptyState
            title="You are not on a shop team"
            description="When a shop owner invites you, you answer in your account under Shop team."
          />
        ) : (
          <ErrorBlock message={loaded.message} onRetry={loaded.reload} />
        )
      ) : null}
      {loaded.status === "ready" ? (
        <>
          <Text muted>
            You work with {loaded.data.store.name}. You see only the drafts the owner gave you. You can
            propose a price for each; the owner decides. You cannot change a live price, and you cannot see
            orders, earnings, coupons or shipping.
          </Text>
          {loaded.data.drafts.length === 0 ? (
            <EmptyState
              title="No drafts assigned to you"
              description="The owner assigns drafts to you. They will show here."
            />
          ) : (
            <ul aria-label="Assigned drafts" className="flex list-none flex-col gap-4 p-0">
              {loaded.data.drafts.map((d) => (
                <DraftCard key={d.productId} d={d} reload={loaded.reload} />
              ))}
            </ul>
          )}
        </>
      ) : null}
    </div>
  );
}

function DraftCard({ d, reload }: { d: Draft; reload: () => void }) {
  const [rupees, setRupees] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const titleId = `draft-${d.productId}`;

  async function propose(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{1,12}$/.test(rupees)) {
      setMessage({ tone: "danger", text: "Enter a whole number of rupees." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/v1/workspace/drafts/${d.productId}/proposal`, {
        method: "PUT",
        body: { priceRupees: Number(rupees) },
      });
      setRupees("");
      setMessage({ tone: "success", text: "Your proposal was sent to the owner." });
      reload();
    } catch (e) {
      setMessage({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(proposalId: string) {
    setBusy(true);
    setMessage(null);
    try {
      await api(`/api/v1/workspace/proposals/${proposalId}`, { method: "DELETE" });
      setMessage({ tone: "success", text: "Your proposal was withdrawn." });
      reload();
    } catch (e) {
      setMessage({ tone: "danger", text: teamErrorText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="sm" id={titleId}>
          <span className="break-words">{d.name}</span>
        </Heading>
        <Badge tone="neutral">Draft</Badge>
      </div>
      {d.hook ? <Text muted>{d.hook}</Text> : null}
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
        <dt className="text-fg-muted">Draft price</dt>
        <dd>
          <Price amountPaise={parsePaise(d.pricePaise)} display="exact" />
        </dd>
        <dt className="text-fg-muted">Stock plan</dt>
        <dd>
          {d.quantity === null ? "No quantity yet" : `${d.quantity} ${d.quantity === 1 ? "unit" : "units"}`}
        </dd>
        <dt className="text-fg-muted">Supports Zap delivery</dt>
        <dd>{ZAP_TEXT[d.zap.reason] ?? (d.zap.supported ? "Yes" : "No")}</dd>
        {d.lastDecision ? (
          <>
            <dt className="text-fg-muted">Last decision</dt>
            <dd>
              {d.lastDecision.state === "APPROVED" ? "Approved" : "Rejected"}:{" "}
              <Price amountPaise={parsePaise(d.lastDecision.pricePaise)} display="exact" />
              {d.lastDecision.decidedAt ? ` (${formatWhen(d.lastDecision.decidedAt)})` : ""}
            </dd>
          </>
        ) : null}
      </dl>
      {d.proposal ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-action-soft p-3">
          <Text size="sm">
            Waiting for the owner: <Price amountPaise={parsePaise(d.proposal.pricePaise)} display="exact" />,
            sent {formatWhen(d.proposal.proposedAt)}.
          </Text>
          <Button
            variant="secondary"
            loading={busy}
            aria-label={`Withdraw your proposal for ${d.name}`}
            onClick={() => void withdraw(d.proposal?.proposalId ?? "")}
          >
            Withdraw
          </Button>
        </div>
      ) : null}
      <form onSubmit={(e) => void propose(e)} className="flex max-w-sm flex-col gap-2">
        <FormField
          label={`Propose a price for ${d.name}, in rupees`}
          hint="Whole rupees. A new proposal replaces the old one."
        >
          {(control) => (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              value={rupees}
              onChange={(e) => setRupees(e.target.value)}
            />
          )}
        </FormField>
        <div>
          <Button type="submit" loading={busy} disabled={rupees === ""}>
            Send proposal
          </Button>
        </div>
      </form>
      {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
    </li>
  );
}

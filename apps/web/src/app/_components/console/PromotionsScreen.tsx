"use client";

import { formatCountdown, secondsUntil } from "@delulu/core";
import { Alert, Badge, DecisionForm, EmptyState, Heading, ProgressBar, Text } from "@delulu/ui";
import { useCallback, useEffect, useState } from "react";
import { actionSentence, formatWhen } from "../../_lib/admin-actions";
import { api } from "../../_lib/api";
import {
  budgetPercent,
  CAMPAIGN_STATUS,
  type CampaignItem,
  discountText,
  moneyText,
  type PromotionsResponse,
  promoErrorText,
} from "../../_lib/promotions";
import { studioErrorText } from "../../_lib/studio";
import { PageHeading } from "../PageHeading";
import { CampaignForm } from "./CampaignForm";
import { type ConsoleAccess, ConsoleFrame, ConsoleGate, isDenied } from "./ConsoleFrame";

/**
 * /console/promotions: the platform campaigns (PRD R7 Promotions, R6.4). Each shows its terms, the budget used and left,
 * its code (for the Super Admin to hand out) and any change waiting. Creating, pausing and ending a campaign are proposals:
 * they wait the delay (24 hours), can be cancelled from Pending actions, and nothing changes from this page. A campaign pays
 * its discount from the platform (new money, capped by the budget); the seller still receives the full price.
 */
export function PromotionsScreen() {
  const [access, setAccess] = useState<ConsoleAccess>("checking");
  const [data, setData] = useState<PromotionsResponse | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const d = await api<PromotionsResponse>("/api/v1/admin/promotions");
      setData(d);
      setOffsetMs(Date.parse(d.serverNow) - Date.now());
      setNow(Date.now());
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

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  if (access !== "allowed" || data === null)
    return (
      <ConsoleGate
        access={access === "allowed" ? "checking" : access}
        message={message}
        onRetry={() => void load()}
      />
    );

  const delayText = formatCountdown(data.delaySeconds);
  const serverNow = now + offsetMs;

  return (
    <ConsoleFrame current="/console/promotions">
      <div className="flex flex-col gap-6">
        <PageHeading>Promotions</PageHeading>
        <Text size="sm" muted>
          A platform coupon is paid by the platform: the buyer pays less, the seller still receives the full
          price, and the difference is new money, capped by the campaign's budget. Each player can redeem a
          campaign once, and a platform code is never combined with a shop's code. Creating, pausing or ending
          a campaign waits {delayText} and can be cancelled from{" "}
          <a className="inline-flex min-h-touch items-center text-action underline" href="/console/actions">
            Pending actions
          </a>{" "}
          until then.
        </Text>
        <span role="status" aria-live="polite" className="sr-only">
          {notice ?? ""}
        </span>
        {notice ? <Alert tone="success">{notice}</Alert> : null}

        <section aria-labelledby="campaigns-heading" className="flex flex-col gap-4">
          <Heading level={2} size="md" id="campaigns-heading">
            Campaigns
          </Heading>
          {data.campaigns.length === 0 ? (
            <EmptyState
              title="No campaigns yet"
              description="Propose one below. It exists only after the delay has passed."
              headingLevel={3}
            />
          ) : (
            <ul aria-label="Campaigns" className="flex flex-col gap-4">
              {data.campaigns.map((c) => (
                <li key={c.id}>
                  <CampaignCard
                    campaign={c}
                    delayText={delayText}
                    onDone={(text) => {
                      setNotice(text);
                      void load();
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="waiting-promos" className="flex flex-col gap-3">
          <Heading level={2} size="md" id="waiting-promos">
            Waiting
          </Heading>
          {data.pending.length === 0 ? (
            <Text muted>No campaign change is waiting.</Text>
          ) : (
            <ul aria-label="Waiting campaign changes" className="flex flex-col gap-2">
              {data.pending.map((a) => {
                const left = secondsUntil(a.notBefore, serverNow);
                return (
                  <li key={a.id} className="rounded-lg border border-border bg-surface p-3">
                    <p className="font-medium text-fg">{actionSentence(a)}</p>
                    <Text size="sm" muted>
                      {left > 0
                        ? `Applies in ${formatCountdown(left)}`
                        : "Due now: it runs with the next scheduled job"}{" "}
                      ({formatWhen(a.notBefore)}).
                    </Text>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          aria-labelledby="propose-heading"
          className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
        >
          <Heading level={2} size="md" id="propose-heading">
            Propose a campaign
          </Heading>
          <Text size="sm" muted>
            At most {data.activeMax} campaigns run or wait at once; a window is at most {data.windowMaxDays}{" "}
            days. Running and waiting budgets together are capped at {moneyText(data.openBudgetMaxPaise)};
            they add up to {moneyText(data.openBudgetPaise)} now.
          </Text>
          <CampaignForm
            limits={data}
            delayText={delayText}
            onProposed={(text) => {
              setNotice(text);
              void load();
            }}
          />
        </section>
      </div>
    </ConsoleFrame>
  );
}

function CampaignCard({
  campaign: c,
  delayText,
  onDone,
}: {
  campaign: CampaignItem;
  delayText: string;
  onDone: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = CAMPAIGN_STATUS[c.status];
  const canPause = c.status === "ACTIVE" && !c.pendingActionId;
  const canEnd =
    (c.status === "ACTIVE" || c.status === "PAUSED" || c.status === "EXPIRED") && !c.pendingActionId;
  const used = budgetPercent(c.spentPaise, c.budgetPaise);

  async function propose(kind: "pause" | "end", reason: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/v1/admin/promotions/${c.id}/change`, { method: "POST", body: { kind, reason } });
      onDone(`Proposed: ${kind} campaign ${c.name}. It applies after ${delayText}, unless you cancel it.`);
    } catch (e) {
      setError(promoErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      aria-label={c.name}
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Heading level={3} size="sm" className="break-words">
          {c.name}
        </Heading>
        <Badge tone={status.tone}>{status.label}</Badge>
        {c.pendingActionId ? <Badge tone="info">Change waiting</Badge> : null}
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-fg-muted">Discount</dt>
          <dd className="font-bold">{discountText(c)}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Code ({c.isPublic ? "public" : "private"})</dt>
          <dd className="break-all font-mono">{c.code}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Redeemed</dt>
          <dd>
            {c.redeemed}
            {c.maxRedemptions === null ? "" : ` of ${c.maxRedemptions}`}
          </dd>
        </div>
        <div>
          <dt className="text-fg-muted">Minimum spend</dt>
          <dd>{moneyText(c.minSpendPaise)}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-fg-muted">Window</dt>
          <dd>
            {c.startsAt ? formatWhen(c.startsAt) : "—"} to {c.endsAt ? formatWhen(c.endsAt) : "—"}
          </dd>
        </div>
      </dl>
      <div className="flex flex-col gap-1">
        <ProgressBar value={used} label={`Budget used: ${used}%`} />
        <Text size="sm">
          Used {moneyText(c.spentPaise)} of {moneyText(c.budgetPaise)}; {moneyText(c.remainingPaise)} left.
        </Text>
      </div>
      {canPause || canEnd ? (
        <DecisionForm
          label={`Change ${c.name}`}
          hint="Applied after the delay, unless cancelled. It is kept in the audit log."
          options={[
            ...(canPause
              ? [{ value: "pause" as const, label: "Propose pause", variant: "secondary" as const }]
              : []),
            ...(canEnd ? [{ value: "end" as const, label: "Propose end", variant: "danger" as const }] : []),
          ]}
          busy={busy}
          error={error}
          onDecide={(value, reason) => void propose(value, reason)}
        />
      ) : null}
    </article>
  );
}

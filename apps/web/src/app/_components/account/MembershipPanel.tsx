"use client";

import { Alert, Badge, Heading, Text } from "@delulu/ui";
import { useState } from "react";
import {
  type MembershipPlanResponse,
  type MembershipReceiptResponse,
  type MembershipStatusResponse,
  STATE_LABEL,
  STATE_TONE,
  statusSentence,
} from "../../_lib/membership";
import { formatWhen } from "../../_lib/orders";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { MembershipBenefits } from "../membership/MembershipBenefits";
import { MembershipPurchase } from "../membership/MembershipPurchase";
import { PageHeading } from "../PageHeading";

/**
 * Account -> Delulu Plus (PRD R5.5): your status, a renewal notice, the buy or renew flow and what the membership gives.
 * The status is the signed-in player's own and private; the plan (price, period, benefits, fees) is the same public
 * answer the storefront page shows.
 */
export function MembershipPanel() {
  const status = useApiGet<MembershipStatusResponse>("/api/v1/memberships");
  const plan = useApiGet<MembershipPlanResponse>("/api/v1/membership-plan");
  const [bought, setBought] = useState<MembershipReceiptResponse | null>(null);

  return (
    <div className="flex flex-col gap-6">
      <PageHeading>Delulu Plus</PageHeading>
      {status.status === "loading" ? <LoadingBlock rows={2} label="Loading your membership" /> : null}
      {status.status === "error" ? <ErrorBlock message={status.message} onRetry={status.reload} /> : null}
      {bought ? (
        <Alert tone="success" title={bought.renewal ? "Delulu Plus renewed" : "Welcome to Delulu Plus"}>
          Your membership runs until {formatWhen(bought.endsAt)}. Payment reference {bought.paymentReference}.
        </Alert>
      ) : null}
      {status.status === "ready" ? (
        <>
          <section
            aria-labelledby="plus-state"
            className="flex flex-col gap-3 rounded-lg bg-surface p-4 md:p-6"
          >
            <div className="flex flex-wrap items-center gap-3">
              <Heading level={2} size="md" id="plus-state">
                Your membership
              </Heading>
              <Badge tone={STATE_TONE[status.data.state]}>{STATE_LABEL[status.data.state]}</Badge>
            </div>
            <Text>{statusSentence(status.data, formatWhen)}</Text>
            {status.data.state === "EXPIRING_SOON" ||
            status.data.notices.some((n) => n.kind === "EXPIRING") ? (
              <Alert tone="warning" title="Your membership ends soon">
                It never renews by itself. Renew below to keep free delivery without a gap.
              </Alert>
            ) : null}
            {status.data.state === "EXPIRED" ? (
              <Alert tone="info" title="Your membership has ended">
                Free delivery and the badge stopped when it ended. You can get Delulu Plus again below.
              </Alert>
            ) : null}
            {!status.data.canBuy && status.data.opensAt ? (
              <Text size="sm" muted>
                Renewal opens on {formatWhen(status.data.opensAt)}.
              </Text>
            ) : null}
          </section>
          {status.data.canBuy ? (
            <MembershipPurchase
              status={status.data}
              onBought={(receipt) => {
                setBought(receipt);
                status.reload();
              }}
            />
          ) : null}
        </>
      ) : null}
      {plan.status === "ready" ? <MembershipBenefits plan={plan.data} /> : null}
    </div>
  );
}

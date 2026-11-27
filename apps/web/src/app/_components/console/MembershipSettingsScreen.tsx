"use client";

import { configKeySpec, formatCountdown } from "@delulu/core";
import { Alert, Badge, Heading, Text } from "@delulu/ui";
import { useCallback, useEffect, useState } from "react";
import { type ConfigOverviewResponse, valueText } from "../../_lib/admin-actions";
import { api } from "../../_lib/api";
import { studioErrorText } from "../../_lib/studio";
import { PageHeading } from "../PageHeading";
import { ConfigChangeForm } from "./ConfigChangeForm";
import { type ConsoleAccess, ConsoleFrame, ConsoleGate, isDenied } from "./ConsoleFrame";

/** The two settings that make up a membership offer (PRD R5.5, R13). */
const KEYS = ["membership_price_paise", "membership_period_days"] as const;

/**
 * /console/membership: the Delulu Plus price and period (PRD R7 Shipping: membership price and benefits). Each change is a
 * proposal: it waits the delay (24 hours), can be cancelled from Pending actions, and applies only to memberships bought
 * after it takes effect; a quote already open keeps the terms it was made under. The benefits themselves are fixed by the
 * pricing rules: free Standard and Express delivery, half-price Zap and a profile badge.
 */
export function MembershipSettingsScreen() {
  const [access, setAccess] = useState<ConsoleAccess>("checking");
  const [data, setData] = useState<ConfigOverviewResponse | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<ConfigOverviewResponse>("/api/v1/admin/config"));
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
  const keys = KEYS.map((k) => data.keys.find((x) => x.key === k)).filter((k) => k !== undefined);

  return (
    <ConsoleFrame current="/console/membership">
      <div className="flex flex-col gap-6">
        <PageHeading>Delulu Plus</PageHeading>
        <Text size="sm" muted>
          What a membership costs and how long it lasts. A change waits {delayText} and can be cancelled from{" "}
          <a className="inline-flex min-h-touch items-center text-action underline" href="/console/actions">
            Pending actions
          </a>{" "}
          until then. The price goes out of the game's money supply: it is not a sale and never counts toward
          creator access.
        </Text>
        <span role="status" aria-live="polite" className="sr-only">
          {notice ?? ""}
        </span>
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        <ul aria-label="Membership settings" className="flex flex-col gap-4">
          {keys.map((k) => {
            const spec = configKeySpec(k.key);
            if (spec === undefined) return null;
            return (
              <li key={k.key}>
                <article
                  aria-label={spec.label}
                  className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Heading level={2} size="sm">
                      {spec.label}
                    </Heading>
                    {k.pendingActionId ? <Badge tone="info">Change waiting</Badge> : null}
                  </div>
                  <Text size="sm" muted>
                    {spec.help}
                  </Text>
                  <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-fg-muted">Current</dt>
                      <dd className="font-bold">{valueText(spec, k.current)}</dd>
                    </div>
                    <div>
                      <dt className="text-fg-muted">Default</dt>
                      <dd>{valueText(spec, k.default)}</dd>
                    </div>
                    <div>
                      <dt className="text-fg-muted">Allowed</dt>
                      <dd>
                        {valueText(spec, k.min)} to {valueText(spec, k.max)}
                      </dd>
                    </div>
                  </dl>
                  {k.pendingActionId ? (
                    <Alert tone="info">
                      A change to this setting is already waiting. Cancel it in{" "}
                      <a className="inline-flex min-h-touch items-center underline" href="/console/actions">
                        Pending actions
                      </a>{" "}
                      to propose another.
                    </Alert>
                  ) : (
                    <ConfigChangeForm
                      spec={spec}
                      delayText={delayText}
                      onProposed={(text) => {
                        setNotice(text);
                        void load();
                      }}
                    />
                  )}
                </article>
              </li>
            );
          })}
        </ul>
      </div>
    </ConsoleFrame>
  );
}

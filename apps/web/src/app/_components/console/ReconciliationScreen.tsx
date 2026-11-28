"use client";

import { Alert, Badge, DataTable, DecisionForm, Heading, Text } from "@delulu/ui";
import { useCallback, useEffect, useState } from "react";
import { formatWhen } from "../../_lib/admin-actions";
import { api } from "../../_lib/api";
import {
  durationText,
  frequencyText,
  isStale,
  type ReconciliationResponse,
  type ReconciliationRunItem,
  runSummary,
  totalRows,
} from "../../_lib/reconciliation";
import { studioErrorText } from "../../_lib/studio";
import { PageHeading } from "../PageHeading";
import { type ConsoleAccess, ConsoleFrame, ConsoleGate, isDenied } from "./ConsoleFrame";

/**
 * /console/reconciliation: the daily reconciliation's history (PRD R16 data operations). Each run says whether the books
 * balanced, which identities broke (by name, in plain words), what it saw and whether it switched purchases off. While
 * purchases are off it offers the one way back: the Super Admin turns them on again with a reason, through the same
 * audited switch command as any switch. The reconciliation itself never turns anything on.
 */
export function ReconciliationScreen() {
  const [access, setAccess] = useState<ConsoleAccess>("checking");
  const [data, setData] = useState<ReconciliationResponse | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<ReconciliationResponse>("/api/v1/admin/reconciliation?limit=30"));
      setAccess("allowed");
    } catch (e) {
      if (isDenied(e)) setAccess("denied");
      else {
        setMessage(studioErrorText(e));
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

  async function turnOn(reason: string) {
    setBusy(true);
    setError(null);
    try {
      await api("/api/v1/admin/switches/purchases", { method: "POST", body: { enabled: true, reason } });
      setNotice("Purchases are back on. The next jobs run checks the books again.");
      await load();
    } catch (e) {
      setError(studioErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  const latest = data.runs[0];
  const off = !data.purchases.enabled;

  return (
    <ConsoleFrame current="/console/reconciliation">
      <div className="flex flex-col gap-6">
        <PageHeading>Reconciliation</PageHeading>
        <Text size="sm" muted>
          The books are checked against the ledger: every journal adds up, every wallet equals its postings,
          everything minted equals what sits in wallets plus what went to the sink, and the fees, platform
          coupons, memberships, company registrations, grants, orders, stock and payments each agree with
          their records. If anything differs, purchases are switched off until you turn them on.{" "}
          {frequencyText(data.intervalSeconds)}
        </Text>
        <span role="status" aria-live="polite" className="sr-only">
          {notice ?? ""}
        </span>
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        {isStale(latest, data.staleSeconds, Date.now()) ? (
          <Alert tone="warning" title="The reconciliation has not run lately">
            The last check was more than {durationText(data.staleSeconds)} ago. Check that the daily jobs are
            running.
          </Alert>
        ) : null}
        {data.unreadable > 0 ? (
          <Alert tone="warning">
            {data.unreadable === 1
              ? "One earlier run could not be read and is left out of the list."
              : `${data.unreadable} earlier runs could not be read and are left out of the list.`}
          </Alert>
        ) : null}

        <section aria-labelledby="status-heading" className="flex flex-col gap-3">
          <Heading level={2} size="md" id="status-heading">
            Now
          </Heading>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-fg-muted">Last check</dt>
              <dd className="font-bold">{latest ? formatWhen(latest.ranAt) : "Not run yet"}</dd>
            </div>
            <div>
              <dt className="text-fg-muted">Result</dt>
              <dd>
                {latest ? (
                  <Badge tone={latest.ok ? "success" : "danger"}>{latest.ok ? "Balanced" : "Mismatch"}</Badge>
                ) : (
                  <Badge tone="neutral">No runs</Badge>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-fg-muted">Purchases</dt>
              <dd>
                <Badge tone={off ? "danger" : "success"}>{off ? "Off" : "On"}</Badge>
              </dd>
            </div>
          </dl>
          {off ? (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-4">
              <Heading level={3} size="sm">
                Turn purchases back on
              </Heading>
              <Text size="sm" muted>
                Do this only after the books are repaired. If they still differ, the next jobs run switches
                purchases off again.
              </Text>
              <DecisionForm
                label="Turn purchases back on"
                options={[{ value: "on", label: "Turn purchases on" }]}
                onDecide={(_, reason) => void turnOn(reason)}
                busy={busy}
                error={error}
              />
            </div>
          ) : null}
        </section>

        <section aria-labelledby="history-heading" className="flex flex-col gap-4">
          <Heading level={2} size="md" id="history-heading">
            Recent runs
          </Heading>
          <DataTable
            caption="Daily reconciliation runs, newest first"
            rows={data.runs}
            rowKey={(r) => r.id}
            emptyTitle="No runs yet"
            emptyDescription="The first run happens the next time the jobs run."
            columns={[
              { key: "when", header: "When", cell: (r) => formatWhen(r.ranAt) },
              {
                key: "status",
                header: "Result",
                cell: (r) => (
                  <Badge tone={r.ok ? "success" : "danger"}>{r.ok ? "Balanced" : "Mismatch"}</Badge>
                ),
              },
              { key: "what", header: "What broke", cell: (r) => runSummary(r) },
              {
                key: "off",
                header: "Purchases switched off",
                cell: (r) => (r.switchedOff ? "Yes, by this run" : "No"),
              },
              { key: "totals", header: "Totals", cell: (r) => <Totals run={r} /> },
            ]}
          />
        </section>
      </div>
    </ConsoleFrame>
  );
}

function Totals({ run }: { run: ReconciliationRunItem }) {
  const rows = totalRows(run);
  if (rows.length === 0) return <>None recorded</>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map((r) => (
        <div key={r.key} className="contents">
          <dt className="text-fg-muted">{r.label}</dt>
          <dd>{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}

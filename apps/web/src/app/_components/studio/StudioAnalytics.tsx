"use client";

import { Alert, DataTable, Heading, Price, Select, Text } from "@delulu/ui";
import { useState } from "react";
import type { SellerAnalytics } from "../../_lib/merchant";
import { parsePaise } from "../../_lib/money";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { PortalTitle } from "./PortalTitle";

const PERIODS = [7, 30, 90] as const;

const SPEED_TEXT = { STANDARD: "Standard", EXPRESS: "Express", ZAP: "Zap" } as const;

const money = (v: string | null) =>
  v === null ? null : <Price amountPaise={parsePaise(v)} display="exact" />;

/**
 * /studio/analytics (owner only): coupon performance and the delivery-speed mix of the last
 * complete days, with the CSV exports of the earnings and orders views. Small cells are hidden by
 * the database; the page says so instead of showing a zero.
 */
export function StudioAnalytics() {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const loaded = useApiGet<SellerAnalytics>(`/api/v1/studio/analytics?days=${days}`);
  return (
    <div className="flex flex-col gap-6">
      <PortalTitle>Analytics</PortalTitle>
      <div className="max-w-xs">
        <label htmlFor="period" className="mb-1 block text-sm font-medium text-fg">
          Period
        </label>
        <Select
          id="period"
          value={days}
          onChange={(e) => setDays(Number(e.target.value) as (typeof PERIODS)[number])}
        >
          {PERIODS.map((d) => (
            <option key={d} value={d}>
              Last {d} days
            </option>
          ))}
        </Select>
      </div>
      {loaded.status === "loading" ? <LoadingBlock rows={4} label="Loading your analytics" /> : null}
      {loaded.status === "error" ? <ErrorBlock message={loaded.message} onRetry={loaded.reload} /> : null}
      {loaded.status === "ready" ? <Body a={loaded.data} days={days} /> : null}
    </div>
  );
}

function Body({ a, days }: { a: SellerAnalytics; days: number }) {
  const hidden = `Fewer than ${a.minCell} orders`;
  return (
    <>
      <Text size="sm" muted data-testid="analytics-period">
        {a.from} to {a.to}, in the {a.timeZone} time zone. Only complete days are counted, so today is not
        included. Player orders only.
      </Text>
      <Alert tone="info" title="Small numbers are hidden">
        A coupon or delivery speed with fewer than {a.minCell} orders in the period shows no figures, and so
        does the next smallest one beside it. That keeps one shopper's order from being picked out. Nothing
        here names a buyer.
      </Alert>

      <section aria-labelledby="an-coupons" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="an-coupons">
          Coupon performance
        </Heading>
        <DataTable
          caption={`Coupon performance, last ${a.periodDays} days`}
          emptyTitle="No coupons yet"
          rows={a.coupons}
          rowKey={(c) => c.couponId}
          columns={[
            {
              key: "code",
              header: "Coupon",
              cell: (c) => (
                <span className="break-words">
                  {c.isPublic ? c.code : "Private code"} ({c.kind === "PERCENT" ? "percent" : "flat"})
                </span>
              ),
            },
            {
              key: "redemptions",
              header: "Redemptions",
              align: "right",
              cell: (c) => (c.suppressed ? hidden : c.redemptions),
            },
            {
              key: "orders",
              header: "Orders",
              align: "right",
              cell: (c) => (c.suppressed ? hidden : c.orders),
            },
            {
              key: "discount",
              header: "Discount given",
              align: "right",
              cell: (c) => (c.suppressed ? hidden : money(c.discountGivenPaise)),
            },
            {
              key: "revenue",
              header: "Revenue after discount",
              align: "right",
              cell: (c) => (c.suppressed ? hidden : money(c.revenuePaise)),
            },
          ]}
        />
      </section>

      <section aria-labelledby="an-speed" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="an-speed">
          Delivery speed mix
        </Heading>
        <DataTable
          caption={`Orders and revenue by delivery speed, last ${a.periodDays} days`}
          emptyTitle="No orders in this period"
          rows={a.speedMix}
          rowKey={(x) => x.speed}
          columns={[
            { key: "speed", header: "Speed", cell: (x) => SPEED_TEXT[x.speed] },
            {
              key: "orders",
              header: "Orders",
              align: "right",
              cell: (x) => (x.suppressed ? hidden : x.orders),
            },
            {
              key: "revenue",
              header: "Revenue after discount",
              align: "right",
              cell: (x) => (x.suppressed ? hidden : money(x.revenuePaise)),
            },
          ]}
        />
      </section>

      <section aria-labelledby="an-export" className="flex flex-col gap-3">
        <Heading level={2} size="sm" id="an-export">
          Download as CSV
        </Heading>
        <Text size="sm" muted>
          The same last {days} complete days. Amounts are in rupees. Orders are listed by reference and day,
          with no time and no buyer.
        </Text>
        <ul className="flex flex-wrap gap-4">
          <li>
            <a
              href={`/api/v1/studio/exports/earnings?days=${days}`}
              download
              className="inline-flex min-h-touch items-center text-action underline"
            >
              Download earnings (CSV)
            </a>
          </li>
          <li>
            <a
              href={`/api/v1/studio/exports/orders?days=${days}`}
              download
              className="inline-flex min-h-touch items-center text-action underline"
            >
              Download orders (CSV)
            </a>
          </li>
        </ul>
      </section>
    </>
  );
}

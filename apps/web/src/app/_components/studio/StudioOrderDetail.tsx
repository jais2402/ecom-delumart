"use client";

import {
  Alert,
  Badge,
  DataTable,
  OrderEquation,
  Panel,
  Price,
  SourceBadge,
  TableSkeleton,
  Text,
  TrackingTimeline,
} from "@delulu/ui";
import { ANONYMOUS_BUYER, type MerchantOrder } from "../../_lib/merchant";
import { parsePaise } from "../../_lib/money";
import { formatWhen, trackingStages } from "../../_lib/orders";
import { SPEED_COPY } from "../../_lib/speeds";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock } from "../LoadState";
import { PortalTitle } from "./PortalTitle";

/** /studio/orders/[id]: one order of the shop, as the seller's money and the delivery. */
export function StudioOrderDetail({ orderId }: { orderId: string }) {
  const loaded = useApiGet<{ order: MerchantOrder }>(`/api/v1/studio/orders/${encodeURIComponent(orderId)}`);
  return (
    <div className="flex flex-col gap-4">
      <a
        href="/studio/orders"
        className="inline-flex min-h-touch items-center self-start text-action underline"
      >
        All orders
      </a>
      {loaded.status === "loading" ? <TableSkeleton label="Loading the order" rows={3} columns={3} /> : null}
      {loaded.status === "error" ? (
        <Panel>
          <ErrorBlock message={loaded.message} onRetry={loaded.reload} />
        </Panel>
      ) : null}
      {loaded.status === "ready" ? <Detail order={loaded.data.order} /> : null}
    </div>
  );
}

function Detail({ order }: { order: MerchantOrder }) {
  const buyerFee = parsePaise(order.deliveryFeeBuyerPaise);
  return (
    <>
      <PortalTitle>Order of {formatWhen(order.orderedAt)}</PortalTitle>
      <Panel aria-label="Order details">
        <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-fg-muted">Buyer</dt>
          <dd>{ANONYMOUS_BUYER}</dd>
          <dt className="text-fg-muted">Source</dt>
          <dd className="flex items-center gap-2">
            <SourceBadge source={order.source === "STAFF" ? "staff" : "player"} />
          </dd>
          <dt className="text-fg-muted">Status</dt>
          <dd>
            {order.status === "REVERSED" ? (
              <Badge tone="danger">Reversed</Badge>
            ) : (
              <Badge tone="success">Completed</Badge>
            )}
          </dd>
          {order.couponCode ? (
            <>
              <dt className="text-fg-muted">Coupon used</dt>
              <dd>
                <code className="font-mono">{order.couponCode}</code>
              </dd>
            </>
          ) : order.couponKind === "PRIVATE" ? (
            <>
              <dt className="text-fg-muted">Coupon used</dt>
              <dd>Private coupon</dd>
            </>
          ) : null}
        </dl>
      </Panel>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Panel id="od-money" title="What you earned">
          <OrderEquation
            listPaise={parsePaise(order.listPaise)}
            discountPaise={parsePaise(order.discountPaise)}
            feePaise={parsePaise(order.feePaise)}
            deliverySellerPaise={parsePaise(order.deliveryFeeSellerPaise)}
          />
          <p className="text-lg">
            Net earnings:{" "}
            <Price amountPaise={parsePaise(order.netPaise)} display="exact" className="text-lg" />
          </p>
          {buyerFee > 0n ? (
            <Text size="sm" muted>
              Delivery fee paid by the buyer:{" "}
              <Price amountPaise={buyerFee} display="exact" className="text-sm" /> (not your revenue).
            </Text>
          ) : null}
        </Panel>

        <Panel id="od-delivery" title="Delivery">
          {order.delivery ? (
            <>
              <Text size="sm" muted>
                {SPEED_COPY[order.delivery.speed].name} delivery. The courier is simulated.
              </Text>
              <TrackingTimeline stages={trackingStages(order.delivery, Date.now())} />
            </>
          ) : (
            <Alert tone="info">No delivery for this order.</Alert>
          )}
        </Panel>
      </div>

      <Panel id="od-lines" title="Items">
        <DataTable
          caption="Items in this order"
          rows={order.lines}
          rowKey={(l) => `${l.productId}-${l.editionSerial ?? 0}`}
          columns={[
            {
              key: "name",
              header: "Product",
              cell: (l) => (
                <span className="break-words">
                  {l.name}
                  {l.editionSerial ? ` (edition #${l.editionSerial})` : ""}
                </span>
              ),
            },
            {
              key: "list",
              header: "List price",
              align: "right",
              cell: (l) => <Price amountPaise={parsePaise(l.listPaise)} display="exact" />,
            },
            {
              key: "discount",
              header: "Discount",
              align: "right",
              cell: (l) => <Price amountPaise={parsePaise(l.discountPaise)} display="exact" />,
            },
            {
              key: "fee",
              header: "Fee",
              align: "right",
              cell: (l) => <Price amountPaise={parsePaise(l.feePaise)} display="exact" />,
            },
          ]}
        />
      </Panel>
    </>
  );
}

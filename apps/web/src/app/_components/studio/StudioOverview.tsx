"use client";

import { formatInrCompact } from "@delulu/core";
import {
  Alert,
  Badge,
  Button,
  DataTable,
  EmptyState,
  ListingStatus,
  MediaRow,
  Panel,
  PlusIcon,
  Price,
  ProductPicture,
  ProgressBar,
  ReceiptIcon,
  RupeeIcon,
  StatGrid,
  StoreIcon,
  TableSkeleton,
  TagIcon,
  Text,
  TicketIcon,
  TrendingUpIcon,
} from "@delulu/ui";
import {
  type AppealRow,
  type BrandProgress,
  changeText,
  countChangeText,
  type Earnings,
  type InventoryResponse,
  type MerchantOrdersPage,
} from "../../_lib/merchant";
import { parsePaise } from "../../_lib/money";
import { formatWhen } from "../../_lib/orders";
import type { Listing, ListingPage } from "../../_lib/studio";
import { useApiGet } from "../../_lib/use-api";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { PortalTitle } from "./PortalTitle";
import { OrderDelivery } from "./StudioOrders";
import { ACTION_LABEL } from "./StudioProducts";
import { useStudioCompany } from "./StudioShell";

const DAYS = 7;

/** /studio/overview: seven days against the seven before, recent orders, what needs doing, brand progress. */
export function StudioOverview() {
  const earnings = useApiGet<Earnings>(`/api/v1/studio/earnings?days=${DAYS}`);
  return (
    <div className="flex flex-col gap-4">
      <PortalTitle>Overview</PortalTitle>
      <QuickActions />
      {earnings.status === "loading" ? (
        <Panel>
          <LoadingBlock rows={2} label="Loading your numbers" />
        </Panel>
      ) : null}
      {earnings.status === "error" ? (
        <Panel>
          <ErrorBlock message={earnings.message} onRetry={earnings.reload} />
        </Panel>
      ) : null}
      {earnings.status === "ready" ? <Numbers e={earnings.data} /> : null}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <RecentOrders />
          <Attention />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <ActionList />
          <BrandPanel />
        </div>
      </div>
    </div>
  );
}

/** The things a seller does most, one tap from the overview. */
function QuickActions() {
  const company = useStudioCompany();
  return (
    <Panel aria-label="Quick actions">
      <ul className="flex flex-wrap gap-2">
        <li>
          <Button asChild>
            <a href="/studio/new">
              <PlusIcon aria-hidden="true" size={18} />
              New listing
            </a>
          </Button>
        </li>
        <li>
          <Button asChild variant="secondary">
            <a href="/studio/pricing">
              <TagIcon aria-hidden="true" size={18} />
              Set a sale price
            </a>
          </Button>
        </li>
        <li>
          <Button asChild variant="secondary">
            <a href="/studio/coupons">
              <TicketIcon aria-hidden="true" size={18} />
              Make a coupon
            </a>
          </Button>
        </li>
        <li>
          <Button asChild variant="secondary">
            <a href={`/store/${company.handle}`}>
              <StoreIcon aria-hidden="true" size={18} />
              View your shop
            </a>
          </Button>
        </li>
      </ul>
    </Panel>
  );
}

function Numbers({ e }: { e: Earnings }) {
  const c = e.current;
  const p = e.previous;
  const money = (v: string) => <Price amountPaise={parsePaise(v)} display="exact" />;
  const stats = [
    {
      label: "Completed player orders",
      icon: ReceiptIcon,
      value: String(c.orders),
      change: countChangeText(c.orders, p.orders, DAYS),
    },
    {
      label: "Gross sales",
      icon: RupeeIcon,
      value: money(c.grossPaise),
      change: changeText(parsePaise(c.grossPaise), parsePaise(p.grossPaise), DAYS),
    },
    {
      label: "Marketplace fees",
      icon: TagIcon,
      value: money(c.feesPaise),
      change: changeText(parsePaise(c.feesPaise), parsePaise(p.feesPaise), DAYS),
    },
    {
      label: "Net earnings",
      icon: TrendingUpIcon,
      value: money(c.netPaise),
      change: changeText(parsePaise(c.netPaise), parsePaise(p.netPaise), DAYS),
    },
  ];
  const quiet = c.orders === 0 && p.orders === 0;
  return (
    <Panel id="ov-week" title={`Last ${DAYS} days`}>
      <StatGrid stats={stats} aria-label="Last 7 days" data-testid="overview-stats" />
      <Text size="sm" muted>
        Player orders only. Staff orders are on the Earnings page. As of{" "}
        {new Date(e.asOf).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} ({e.timeZone}
        ).
      </Text>
      {quiet ? (
        <EmptyState title="No player purchases yet. Share your shop or keep building." headingLevel={3} />
      ) : null}
    </Panel>
  );
}

/** The five newest orders. Buyers are never named; the full list is on the Orders page. */
function RecentOrders() {
  const loaded = useApiGet<MerchantOrdersPage>("/api/v1/studio/orders?limit=5");
  return (
    <Panel
      id="ov-orders"
      title="Recent orders"
      flush
      actions={
        <a href="/studio/orders" className="inline-flex min-h-touch items-center text-action underline">
          View all orders
        </a>
      }
    >
      <div className="px-4 pb-4 md:px-5 md:pb-5">
        {loaded.status === "loading" ? (
          <TableSkeleton label="Loading recent orders" rows={3} columns={4} />
        ) : null}
        {loaded.status === "error" ? <ErrorBlock message={loaded.message} onRetry={loaded.reload} /> : null}
        {loaded.status === "ready" ? (
          <DataTable
            caption="Recent orders"
            emptyTitle="No orders yet"
            emptyDescription="When a player buys from your shop, the order appears here."
            rows={loaded.data.items}
            rowKey={(o) => o.id}
            columns={[
              {
                key: "time",
                header: "Time",
                cell: (o) => (
                  <a
                    href={`/studio/orders/${o.id}`}
                    className="inline-flex min-h-touch items-center text-action underline"
                  >
                    {formatWhen(o.orderedAt)}
                  </a>
                ),
              },
              { key: "items", header: "Items", cell: (o) => o.lines.map((l) => l.name).join(", ") },
              {
                key: "net",
                header: "Net",
                align: "right",
                cell: (o) => <Price amountPaise={parsePaise(o.netPaise)} display="exact" />,
              },
              { key: "delivery", header: "Delivery", cell: (o) => <OrderDelivery order={o} /> },
            ]}
          />
        ) : null}
      </div>
    </Panel>
  );
}

/** Listings that are waiting on the seller: drafts, rejections, approved-but-unstocked and hidden ones. */
function Attention() {
  const loaded = useApiGet<ListingPage>("/api/v1/studio/products?limit=50");
  const needing: Listing[] =
    loaded.status === "ready"
      ? loaded.data.items.filter(
          (l) => l.status === "DRAFT" || l.status === "REJECTED" || l.status === "HIDDEN",
        )
      : [];
  return (
    <Panel
      id="ov-listings"
      title="Listings needing attention"
      actions={
        <a href="/studio/products" className="inline-flex min-h-touch items-center text-action underline">
          All products
        </a>
      }
    >
      {loaded.status === "loading" ? <LoadingBlock rows={2} label="Loading your listings" /> : null}
      {loaded.status === "error" ? <ErrorBlock message={loaded.message} onRetry={loaded.reload} /> : null}
      {loaded.status === "ready" && needing.length === 0 ? (
        <Text muted>Every listing is moving. Nothing is stuck in draft or turned down.</Text>
      ) : null}
      {needing.length > 0 ? (
        <ul aria-label="Listings needing attention" className="flex flex-col">
          {needing.slice(0, 5).map((l) => {
            const v = l.live ?? l.pending?.version ?? l.current;
            const name = v?.name ?? "Untitled draft";
            return (
              <MediaRow
                key={l.id}
                media={
                  <ProductPicture
                    alt=""
                    hue={v?.templateId ?? 0}
                    seed={l.id}
                    className="size-12 rounded-md"
                  />
                }
                title={
                  <a
                    href={`/studio/${l.id}`}
                    className="inline-flex min-h-touch items-center text-action underline"
                  >
                    {name}
                  </a>
                }
                meta={<ListingStatus status={l.status} approvedNeedsStock={l.approvedNeedsStock} compact />}
                trailing={
                  <Button asChild variant="secondary" size="sm">
                    <a href={`/studio/${l.id}`} aria-label={`${ACTION_LABEL[l.nextAction]}: ${name}`}>
                      {ACTION_LABEL[l.nextAction]}
                    </a>
                  </Button>
                }
              />
            );
          })}
        </ul>
      ) : null}
    </Panel>
  );
}

function BrandPanel() {
  const loaded = useApiGet<BrandProgress>("/api/v1/studio/brand-progress");
  if (loaded.status === "loading")
    return (
      <Panel>
        <LoadingBlock rows={1} label="Loading brand progress" />
      </Panel>
    );
  if (loaded.status === "error")
    return (
      <Panel>
        <ErrorBlock message={loaded.message} onRetry={loaded.reload} />
      </Panel>
    );
  const b = loaded.data;
  const gross = parsePaise(b.qualifyingGrossPaise);
  const threshold = parsePaise(b.thresholdPaise);
  const grossPercent = threshold > 0n ? Number((gross * 100n) / threshold) : 0;
  return (
    <Panel
      id="ov-brand"
      title="Brand progress"
      actions={
        b.brandUnlocked ? <Badge tone="success">Unlocked</Badge> : <Badge tone="neutral">Locked</Badge>
      }
    >
      <p>
        {formatInrCompact(gross)} of {formatInrCompact(threshold)} eligible player revenue
      </p>
      <ProgressBar
        label="Eligible player revenue towards the brand tier"
        value={Math.min(grossPercent, 100)}
        max={100}
      />
      <p>
        {b.eligibleBuyers} of {b.minBuyers} eligible buyers
      </p>
      <ProgressBar
        label="Eligible buyers towards the brand tier"
        value={Math.min(b.eligibleBuyers, b.minBuyers)}
        max={b.minBuyers}
      />
      <Text size="sm" muted>
        {b.brandUnlocked
          ? "Your shop has the brand tier."
          : "The brand tier is locked until both targets are met."}{" "}
        Buyers count after their account is {b.buyerMinAgeHours} hours old. Team features come later.
      </Text>
    </Panel>
  );
}

function ActionList() {
  const listings = useApiGet<ListingPage>("/api/v1/studio/products?limit=50");
  const inventory = useApiGet<InventoryResponse>("/api/v1/studio/inventory");
  const appeals = useApiGet<{ items: AppealRow[] }>("/api/v1/studio/appeals");
  const items: { key: string; text: string; href: string; cta: string }[] = [];
  if (listings.status === "ready") {
    const drafts = listings.data.items.filter((l) => l.status === "DRAFT").length;
    const rejected = listings.data.items.filter((l) => l.status === "REJECTED").length;
    if (drafts > 0)
      items.push({
        key: "drafts",
        text: `${drafts} ${drafts === 1 ? "draft" : "drafts"} not submitted`,
        href: "/studio/products",
        cta: "Open products",
      });
    if (rejected > 0)
      items.push({
        key: "rejected",
        text: `${rejected} rejected ${rejected === 1 ? "listing" : "listings"}`,
        href: "/studio/products",
        cta: "Open products",
      });
  }
  if (inventory.status === "ready") {
    const low = inventory.data.products.filter((p) => p.lowStock).length;
    if (low > 0)
      items.push({
        key: "low",
        text: `${low} ${low === 1 ? "product" : "products"} low on stock`,
        href: "/studio/inventory",
        cta: "Open inventory",
      });
  }
  if (appeals.status === "ready") {
    const open = appeals.data.items.filter((a) => a.status === "OPEN").length;
    if (open > 0)
      items.push({
        key: "appeals",
        text: `${open} open ${open === 1 ? "appeal" : "appeals"}`,
        href: "/studio/appeals",
        cta: "Open appeals",
      });
  }
  const loading = [listings, inventory, appeals].some((l) => l.status === "loading");
  const failed = [listings, inventory, appeals].some((l) => l.status === "error");
  return (
    <Panel id="ov-actions" title="Needs your attention">
      {loading ? <LoadingBlock rows={1} label="Loading your to-do list" /> : null}
      {!loading && items.length === 0 && !failed ? (
        <Text muted>Nothing needs your attention right now.</Text>
      ) : null}
      {failed ? (
        <Alert tone="warning">Some of this list could not load. Reload the page to try again.</Alert>
      ) : null}
      {items.length > 0 ? (
        <ul aria-label="Actions" className="flex flex-col">
          {items.map((i) => (
            <li
              key={i.key}
              className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border py-2 last:border-b-0"
            >
              <span>{i.text}</span>
              <a href={i.href} className="inline-flex min-h-touch items-center text-action underline">
                {i.cta}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}

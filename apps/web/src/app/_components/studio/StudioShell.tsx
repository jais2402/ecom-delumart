"use client";

import {
  ArrowLeftIcon,
  Badge,
  BoxesIcon,
  CoinsIcon,
  DashboardIcon,
  LifeBuoyIcon,
  PackageIcon,
  Panel,
  PortalLayout,
  PortalNav,
  type PortalNavGroup,
  ReceiptIcon,
  TagIcon,
  TicketIcon,
  TrendingUpIcon,
  TruckIcon,
  UsersIcon,
} from "@delulu/ui";
import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import type { CompanyView } from "../../_lib/selling";
import { useApiGet } from "../../_lib/use-api";
import { useRequireAccount } from "../../_lib/use-require-account";
import { ErrorBlock, LoadingBlock } from "../LoadState";

const SECTIONS = [
  "overview",
  "orders",
  "earnings",
  "analytics",
  "inventory",
  "pricing",
  "shipping",
  "coupons",
  "team",
  "appeals",
] as const;

/** The sidebar entry for a path; the listing editor (/studio/new, /studio/<id>) belongs to Products. */
export function currentHref(pathname: string): string {
  const segment = pathname.replace(/\/+$/, "").split("/")[2];
  const section = SECTIONS.find((s) => s === segment);
  return section ? `/studio/${section}` : "/studio/products";
}

/** The Account group. Team goes here: another change adds `{ label: "Team", href: "/studio/team" }`. */
const ACCOUNT_ITEMS: PortalNavGroup["items"] = [
  { label: "Appeals", href: "/studio/appeals", icon: LifeBuoyIcon },
  { label: "Team", href: "/studio/team", icon: UsersIcon },
];

const NAV_GROUPS: readonly PortalNavGroup[] = [
  { label: "Overview", items: [{ label: "Overview", href: "/studio/overview", icon: DashboardIcon }] },
  {
    label: "Catalogue",
    items: [
      { label: "Products", href: "/studio/products", icon: PackageIcon },
      { label: "Pricing", href: "/studio/pricing", icon: TagIcon },
      { label: "Inventory", href: "/studio/inventory", icon: BoxesIcon },
      { label: "Shipping", href: "/studio/shipping", icon: TruckIcon },
    ],
  },
  {
    label: "Sales",
    items: [
      { label: "Orders", href: "/studio/orders", icon: ReceiptIcon },
      { label: "Earnings", href: "/studio/earnings", icon: CoinsIcon },
      { label: "Analytics", href: "/studio/analytics", icon: TrendingUpIcon },
    ],
  },
  { label: "Marketing", items: [{ label: "Coupons", href: "/studio/coupons", icon: TicketIcon }] },
  { label: "Account", items: ACCOUNT_ITEMS },
  { items: [{ label: "Back to the shop", href: "/", icon: ArrowLeftIcon }] },
];

const StudioContext = createContext<CompanyView | null>(null);

/** The signed-in person's shop, available to every studio screen. */
export function useStudioCompany(): CompanyView {
  const company = useContext(StudioContext);
  if (!company) throw new Error("useStudioCompany must be used inside StudioShell");
  return company;
}

/**
 * The Partner Portal frame. Only the owner of a shop gets past it; everyone else goes back to
 * /sell. The label and the "portal mode" badge say plainly that this is not the shop.
 */
export function StudioShell({ children }: { children: ReactNode }) {
  const { ok } = useRequireAccount();
  const router = useRouter();
  const pathname = usePathname();
  const loaded = useApiGet<{ company: CompanyView | null }>(ok ? "/api/v1/company" : null);
  const company = loaded.status === "ready" ? loaded.data.company : null;

  useEffect(() => {
    if (loaded.status === "ready" && loaded.data.company === null) router.replace("/sell");
  }, [loaded, router]);

  const current = currentHref(pathname);
  const nav = <PortalNav label="Partner Portal" currentHref={current} groups={NAV_GROUPS} />;
  const topBar = (
    <>
      <Badge tone="highlight">You are in the portal, not the shop</Badge>
      {company ? <span className="text-sm text-fg-on-band-muted">{company.displayName}</span> : null}
    </>
  );

  return (
    <PortalLayout nav={nav} topBar={topBar}>
      {!ok || loaded.status === "loading" || (loaded.status === "ready" && !company) ? (
        <Panel>
          <LoadingBlock rows={3} label="Opening your portal" />
        </Panel>
      ) : loaded.status === "error" ? (
        <Panel>
          <ErrorBlock message={loaded.message} onRetry={loaded.reload} />
        </Panel>
      ) : company ? (
        <StudioContext.Provider value={company}>{children}</StudioContext.Provider>
      ) : null}
    </PortalLayout>
  );
}

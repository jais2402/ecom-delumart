"use client";

import { Badge, Button, ConsoleLayout, SidebarNav, Text } from "@delulu/ui";
import { type ReactNode, useEffect, useState } from "react";
import { ApiError, api } from "../../_lib/api";
import type { PurchasesSwitchItem } from "../../_lib/reconciliation";
import { isForbidden } from "../../_lib/studio";
import { ErrorBlock, LoadingBlock } from "../LoadState";
import { PageHeading } from "../PageHeading";
import { ShopShell } from "../ShopShell";
import { ReconciliationBanner } from "./ReconciliationBanner";

/** True when the admin routes refused the caller (or nobody is signed in): the page says nothing about what exists. */
export function isDenied(error: unknown): boolean {
  return isForbidden(error) || (error instanceof ApiError && error.code === "AUTH_REQUIRED");
}

/** The Commerce Console frame with its navigation. */
export function ConsoleFrame({ current, children }: { current: string; children: ReactNode }) {
  // The purchases switch, for the banner every console page shows while purchases are off because of a reconciliation
  // run. A failed read shows no banner (the page itself says what went wrong); the frame is only drawn once the person
  // is known to be the Super Admin.
  const [purchases, setPurchases] = useState<PurchasesSwitchItem | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api<{ purchases?: PurchasesSwitchItem }>("/api/v1/admin/status")
      .then((s) => {
        if (live) setPurchases(s.purchases);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return (
    <ConsoleLayout
      nav={
        <SidebarNav
          label="Commerce Console"
          currentHref={current}
          items={[
            { label: "Moderation", href: "/console/moderation" },
            { label: "Reports", href: "/console/reports" },
            { label: "Reviews", href: "/console/reviews" },
            { label: "Pending actions", href: "/console/actions" },
            { label: "Promotions", href: "/console/promotions" },
            { label: "Delulu Plus", href: "/console/membership" },
            { label: "Configuration", href: "/console/configuration" },
            { label: "Payment methods", href: "/console/payment-methods" },
            { label: "Reconciliation", href: "/console/reconciliation" },
            { label: "Analytics", href: "/console/analytics" },
            { label: "Usage by place", href: "/console/analytics/places" },
            { label: "Top sellers", href: "/console/analytics/top" },
            { label: "Back to the shop", href: "/" },
          ]}
        />
      }
      topBar={<Badge tone="highlight">Super Admin</Badge>}
    >
      <div className="flex flex-col gap-6">
        <ReconciliationBanner purchases={purchases} />
        {children}
      </div>
    </ConsoleLayout>
  );
}

export type ConsoleAccess = "checking" | "denied" | "allowed" | "error";

/** What a console page shows before it is allowed: loading, "Not available", or a retry. Returns null once allowed. */
export function ConsoleGate({
  access,
  message,
  onRetry,
}: {
  access: ConsoleAccess;
  message: string;
  onRetry: () => void;
}) {
  if (access === "allowed") return null;
  return (
    <ShopShell>
      {access === "checking" ? (
        <LoadingBlock rows={2} label="Loading" />
      ) : access === "denied" ? (
        <div className="flex flex-col gap-3">
          <PageHeading>Not available</PageHeading>
          <Text muted>This page is not available.</Text>
          <Button asChild className="self-start">
            <a href="/">Go to the shop</a>
          </Button>
        </div>
      ) : (
        <>
          <PageHeading>Something went wrong</PageHeading>
          <ErrorBlock message={message} onRetry={onRetry} />
        </>
      )}
    </ShopShell>
  );
}

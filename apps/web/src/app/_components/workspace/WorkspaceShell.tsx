"use client";

import { Badge, PortalLayout, SidebarNav } from "@delulu/ui";
import type { ReactNode } from "react";
import { useRequireAccount } from "../../_lib/use-require-account";
import { LoadingBlock } from "../LoadState";

/**
 * The worker's frame: a shop team member's limited workspace, apart from the owner's Partner Portal. It
 * lists no orders, earnings, coupons or shipping, because a worker has none of them.
 */
export function WorkspaceShell({ children }: { children: ReactNode }) {
  const { ok } = useRequireAccount();
  const nav = (
    <SidebarNav
      label="Team workspace"
      currentHref="/workspace"
      items={[
        { label: "My drafts", href: "/workspace" },
        { label: "Shop team invitations", href: "/account/team" },
        { label: "Back to the shop", href: "/" },
      ]}
    />
  );
  return (
    <PortalLayout
      nav={nav}
      topBar={<Badge tone="highlight">Team workspace: only your assigned drafts</Badge>}
    >
      {ok ? children : <LoadingBlock rows={3} label="Opening your workspace" />}
    </PortalLayout>
  );
}

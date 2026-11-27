"use client";

import { MEMBERSHIP_NAME } from "@delulu/core";
import { Badge } from "@delulu/ui";
import type { MembershipStatusResponse } from "../../_lib/membership";
import { useApiGet } from "../../_lib/use-api";

/**
 * The Delulu Plus profile badge (PRD R5.5). Shown on the player's own profile and account only: membership is private,
 * so there is no public version of it. Renders nothing for a non-member, while loading and on any error.
 */
export function MembershipBadge() {
  const status = useApiGet<MembershipStatusResponse>("/api/v1/memberships");
  if (status.status !== "ready" || !status.data.member) return null;
  return (
    <Badge tone="highlight" aria-label={`${MEMBERSHIP_NAME} member`}>
      {MEMBERSHIP_NAME}
    </Badge>
  );
}

import { ApiError } from "./api";
import { studioErrorText } from "./studio";

/** What the browser reads from the team routes (migration 0121). People are public handles only. */
export interface TeamResponse {
  limits: { maxMembers: number; seatsUsed: number; inviteTtlDays: number };
  members: {
    memberId: string;
    handle: string | null;
    since: string;
    drafts: { productId: string; name: string }[];
  }[];
  pending: { memberId: string; handle: string | null; invitedAt: string; expiresAt: string }[];
  former: { memberId: string; handle: string | null; state: "REMOVED" | "LEFT"; endedAt: string }[];
  proposals: {
    proposalId: string;
    productId: string;
    name: string;
    currentPricePaise: string;
    proposedPricePaise: string;
    workerHandle: string | null;
    proposedAt: string;
  }[];
  drafts: {
    productId: string;
    name: string;
    pricePaise: string;
    memberId: string | null;
    assignedTo: string | null;
  }[];
  audit: {
    at: string;
    action: string;
    byOwner: boolean;
    actorHandle: string | null;
    memberHandle: string | null;
    productId: string | null;
    pricePaise: string | null;
  }[];
}

export interface InvitationsResponse {
  invitations: {
    inviteId: string;
    storeName: string;
    storeHandle: string | null;
    invitedAt: string;
    expiresAt: string;
  }[];
  membership: { storeName: string; storeHandle: string | null; since: string } | null;
  blocked: { companyId: string; storeName: string; storeHandle: string | null }[];
}

export interface WorkspaceResponse {
  store: { name: string; handle: string | null };
  drafts: {
    productId: string;
    name: string;
    hook: string | null;
    category: string;
    inventoryMode: string;
    quantity: number | null;
    pricePaise: string;
    zap: { supported: boolean; reason: string };
    proposal: { proposalId: string; pricePaise: string; proposedAt: string } | null;
    lastDecision: { state: "APPROVED" | "REJECTED"; pricePaise: string; decidedAt: string | null } | null;
  }[];
}

export const AUDIT_TEXT: Record<string, string> = {
  INVITED: "invited",
  INVITE_REVOKED: "withdrew the invitation to",
  ACCEPTED: "accepted the invitation",
  DECLINED: "declined the invitation",
  REMOVED: "removed",
  LEFT: "left the team",
  DRAFT_ASSIGNED: "assigned a draft to",
  DRAFT_UNASSIGNED: "took a draft back from",
  PRICE_PROPOSED: "proposed a price",
  PRICE_WITHDRAWN: "withdrew a price proposal",
  PRICE_APPROVED: "approved a price proposal from",
  PRICE_REJECTED: "rejected a price proposal from",
  PRICE_SUPERSEDED: "could not apply a price proposal (the draft was no longer a draft) from",
};

export const ZAP_TEXT: Record<string, string> = {
  SUPPORTED: "Yes: the Zap hub has room for this stock plan.",
  NO_STOCK_PLAN: "No: the draft has no quantity yet.",
  NO_ZAP_HUB: "No: the shop has no Zap hub.",
  HUB_NOT_STOCK_WAREHOUSE: "No: the Zap hub is not the warehouse this stock goes to.",
  NO_ROOM_IN_HUB: "No: the Zap hub does not have room for this many units.",
};

const TEAM_ERRORS: Record<string, string> = {
  TEAM_FULL:
    "The team has as many people and invitations as it may. Remove someone or withdraw an invitation.",
  NOT_FOUND: "That is not there any more. Reload and try again.",
  CONFLICT: "That conflicts with where things stand now. Reload and try again.",
  NOT_EDITABLE: "Only a draft can be changed this way. A live price is the owner's to change.",
  RATE_LIMITED: "Too many tries for now. Wait a little and try again.",
  VALIDATION_FAILED: "Check the entry: a handle is 3 to 24 lowercase letters, digits or hyphens.",
};

export function teamErrorText(error: unknown): string {
  if (error instanceof ApiError && TEAM_ERRORS[error.code]) return TEAM_ERRORS[error.code] as string;
  return studioErrorText(error);
}

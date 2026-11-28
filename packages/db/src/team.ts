/**
 * The shop team (migrations 0121, 0122; decisions.md #24): the owner invites a person by public handle,
 * the invitee accepts or declines, the owner removes a worker, assigns drafts and decides price
 * proposals; a worker sees only their assigned drafts and proposes prices. Each call runs as app_web
 * for the caller's sign-in session; the database derives who the caller is and what they may do. No
 * user id, email or phone is ever returned: people are shown by public handle. Money is bigint paise.
 */
import type { Pool } from "pg";
import { asWeb, one, requireUuid } from "./command";

type Json = Record<string, unknown>;

interface Session {
  authSessionId: string;
}

const date = (v: unknown): Date => new Date(String(v));
const dateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : date(v));
const paise = (v: unknown): bigint => BigInt(String(v));
const textOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

// ------------------------------------------------------------------ the owner
export type TeamAuditAction =
  | "INVITED"
  | "INVITE_REVOKED"
  | "ACCEPTED"
  | "DECLINED"
  | "REMOVED"
  | "LEFT"
  | "DRAFT_ASSIGNED"
  | "DRAFT_UNASSIGNED"
  | "PRICE_PROPOSED"
  | "PRICE_WITHDRAWN"
  | "PRICE_APPROVED"
  | "PRICE_REJECTED"
  | "PRICE_SUPERSEDED";

export interface TeamView {
  limits: { maxMembers: number; seatsUsed: number; inviteTtlDays: number };
  members: {
    memberId: string;
    handle: string | null;
    since: Date;
    drafts: { productId: string; name: string }[];
  }[];
  pending: { memberId: string; handle: string | null; invitedAt: Date; expiresAt: Date }[];
  /** Excluded former workers: removed or left; they stay parties of the company for the buying rules. */
  former: { memberId: string; handle: string | null; state: "REMOVED" | "LEFT"; endedAt: Date }[];
  proposals: {
    proposalId: string;
    productId: string;
    name: string;
    currentPricePaise: bigint;
    proposedPricePaise: bigint;
    workerHandle: string | null;
    proposedAt: Date;
  }[];
  drafts: {
    productId: string;
    name: string;
    pricePaise: bigint;
    memberId: string | null;
    assignedTo: string | null;
  }[];
  audit: {
    at: Date;
    action: TeamAuditAction;
    byOwner: boolean;
    actorHandle: string | null;
    memberId: string | null;
    memberHandle: string | null;
    productId: string | null;
    pricePaise: bigint | null;
  }[];
}

/** The owner's Team page. A worker or a stranger gets COMPANY_FEE_REQUIRED, like every owner read. */
export async function myTeam(pool: Pool, input: Session): Promise<TeamView> {
  const r = await asWeb(pool, input.authSessionId, (c) => one<Json>(c, "SELECT core.my_team() AS r", []));
  const l = r.limits as Json;
  return {
    limits: {
      maxMembers: Number(l.maxMembers),
      seatsUsed: Number(l.seatsUsed),
      inviteTtlDays: Number(l.inviteTtlDays),
    },
    members: (r.members as Json[]).map((m) => ({
      memberId: String(m.memberId),
      handle: textOrNull(m.handle),
      since: date(m.since),
      drafts: (m.drafts as Json[]).map((d) => ({ productId: String(d.productId), name: String(d.name) })),
    })),
    pending: (r.pending as Json[]).map((m) => ({
      memberId: String(m.memberId),
      handle: textOrNull(m.handle),
      invitedAt: date(m.invitedAt),
      expiresAt: date(m.expiresAt),
    })),
    former: (r.former as Json[]).map((m) => ({
      memberId: String(m.memberId),
      handle: textOrNull(m.handle),
      state: m.state as "REMOVED" | "LEFT",
      endedAt: date(m.endedAt),
    })),
    proposals: (r.proposals as Json[]).map((p) => ({
      proposalId: String(p.proposalId),
      productId: String(p.productId),
      name: String(p.name),
      currentPricePaise: paise(p.currentPricePaise),
      proposedPricePaise: paise(p.proposedPricePaise),
      workerHandle: textOrNull(p.workerHandle),
      proposedAt: date(p.proposedAt),
    })),
    drafts: (r.drafts as Json[]).map((d) => ({
      productId: String(d.productId),
      name: String(d.name),
      pricePaise: paise(d.pricePaise),
      memberId: textOrNull(d.memberId),
      assignedTo: textOrNull(d.assignedTo),
    })),
    audit: (r.audit as Json[]).map((a) => ({
      at: date(a.at),
      action: a.action as TeamAuditAction,
      byOwner: a.byOwner === true,
      actorHandle: textOrNull(a.actorHandle),
      memberId: textOrNull(a.memberId),
      memberHandle: textOrNull(a.memberHandle),
      productId: textOrNull(a.productId),
      pricePaise:
        a.detail && (a.detail as Json).pricePaise !== undefined ? paise((a.detail as Json).pricePaise) : null,
    })),
  };
}

/**
 * Invites a person by their public handle (3-24 of a-z, 0-9, hyphen). The answer is the same whether or not the
 * person can be invited (decisions.md #24): a person who cannot be is a silent no-op that shows in the owner's
 * waiting list like any other. `memberId` is that waiting entry (withdraw it with revokeInvitation).
 */
export async function inviteWorker(
  pool: Pool,
  input: Session & { handle: string },
): Promise<{ memberId: string; expiresAt: Date }> {
  return asWeb(pool, input.authSessionId, async (c) => {
    const r = await one<Json>(c, "SELECT core.team_invite($1) AS r", [input.handle]);
    const t = await one<{ pending: { memberId: string; handle: string | null }[] }>(
      c,
      "SELECT core.my_team() AS r",
      [],
    );
    const wanted = input.handle.trim().toLowerCase();
    const entry = t.pending.find((p) => (p.handle ?? "").toLowerCase() === wanted);
    return { memberId: String(entry?.memberId ?? ""), expiresAt: date(r.expiresAt) };
  });
}

export async function revokeInvitation(pool: Pool, input: Session & { memberId: string }): Promise<void> {
  requireUuid(input.memberId, "memberId");
  await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_revoke_invite($1) AS r", [input.memberId]),
  );
}

export async function removeWorker(pool: Pool, input: Session & { memberId: string }): Promise<void> {
  requireUuid(input.memberId, "memberId");
  await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_remove($1) AS r", [input.memberId]),
  );
}

/** Assigns an unpublished draft to a worker, or (memberId null) takes it back. */
export async function assignDraft(
  pool: Pool,
  input: Session & { productId: string; memberId: string | null },
): Promise<void> {
  requireUuid(input.productId, "productId");
  if (input.memberId !== null) requireUuid(input.memberId, "memberId");
  await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_assign_draft($1, $2) AS r", [input.productId, input.memberId]),
  );
}

export type ProposalOutcome = "APPROVED" | "REJECTED" | "SUPERSEDED";

/** Approves (sets the draft's price) or rejects a worker's proposal. SUPERSEDED when the draft is no longer a draft. */
export async function decideProposal(
  pool: Pool,
  input: Session & { proposalId: string; approve: boolean },
): Promise<{ state: ProposalOutcome; pricePaise: bigint | null }> {
  requireUuid(input.proposalId, "proposalId");
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_decide_proposal($1, $2) AS r", [input.proposalId, input.approve]),
  );
  return {
    state: r.state as ProposalOutcome,
    pricePaise: r.pricePaise === undefined ? null : paise(r.pricePaise),
  };
}

// ------------------------------------------------------------------ the invitee and the worker
export interface Invitations {
  invitations: {
    inviteId: string;
    storeName: string;
    storeHandle: string | null;
    invitedAt: Date;
    expiresAt: Date;
  }[];
  membership: { memberId: string; storeName: string; storeHandle: string | null; since: Date } | null;
  /** Companies whose invitations this person blocked. */
  blocked: { companyId: string; storeName: string; storeHandle: string | null }[];
}

/** The signed-in person's waiting invitations and current place on a team. */
export async function myTeamInvitations(pool: Pool, input: Session): Promise<Invitations> {
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.my_team_invitations() AS r", []),
  );
  const m = r.membership as Json | null;
  return {
    invitations: (r.invitations as Json[]).map((i) => ({
      inviteId: String(i.inviteId),
      storeName: String(i.storeName),
      storeHandle: textOrNull(i.storeHandle),
      invitedAt: date(i.invitedAt),
      expiresAt: date(i.expiresAt),
    })),
    membership: m
      ? {
          memberId: String(m.memberId),
          storeName: String(m.storeName),
          storeHandle: textOrNull(m.storeHandle),
          since: date(m.since),
        }
      : null,
    blocked: (r.blocked as Json[]).map((b) => ({
      companyId: String(b.companyId),
      storeName: String(b.storeName),
      storeHandle: textOrNull(b.storeHandle),
    })),
  };
}

/** Declines an invitation and blocks later invitations from that company. */
export async function blockInviter(pool: Pool, input: Session & { inviteId: string }): Promise<void> {
  requireUuid(input.inviteId, "inviteId");
  await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_block_inviter($1) AS r", [input.inviteId]),
  );
}

export async function unblockInviter(pool: Pool, input: Session & { companyId: string }): Promise<void> {
  requireUuid(input.companyId, "companyId");
  await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_unblock_inviter($1) AS r", [input.companyId]),
  );
}

export type InvitationOutcome = "ACTIVE" | "DECLINED" | "EXPIRED";

export async function respondToInvitation(
  pool: Pool,
  input: Session & { inviteId: string; accept: boolean },
): Promise<InvitationOutcome> {
  requireUuid(input.inviteId, "inviteId");
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.team_respond($1, $2) AS r", [input.inviteId, input.accept]),
  );
  return r.state as InvitationOutcome;
}

export async function leaveTeam(pool: Pool, input: Session): Promise<void> {
  await asWeb(pool, input.authSessionId, (c) => one<Json>(c, "SELECT core.team_leave() AS r", []));
}

export interface WorkerDraft {
  productId: string;
  name: string;
  hook: string | null;
  category: string;
  inventoryMode: string;
  quantity: number | null;
  pricePaise: bigint;
  zap: { supported: boolean; reason: string };
  proposal: { proposalId: string; pricePaise: bigint; proposedAt: Date } | null;
  lastDecision: { state: "APPROVED" | "REJECTED"; pricePaise: bigint; decidedAt: Date | null } | null;
}

export interface WorkerView {
  store: { name: string; handle: string | null };
  drafts: WorkerDraft[];
}

/** The worker's limited view: only the drafts assigned to them. NOT_FOUND for anyone not on a team. */
export async function workerDrafts(pool: Pool, input: Session): Promise<WorkerView> {
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.worker_drafts() AS r", []),
  );
  const store = r.store as Json;
  return {
    store: { name: String(store.name), handle: textOrNull(store.handle) },
    drafts: (r.drafts as Json[]).map((d) => {
      const zap = d.zap as Json;
      const p = d.proposal as Json | null;
      const l = d.lastDecision as Json | null;
      return {
        productId: String(d.productId),
        name: String(d.name),
        hook: textOrNull(d.hook),
        category: String(d.category),
        inventoryMode: String(d.inventoryMode),
        quantity: d.quantity === null || d.quantity === undefined ? null : Number(d.quantity),
        pricePaise: paise(d.pricePaise),
        zap: { supported: zap.supported === true, reason: String(zap.reason) },
        proposal: p
          ? {
              proposalId: String(p.proposalId),
              pricePaise: paise(p.pricePaise),
              proposedAt: date(p.proposedAt),
            }
          : null,
        lastDecision: l
          ? {
              state: l.state as "APPROVED" | "REJECTED",
              pricePaise: paise(l.pricePaise),
              decidedAt: dateOrNull(l.decidedAt),
            }
          : null,
      };
    }),
  };
}

export async function proposePrice(
  pool: Pool,
  input: Session & { productId: string; pricePaise: bigint },
): Promise<{ proposalId: string }> {
  requireUuid(input.productId, "productId");
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.worker_propose_price($1, $2) AS r", [
      input.productId,
      input.pricePaise.toString(),
    ]),
  );
  return { proposalId: String(r.proposalId) };
}

export async function withdrawProposal(pool: Pool, input: Session & { proposalId: string }): Promise<void> {
  requireUuid(input.proposalId, "proposalId");
  await asWeb(pool, input.authSessionId, (c) =>
    one<Json>(c, "SELECT core.worker_withdraw_proposal($1) AS r", [input.proposalId]),
  );
}

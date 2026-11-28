import "./server-only";
import { serializePaise } from "@delulu/core";
import type { Invitations, TeamView, WorkerView } from "@delulu/db/runtime";
import { z } from "zod";
import { checkPrice } from "./studio";

/**
 * The shop team's request and response shapes (migration 0121). Every field is named, so nothing
 * private slips through by spreading a row: people are public handles only, never a user id, email or
 * phone; money is a decimal string in a field ending in `Paise`; times are ISO strings.
 */

const paise = serializePaise;
const iso = (d: Date): string => d.toISOString();

/** A public handle, as the profile rules define it (3-24 of a-z, 0-9, hyphen). */
export const inviteBody = z.strictObject({ handle: z.string().trim().min(1).max(40) });

export const respondBody = z.strictObject({ accept: z.boolean() });

/** `memberId: null` takes the draft back. */
export const assignBody = z.strictObject({ memberId: z.uuid().nullable() });

export const decisionBody = z.strictObject({ approve: z.boolean() });

export const proposalBody = z.strictObject({ priceRupees: z.number().int() });

/** A proposed price in whole rupees, in the listing price range (the database checks it again). */
export function proposedPrice(priceRupees: number): bigint {
  return checkPrice(priceRupees);
}

export function teamView(t: TeamView) {
  return {
    limits: t.limits,
    members: t.members.map((m) => ({
      memberId: m.memberId,
      handle: m.handle,
      since: iso(m.since),
      drafts: m.drafts,
    })),
    pending: t.pending.map((p) => ({
      memberId: p.memberId,
      handle: p.handle,
      invitedAt: iso(p.invitedAt),
      expiresAt: iso(p.expiresAt),
    })),
    former: t.former.map((f) => ({
      memberId: f.memberId,
      handle: f.handle,
      state: f.state,
      endedAt: iso(f.endedAt),
    })),
    proposals: t.proposals.map((p) => ({
      proposalId: p.proposalId,
      productId: p.productId,
      name: p.name,
      currentPricePaise: paise(p.currentPricePaise),
      proposedPricePaise: paise(p.proposedPricePaise),
      workerHandle: p.workerHandle,
      proposedAt: iso(p.proposedAt),
    })),
    drafts: t.drafts.map((d) => ({
      productId: d.productId,
      name: d.name,
      pricePaise: paise(d.pricePaise),
      memberId: d.memberId,
      assignedTo: d.assignedTo,
    })),
    audit: t.audit.map((a) => ({
      at: iso(a.at),
      action: a.action,
      byOwner: a.byOwner,
      actorHandle: a.actorHandle,
      memberHandle: a.memberHandle,
      productId: a.productId,
      pricePaise: a.pricePaise === null ? null : paise(a.pricePaise),
    })),
  };
}

export function invitationsView(i: Invitations) {
  return {
    invitations: i.invitations.map((x) => ({
      inviteId: x.inviteId,
      storeName: x.storeName,
      storeHandle: x.storeHandle,
      invitedAt: iso(x.invitedAt),
      expiresAt: iso(x.expiresAt),
    })),
    membership: i.membership
      ? {
          storeName: i.membership.storeName,
          storeHandle: i.membership.storeHandle,
          since: iso(i.membership.since),
        }
      : null,
    blocked: i.blocked,
  };
}

export function workerView(w: WorkerView) {
  return {
    store: w.store,
    drafts: w.drafts.map((d) => ({
      productId: d.productId,
      name: d.name,
      hook: d.hook,
      category: d.category,
      inventoryMode: d.inventoryMode,
      quantity: d.quantity,
      pricePaise: paise(d.pricePaise),
      zap: d.zap,
      proposal: d.proposal
        ? {
            proposalId: d.proposal.proposalId,
            pricePaise: paise(d.proposal.pricePaise),
            proposedAt: iso(d.proposal.proposedAt),
          }
        : null,
      lastDecision: d.lastDecision
        ? {
            state: d.lastDecision.state,
            pricePaise: paise(d.lastDecision.pricePaise),
            decidedAt: d.lastDecision.decidedAt === null ? null : iso(d.lastDecision.decidedAt),
          }
        : null,
    })),
  };
}

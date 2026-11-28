import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cartAdd } from "../src/cart";
import {
  createDraft,
  myProduct,
  setProductPrice,
  setProductShipping,
  setZapHub,
  submitProduct,
} from "../src/listing";
import { createCoupon, myCoupons, myEarnings, myInventory, mySellerOrders } from "../src/merchant";
import { updateProfile } from "../src/profile";
import { createReport } from "../src/safety";
import { myEarningsExport, myOrdersExport, mySellerAnalytics } from "../src/seller-analytics";
import {
  assignDraft,
  decideProposal,
  inviteWorker,
  leaveTeam,
  myTeam,
  myTeamInvitations,
  proposePrice,
  removeWorker,
  respondToInvitation,
  revokeInvitation,
  withdrawProposal,
  workerDrafts,
} from "../src/team";
import {
  CLEAN,
  checkout,
  codeOf,
  merchantCoupon,
  payFor,
  RUPEE,
  reconcile,
  type Seller,
  standard,
  user,
} from "./checkout-fixtures";
import {
  asActor,
  createTestDatabase,
  plant,
  sqlState,
  type TestDatabase,
  type TestUser,
  uuidv7,
} from "./helpers";
import {
  asFixture,
  type Creator,
  creator,
  draftInput,
  ensureCategories,
  publishListing,
} from "./listing-fixtures";
import { published } from "./selling-fixtures";

const shop = (c: Creator): Seller => ({ owner: c.u, companyId: c.companyId, warehouseId: c.warehouseId });
const json = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
const letters = (n: number) => Array.from(randomBytes(n), (b) => "bcdfghjkqvwxz"[b % 13]).join("");

/**
 * The shop team (migrations 0121, 0122): invite by public handle, accept or decline, remove; the
 * worker's limited view and price proposals; the relationship rules for workers and excluded former
 * workers. PRD R8 Worker column, R6.3, US-41, US-45.
 */
describe("US-45: the shop team (migrations 0121, 0122)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let s: Creator;
  let other: Creator;
  let w1: TestUser;
  let w2: TestUser;
  let stranger: TestUser;
  const handles = new Map<string, string>();
  let live: ReturnType<typeof asFixture>;
  let draftA = "";
  let draftB = "";

  const as = (u: TestUser | Creator) => ({ authSessionId: "u" in u ? u.u.authSessionId : u.authSessionId });

  async function withHandle(u: TestUser): Promise<string> {
    const handle = `wk-${letters(8)}`;
    await updateProfile(pool, { authSessionId: u.authSessionId, handle });
    handles.set(u.userId, handle);
    return handle;
  }

  /** Invites by handle and accepts, as the invitee. */
  async function join(owner: Creator, w: TestUser): Promise<string> {
    const inv = await inviteWorker(pool, { ...as(owner), handle: handles.get(w.userId) ?? "" });
    expect(await respondToInvitation(pool, { ...as(w), inviteId: inv.memberId, accept: true })).toBe(
      "ACTIVE",
    );
    return inv.memberId;
  }

  async function setConfig(key: string, value: number | null): Promise<void> {
    await plant(pool, (c) =>
      c.query(
        value === null
          ? "UPDATE core.config_version SET values = values - $1 WHERE id = (SELECT max(id) FROM core.config_version)"
          : "UPDATE core.config_version SET values = jsonb_set(values, ARRAY[$1], to_jsonb($2::int)) WHERE id = (SELECT max(id) FROM core.config_version)",
        value === null ? [key] : [key, value],
      ),
    );
  }

  const draft = async (owner: Creator, o: Parameters<typeof draftInput>[0] = {}) =>
    (await createDraft(pool, { ...as(owner), draft: draftInput(o) })).productId;

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 20 });
    pool = db.pool;
    await ensureCategories(pool);
    const seeds = await published(pool, 3);
    s = await creator(pool, seeds);
    other = await creator(pool, seeds);
    w1 = await user(pool);
    w2 = await user(pool);
    stranger = await user(pool);
    for (const u of [w1, w2, stranger]) await withHandle(u);
    live = asFixture(await publishListing(pool, s, { quantity: 20 }));
    draftA = await draft(s, { quantity: 4 });
    draftB = await draft(s, { quantity: 2 });
  }, 300_000);
  afterAll(async () => {
    await db.drop();
  });

  // ------------------------------------------------------------------ invitations
  describe("invitations", () => {
    it("US-45: the owner invites by public handle, the invitee sees it in their own account and accepts; the owner sees the worker by handle only", async () => {
      expect((await myTeam(pool, as(s))).members).toEqual([]);
      const inv = await inviteWorker(pool, { ...as(s), handle: handles.get(w1.userId) ?? "" });
      const mine = await myTeamInvitations(pool, as(w1));
      expect(mine.membership).toBeNull();
      expect(mine.invitations).toHaveLength(1);
      expect(mine.invitations[0]).toMatchObject({
        inviteId: inv.memberId,
        storeName: "Moon Lamps",
        storeHandle: s.handle,
      });
      // nobody else sees it
      expect((await myTeamInvitations(pool, as(stranger))).invitations).toEqual([]);
      const pending = await myTeam(pool, as(s));
      expect(pending.pending.map((p) => p.handle)).toEqual([handles.get(w1.userId)]);
      expect(pending.limits.seatsUsed).toBe(1);
      expect(await respondToInvitation(pool, { ...as(w1), inviteId: inv.memberId, accept: true })).toBe(
        "ACTIVE",
      );
      const team = await myTeam(pool, as(s));
      expect(team.members.map((m) => m.handle)).toEqual([handles.get(w1.userId)]);
      expect(team.pending).toEqual([]);
      expect((await myTeamInvitations(pool, as(w1))).membership).toMatchObject({ storeName: "Moon Lamps" });
      // no user id, email or phone anywhere in what the owner or invitee read
      const text = json([team, mine]);
      for (const u of [s.u, w1, w2, stranger]) expect(text).not.toContain(u.userId);
      expect(text).not.toMatch(/@|\+91/);
    });

    it("US-45: nobody else can accept, decline or see another person's invitation (NOT_FOUND)", async () => {
      const inv = await inviteWorker(pool, { ...as(s), handle: handles.get(w2.userId) ?? "" });
      for (const who of [stranger, w1, s.u, other.u]) {
        expect(
          await codeOf(respondToInvitation(pool, { ...as(who), inviteId: inv.memberId, accept: true })),
        ).toBe("NOT_FOUND");
        expect(
          await codeOf(respondToInvitation(pool, { ...as(who), inviteId: inv.memberId, accept: false })),
        ).toBe("NOT_FOUND");
      }
      // another company's owner cannot revoke it either
      expect(await codeOf(revokeInvitation(pool, { ...as(other), memberId: inv.memberId }))).toBe(
        "NOT_FOUND",
      );
      expect(await codeOf(revokeInvitation(pool, { ...as(stranger), memberId: inv.memberId }))).toBe(
        "COMPANY_FEE_REQUIRED",
      );
      // the invitee declines; they are not a party of the company (nothing excluded)
      expect(await respondToInvitation(pool, { ...as(w2), inviteId: inv.memberId, accept: false })).toBe(
        "DECLINED",
      );
      expect((await myTeam(pool, as(s))).former).toEqual([]);
      expect(
        await codeOf(respondToInvitation(pool, { ...as(w2), inviteId: inv.memberId, accept: true })),
      ).toBe("NOT_FOUND");
    });

    it("US-45: whoever cannot be invited gets the same answer: unknown handle, yourself, a company owner, a person already on a team, a suspended account", async () => {
      const answers = new Set<string>();
      const tryInvite = async (handle: string) => {
        try {
          await inviteWorker(pool, { ...as(s), handle });
          return "invited";
        } catch (error) {
          const e = error as { code?: string; message?: string };
          answers.add(`${e.code}|${e.message}`);
          return e.code ?? "?";
        }
      };
      const ownerHandle = await withHandle(other.u);
      const suspended = await user(pool);
      const suspendedHandle = await withHandle(suspended);
      await pool.query("UPDATE core.user_profile SET status = 'SUSPENDED' WHERE id = $1", [suspended.userId]);
      const selfHandle = await withHandle(s.u);
      expect(await tryInvite(`nobody-${letters(6)}`)).toBe("NOT_FOUND");
      expect(await tryInvite(selfHandle)).toBe("NOT_FOUND");
      expect(await tryInvite(ownerHandle)).toBe("NOT_FOUND");
      expect(await tryInvite(suspendedHandle)).toBe("NOT_FOUND");
      // w1 already works for s: on another team they are the same NOT_FOUND
      expect(await codeOf(inviteWorker(pool, { ...as(other), handle: handles.get(w1.userId) ?? "" }))).toBe(
        "NOT_FOUND",
      );
      expect(answers.size).toBe(1);
      // malformed handles are refused on shape, and an email or phone is not a handle
      for (const bad of ["a", "UPPER_case", "x@y.example", "+919800000000", "", "a".repeat(25)]) {
        expect(await codeOf(inviteWorker(pool, { ...as(s), handle: bad }))).toBe("VALIDATION_FAILED");
      }
    });

    it("US-45: only the owner invites: a worker, a stranger and another company's owner cannot invite for this company", async () => {
      const target = handles.get(stranger.userId) ?? "";
      expect(await codeOf(inviteWorker(pool, { ...as(w1), handle: target }))).toBe("COMPANY_FEE_REQUIRED");
      expect(
        await codeOf(inviteWorker(pool, { ...as(stranger), handle: handles.get(w2.userId) ?? "" })),
      ).toBe("COMPANY_FEE_REQUIRED");
      // other's owner invites for THEIR company only
      const inv = await inviteWorker(pool, { ...as(other), handle: target });
      expect((await myTeam(pool, as(other))).pending.map((p) => p.memberId)).toEqual([inv.memberId]);
      expect((await myTeam(pool, as(s))).pending.map((p) => p.memberId)).not.toContain(inv.memberId);
      await revokeInvitation(pool, { ...as(other), memberId: inv.memberId });
      expect((await myTeamInvitations(pool, as(stranger))).invitations).toEqual([]);
    });

    it("US-45: a duplicate invitation is a conflict; a revoked or expired one can be sent again; an expired one cannot be accepted", async () => {
      const handle = handles.get(w2.userId) ?? "";
      const first = await inviteWorker(pool, { ...as(s), handle });
      expect(await codeOf(inviteWorker(pool, { ...as(s), handle }))).toBe("CONFLICT");
      await revokeInvitation(pool, { ...as(s), memberId: first.memberId });
      expect(
        await codeOf(respondToInvitation(pool, { ...as(w2), inviteId: first.memberId, accept: true })),
      ).toBe("NOT_FOUND");
      const second = await inviteWorker(pool, { ...as(s), handle });
      // time passes: the invitation is no longer shown and cannot be accepted
      await plant(pool, (c) =>
        c.query(
          "UPDATE core.team_member SET invited_at = now() - interval '2 days', expires_at = now() - interval '1 minute' WHERE id = $1",
          [second.memberId],
        ),
      );
      expect((await myTeamInvitations(pool, as(w2))).invitations).toEqual([]);
      expect((await myTeam(pool, as(s))).pending).toEqual([]);
      expect(await respondToInvitation(pool, { ...as(w2), inviteId: second.memberId, accept: true })).toBe(
        "EXPIRED",
      );
      expect((await myTeam(pool, as(s))).members.map((m) => m.handle)).toEqual([handles.get(w1.userId)]);
      // and a fresh one works (the stale one fell to EXPIRED)
      const third = await inviteWorker(pool, { ...as(s), handle });
      await revokeInvitation(pool, { ...as(s), memberId: third.memberId });
    });

    it("US-45: the team size limit comes from configuration; people and waiting invitations both take seats", async () => {
      await setConfig("team_max_members", 2);
      try {
        const handle = handles.get(w2.userId) ?? "";
        const inv = await inviteWorker(pool, { ...as(s), handle }); // w1 + this = 2
        expect((await myTeam(pool, as(s))).limits).toMatchObject({ maxMembers: 2, seatsUsed: 2 });
        expect(
          await codeOf(inviteWorker(pool, { ...as(s), handle: handles.get(stranger.userId) ?? "" })),
        ).toBe("TEAM_FULL");
        await revokeInvitation(pool, { ...as(s), memberId: inv.memberId });
        // a value below 1 is clamped to 1: one seat, taken by w1
        await setConfig("team_max_members", 0);
        expect(await codeOf(inviteWorker(pool, { ...as(s), handle }))).toBe("TEAM_FULL");
      } finally {
        await setConfig("team_max_members", null);
      }
    });

    it("US-45: the last seat goes to one of two simultaneous acceptances", async () => {
      await setConfig("team_max_members", 2);
      const x = await user(pool);
      const y = await user(pool);
      await withHandle(x);
      await withHandle(y);
      try {
        // two invitations fit only while one is pending: invite x, then (after x accepts nothing) y is
        // blocked by TEAM_FULL; raise the limit to send both, then lower it before they race
        await setConfig("team_max_members", 3);
        const ix = await inviteWorker(pool, { ...as(s), handle: handles.get(x.userId) ?? "" });
        const iy = await inviteWorker(pool, { ...as(s), handle: handles.get(y.userId) ?? "" });
        await setConfig("team_max_members", 2);
        const results = await Promise.all([
          codeOf(respondToInvitation(pool, { ...as(x), inviteId: ix.memberId, accept: true })),
          codeOf(respondToInvitation(pool, { ...as(y), inviteId: iy.memberId, accept: true })),
        ]);
        expect(results.sort()).toEqual(["TEAM_FULL", "ok"]);
        const team = await myTeam(pool, as(s));
        expect(team.members).toHaveLength(2);
        // the loser still holds a waiting invitation; clear the board for the later tests
        for (const m of team.members.filter((m) => m.handle !== handles.get(w1.userId))) {
          await removeWorker(pool, { ...as(s), memberId: m.memberId });
        }
        for (const p of (await myTeam(pool, as(s))).pending)
          await revokeInvitation(pool, { ...as(s), memberId: p.memberId });
      } finally {
        await setConfig("team_max_members", null);
      }
    });

    it("US-45: one person accepts once: two simultaneous acceptances of one invitation make one membership", async () => {
      const z = await user(pool);
      await withHandle(z);
      const inv = await inviteWorker(pool, { ...as(s), handle: handles.get(z.userId) ?? "" });
      const results = await Promise.all([
        codeOf(respondToInvitation(pool, { ...as(z), inviteId: inv.memberId, accept: true })),
        codeOf(respondToInvitation(pool, { ...as(z), inviteId: inv.memberId, accept: true })),
      ]);
      expect(results.sort()).toEqual(["NOT_FOUND", "ok"]);
      await removeWorker(pool, { ...as(s), memberId: inv.memberId });
    });
  });

  // ------------------------------------------------------------------ the structure
  describe("structure", () => {
    it("US-45: the team tables are unreadable and unwritable by every application role", async () => {
      for (const t of [
        "core.team_member",
        "core.draft_assignment",
        "core.price_proposal",
        "core.team_audit",
      ]) {
        for (const role of [
          "app_web",
          "app_pay",
          "app_jobs",
          "npc_worker",
          "research_ro",
          "anon",
          "authenticated",
        ]) {
          const { rows } = await pool.query<{ r: boolean; w: boolean }>(
            `SELECT has_any_column_privilege($1, $2, 'SELECT') AS r,
                    has_any_column_privilege($1, $2, 'INSERT') OR has_any_column_privilege($1, $2, 'UPDATE')
                      OR has_table_privilege($1, $2, 'DELETE') OR has_table_privilege($1, $2, 'TRUNCATE') AS w`,
            [role, t],
          );
          expect(rows[0], `${role} ${t}`).toEqual({ r: false, w: false });
        }
        const rls = await pool.query<{ on: boolean }>(
          "SELECT relrowsecurity AS on FROM pg_class WHERE oid = $1::regclass",
          [t],
        );
        expect(rls.rows[0]?.on, t).toBe(true);
      }
    });

    it("US-45: a membership moves only along its transitions, never loses its facts and is never deleted; the audit is append-only", async () => {
      const { rows } = await pool.query<{ id: string; state: string }>(
        "SELECT id, state FROM core.team_member WHERE company_id = $1 AND state = 'ACTIVE'",
        [s.companyId],
      );
      const id = rows[0]?.id ?? "";
      const bad = (sql: string, params: unknown[] = []) =>
        pool.query(sql, params).then(
          () => "no error",
          (e: { code?: string }) => e.code ?? "?",
        );
      expect(await bad("UPDATE core.team_member SET state = 'PENDING' WHERE id = $1", [id])).toBe("23514");
      expect(await bad("UPDATE core.team_member SET user_id = $2 WHERE id = $1", [id, stranger.userId])).toBe(
        "23514",
      );
      expect(
        await bad("UPDATE core.team_member SET company_id = $2 WHERE id = $1", [id, other.companyId]),
      ).toBe("23514");
      expect(await bad("UPDATE core.team_member SET accepted_at = now() WHERE id = $1", [id])).toBe("23514");
      expect(await bad("DELETE FROM core.team_member WHERE id = $1", [id])).toBe("23001");
      expect(["0A000", "23001"]).toContain(await bad("TRUNCATE core.team_member"));
      expect(await bad("UPDATE core.team_audit SET action = 'LEFT'")).not.toBe("no error");
      expect(await bad("DELETE FROM core.team_audit")).not.toBe("no error");
      // a person has one place at a time; the owner of a company cannot be a member
      expect(
        await bad(
          `INSERT INTO core.team_member (id, company_id, user_id, invited_by, expires_at, state, accepted_at)
           VALUES ($1, $2, $3, $4, now() + interval '1 day', 'ACTIVE', now())`,
          [uuidv7(), other.companyId, w1.userId, other.u.userId],
        ),
      ).toBe("23514");
      expect(
        await bad(
          "INSERT INTO core.team_member (id, company_id, user_id, invited_by, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 day')",
          [uuidv7(), s.companyId, other.u.userId, s.u.userId],
        ),
      ).toBe("23514");
      // an active worker cannot register a company (they leave first)
      const state = await bad(
        "INSERT INTO core.company (id, owner_user_id, name) VALUES ($1, $2, 'Worker Co')",
        [uuidv7(), w1.userId],
      );
      expect(state).toBe("DM001");
    });

    it("US-45: every team action is audited, with handles and prices and no user id; the outbox carries ids only", async () => {
      const team = await myTeam(pool, as(s));
      const actions = team.audit.map((a) => a.action);
      expect(actions).toEqual(
        expect.arrayContaining(["INVITED", "ACCEPTED", "DECLINED", "INVITE_REVOKED", "REMOVED"]),
      );
      const text = json(team.audit);
      for (const u of [s.u, w1, w2, stranger]) expect(text).not.toContain(u.userId);
      const { rows } = await pool.query<{ payload: unknown; type: string }>(
        "SELECT payload, type FROM audit.outbox WHERE type LIKE 'team\\_%'",
      );
      expect(rows.length).toBeGreaterThan(5);
      for (const r of rows)
        expect(Object.keys(r.payload as object).sort()).toEqual(["companyId", "memberId", "productId"]);
    });
  });

  // ------------------------------------------------------------------ the worker's view and proposals
  describe("drafts, proposals and the worker's limits (R8 Worker column)", () => {
    let memberW1 = "";
    beforeAll(async () => {
      memberW1 =
        (await myTeam(pool, as(s))).members.find((m) => m.handle === handles.get(w1.userId))?.memberId ?? "";
      expect(memberW1).not.toBe("");
    });

    it("US-45: the worker sees only the drafts assigned to them, with price and stock plan; nothing else of the shop", async () => {
      expect((await workerDrafts(pool, as(w1))).drafts).toEqual([]);
      await assignDraft(pool, { ...as(s), productId: draftA, memberId: memberW1 });
      const view = await workerDrafts(pool, as(w1));
      expect(view.store).toEqual({ name: "Moon Lamps", handle: s.handle });
      expect(view.drafts.map((d) => d.productId)).toEqual([draftA]);
      expect(view.drafts[0]).toMatchObject({ quantity: 4, pricePaise: 500n * RUPEE, proposal: null });
      const text = json(view);
      expect(text).not.toContain(draftB);
      expect(text).not.toContain(live.id);
      for (const u of [s.u, w1, w2]) expect(text).not.toContain(u.userId);
      // a stranger, the owner and another company's worker have no worker view
      for (const who of [stranger, s.u, other.u])
        expect(await codeOf(workerDrafts(pool, as(who)))).toBe("NOT_FOUND");
    });

    it("US-45: the worker sees whether an assigned draft's stock plan supports Zap, and why not", async () => {
      expect((await workerDrafts(pool, as(w1))).drafts[0]?.zap).toEqual({
        supported: false,
        reason: "NO_ZAP_HUB",
      });
      await setZapHub(pool, { ...as(s), warehouseId: s.warehouseId, enabled: true });
      expect((await workerDrafts(pool, as(w1))).drafts[0]?.zap).toEqual({
        supported: true,
        reason: "SUPPORTED",
      });
      // a plan larger than the hub's room does not
      await plant(pool, (c) =>
        c.query("UPDATE core.product SET planned_quantity = 1000 WHERE id = $1", [draftA]),
      );
      expect((await workerDrafts(pool, as(w1))).drafts[0]?.zap).toEqual({
        supported: false,
        reason: "NO_ROOM_IN_HUB",
      });
      await plant(pool, (c) =>
        c.query("UPDATE core.product SET planned_quantity = 4 WHERE id = $1", [draftA]),
      );
      await setZapHub(pool, { ...as(s), warehouseId: s.warehouseId, enabled: false });
    });

    it("US-45: a worker proposes a price on an assigned draft; it changes nothing until the owner approves", async () => {
      const proposed = await proposePrice(pool, { ...as(w1), productId: draftA, pricePaise: 750n * RUPEE });
      const view = await workerDrafts(pool, as(w1));
      expect(view.drafts[0]?.proposal).toMatchObject({
        proposalId: proposed.proposalId,
        pricePaise: 750n * RUPEE,
      });
      expect(view.drafts[0]?.pricePaise).toBe(500n * RUPEE);
      expect((await myProduct(pool, { ...as(s), productId: draftA })).current?.pricePaise).toBe(500n * RUPEE);
      const team = await myTeam(pool, as(s));
      expect(team.proposals).toHaveLength(1);
      expect(team.proposals[0]).toMatchObject({
        proposalId: proposed.proposalId,
        currentPricePaise: 500n * RUPEE,
        proposedPricePaise: 750n * RUPEE,
        workerHandle: handles.get(w1.userId),
      });
    });

    it("US-45: a new proposal supersedes the old one; the worker can withdraw; a price must be whole rupees in range", async () => {
      const second = await proposePrice(pool, { ...as(w1), productId: draftA, pricePaise: 800n * RUPEE });
      expect((await myTeam(pool, as(s))).proposals.map((p) => p.proposalId)).toEqual([second.proposalId]);
      for (const bad of [150n, 5_000n, 100n * RUPEE - 100n, 100_000_000_001n * 100n, 0n, -100n]) {
        expect(
          await codeOf(proposePrice(pool, { ...as(w1), productId: draftA, pricePaise: bad })),
          String(bad),
        ).toBe("VALIDATION_FAILED");
      }
      await withdrawProposal(pool, { ...as(w1), proposalId: second.proposalId });
      expect((await myTeam(pool, as(s))).proposals).toEqual([]);
      expect(await codeOf(withdrawProposal(pool, { ...as(w1), proposalId: second.proposalId }))).toBe(
        "NOT_FOUND",
      );
    });

    it("US-45: a worker cannot propose on a draft that is not assigned to them, on another company's draft or on a live listing", async () => {
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: draftB, pricePaise: 600n * RUPEE })),
      ).toBe("NOT_FOUND");
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: live.id, pricePaise: 600n * RUPEE })),
      ).toBe("NOT_FOUND");
      const theirs = await draft(other);
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: theirs, pricePaise: 600n * RUPEE })),
      ).toBe("NOT_FOUND");
      expect(
        await codeOf(proposePrice(pool, { ...as(stranger), productId: draftA, pricePaise: 600n * RUPEE })),
      ).toBe("NOT_FOUND");
      expect(
        await codeOf(proposePrice(pool, { ...as(s), productId: draftA, pricePaise: 600n * RUPEE })),
      ).toBe("NOT_FOUND");
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: uuidv7(), pricePaise: 600n * RUPEE })),
      ).toBe("NOT_FOUND");
      // the same answer for a draft that exists elsewhere and one that does not exist
      const live1 = (await myProduct(pool, { ...as(s), productId: live.id })).live?.pricePaise;
      expect(live1).toBe(live.pricePaise);
    });

    it("US-45: the owner approves a proposal and only then the draft's price changes (audited); a rejected one changes nothing", async () => {
      const p1 = await proposePrice(pool, { ...as(w1), productId: draftA, pricePaise: 900n * RUPEE });
      // a worker cannot decide a proposal, nor can a stranger or another company's owner
      for (const who of [w1, stranger]) {
        expect(["COMPANY_FEE_REQUIRED", "CREATOR_LOCKED"]).toContain(
          await codeOf(decideProposal(pool, { ...as(who), proposalId: p1.proposalId, approve: true })),
        );
      }
      expect(
        await codeOf(decideProposal(pool, { ...as(other), proposalId: p1.proposalId, approve: true })),
      ).toBe("NOT_FOUND");
      expect((await myProduct(pool, { ...as(s), productId: draftA })).current?.pricePaise).toBe(500n * RUPEE);
      expect(
        await decideProposal(pool, { ...as(s), proposalId: p1.proposalId, approve: false }),
      ).toMatchObject({ state: "REJECTED" });
      expect((await myProduct(pool, { ...as(s), productId: draftA })).current?.pricePaise).toBe(500n * RUPEE);
      expect((await workerDrafts(pool, as(w1))).drafts[0]?.lastDecision).toMatchObject({
        state: "REJECTED",
        pricePaise: 900n * RUPEE,
      });
      expect(await codeOf(decideProposal(pool, { ...as(s), proposalId: p1.proposalId, approve: true }))).toBe(
        "CONFLICT",
      );
      const p2 = await proposePrice(pool, { ...as(w1), productId: draftA, pricePaise: 950n * RUPEE });
      expect(
        await decideProposal(pool, { ...as(s), proposalId: p2.proposalId, approve: true }),
      ).toMatchObject({ state: "APPROVED", pricePaise: 950n * RUPEE });
      expect((await myProduct(pool, { ...as(s), productId: draftA })).current?.pricePaise).toBe(950n * RUPEE);
      const audit = (await myTeam(pool, as(s))).audit;
      expect(audit.find((a) => a.action === "PRICE_APPROVED")).toMatchObject({
        pricePaise: 950n * RUPEE,
        memberHandle: handles.get(w1.userId),
        byOwner: true,
      });
      expect(audit.find((a) => a.action === "PRICE_REJECTED")).toBeDefined();
      expect(audit.find((a) => a.action === "PRICE_PROPOSED")?.byOwner).toBe(false);
    });

    it("US-45: a worker can never change a live price: once the draft is submitted and published it is the owner's alone", async () => {
      const draftC = await draft(s, { quantity: 3 });
      await assignDraft(pool, { ...as(s), productId: draftC, memberId: memberW1 });
      const pending = await proposePrice(pool, { ...as(w1), productId: draftC, pricePaise: 650n * RUPEE });
      await submitProduct(pool, { ...as(s), productId: draftC });
      // the draft is no longer a draft: the worker cannot propose; the proposal cannot be applied
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: draftC, pricePaise: 700n * RUPEE })),
      ).toBe("NOT_EDITABLE");
      expect((await workerDrafts(pool, as(w1))).drafts.map((d) => d.productId)).not.toContain(draftC);
      expect(
        await decideProposal(pool, { ...as(s), proposalId: pending.proposalId, approve: true }),
      ).toMatchObject({ state: "SUPERSEDED" });
      expect((await myProduct(pool, { ...as(s), productId: draftC })).current?.pricePaise).toBe(500n * RUPEE);
      // and a live listing's price by the worker's own command route is refused
      expect(
        await codeOf(setProductPrice(pool, { ...as(w1), productId: live.id, pricePaise: 1n * RUPEE * 100n })),
      ).not.toBe("ok");
      expect((await myProduct(pool, { ...as(s), productId: live.id })).live?.pricePaise).toBe(
        live.pricePaise,
      );
    });

    it("US-45: reassigning or taking a draft back ends the old assignment and withdraws its proposal; only unpublished drafts of the company can be assigned", async () => {
      const w2id = await join(s, w2);
      const draftD = await draft(s);
      await assignDraft(pool, { ...as(s), productId: draftD, memberId: memberW1 });
      await proposePrice(pool, { ...as(w1), productId: draftD, pricePaise: 700n * RUPEE });
      await assignDraft(pool, { ...as(s), productId: draftD, memberId: w2id });
      expect((await workerDrafts(pool, as(w1))).drafts.map((d) => d.productId)).not.toContain(draftD);
      expect((await workerDrafts(pool, as(w2))).drafts.map((d) => d.productId)).toEqual([draftD]);
      expect((await myTeam(pool, as(s))).proposals.filter((p) => p.productId === draftD)).toEqual([]);
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: draftD, pricePaise: 700n * RUPEE })),
      ).toBe("NOT_FOUND");
      await assignDraft(pool, { ...as(s), productId: draftD, memberId: null });
      expect((await workerDrafts(pool, as(w2))).drafts).toEqual([]);
      // a live listing, another company's draft and another company's worker are refused
      expect(await codeOf(assignDraft(pool, { ...as(s), productId: live.id, memberId: w2id }))).toBe(
        "NOT_EDITABLE",
      );
      expect(
        await codeOf(assignDraft(pool, { ...as(s), productId: await draft(other), memberId: w2id })),
      ).toBe("NOT_FOUND");
      expect(await codeOf(assignDraft(pool, { ...as(other), productId: draftD, memberId: w2id }))).toBe(
        "NOT_FOUND",
      );
      expect(await codeOf(assignDraft(pool, { ...as(w1), productId: draftD, memberId: w2id }))).not.toBe(
        "ok",
      );
      expect(
        await codeOf(assignDraft(pool, { ...as(stranger), productId: draftD, memberId: w2id })),
      ).not.toBe("ok");
      // the worker of company A cannot be assigned by B
      await removeWorker(pool, { ...as(s), memberId: w2id });
    });

    it("US-45: removing a worker ends their work and makes them an excluded former worker; they lose the worker view and cannot act", async () => {
      const draftE = await draft(s);
      await assignDraft(pool, { ...as(s), productId: draftE, memberId: memberW1 });
      const pending = await proposePrice(pool, { ...as(w1), productId: draftE, pricePaise: 640n * RUPEE });
      expect(await codeOf(removeWorker(pool, { ...as(other), memberId: memberW1 }))).toBe("NOT_FOUND");
      expect(await codeOf(removeWorker(pool, { ...as(w1), memberId: memberW1 }))).toBe(
        "COMPANY_FEE_REQUIRED",
      );
      await removeWorker(pool, { ...as(s), memberId: memberW1 });
      const team = await myTeam(pool, as(s));
      expect(team.members.map((m) => m.handle)).not.toContain(handles.get(w1.userId));
      expect(team.former.map((f) => ({ handle: f.handle, state: f.state }))).toContainEqual({
        handle: handles.get(w1.userId),
        state: "REMOVED",
      });
      expect(team.proposals.filter((p) => p.proposalId === pending.proposalId)).toEqual([]);
      expect(await codeOf(workerDrafts(pool, as(w1)))).toBe("NOT_FOUND");
      expect(
        await codeOf(proposePrice(pool, { ...as(w1), productId: draftE, pricePaise: 640n * RUPEE })),
      ).toBe("NOT_FOUND");
      expect(await codeOf(withdrawProposal(pool, { ...as(w1), proposalId: pending.proposalId }))).toBe(
        "NOT_FOUND",
      );
      expect(await codeOf(removeWorker(pool, { ...as(s), memberId: memberW1 }))).toBe("NOT_FOUND");
      expect((await myTeamInvitations(pool, as(w1))).membership).toBeNull();
      // the owner can invite them again: a new place, the same exclusion for the rules
      const again = await join(s, w1);
      expect(again).not.toBe(memberW1);
      await removeWorker(pool, { ...as(s), memberId: again });
    });

    it("US-45: a worker can leave; they become an excluded former worker too", async () => {
      const id = await join(s, w2);
      await leaveTeam(pool, as(w2));
      expect((await myTeam(pool, as(s))).former.map((f) => f.state)).toContain("LEFT");
      expect(await codeOf(workerDrafts(pool, as(w2)))).toBe("NOT_FOUND");
      expect(await codeOf(leaveTeam(pool, as(w2)))).toBe("NOT_FOUND");
      expect(await codeOf(removeWorker(pool, { ...as(s), memberId: id }))).toBe("NOT_FOUND");
    });
  });

  // ------------------------------------------------------------------ what a worker can never do
  describe("US-45: a worker (and a stranger, and another company's worker) can never ...", () => {
    let wk: TestUser; // a current worker of s
    let otherWk: TestUser; // a current worker of the other company
    let couponId = "";

    beforeAll(async () => {
      wk = await user(pool);
      otherWk = await user(pool);
      await withHandle(wk);
      await withHandle(otherWk);
      await join(s, wk);
      await join(other, otherWk);
      couponId = (await merchantCoupon(pool, shop(s), { percent: 10, publicCode: "TEAMCODE" })).id;
      const b = await user(pool);
      await payFor(pool, b, await checkout(pool, b, [live], standard(shop(s))));
      await plant(pool, (c) =>
        c.query("UPDATE core.order_group SET created_at = created_at - interval '1 day'"),
      );
    });

    const everyone = () =>
      [
        ["worker", wk],
        ["another company's worker", otherWk],
        ["stranger", stranger],
      ] as const;

    it("US-45: create a coupon, even directly with the company id; or pause or end one", async () => {
      for (const [name, who] of everyone()) {
        expect(
          await codeOf(
            createCoupon(pool, { ...as(who), coupon: { kind: "PERCENT", value: 10n, isPublic: false } }),
          ),
          name,
        ).toBe("COMPANY_FEE_REQUIRED");
        const direct = await asActor(pool, { role: "app_web", userId: who.userId }, (c) =>
          sqlState(
            c.query("SELECT core.create_coupon($1, 'PERCENT', 10, 0, NULL, NULL, NULL, false, NULL)", [
              s.companyId,
            ]),
          ),
        );
        expect(direct, `${name} direct`).toBe("DM001");
        const status = await asActor(pool, { role: "app_web", userId: who.userId }, (c) =>
          sqlState(c.query("SELECT core.set_coupon_status($1, 'ENDED')", [couponId])),
        );
        expect(status, `${name} status`).toBe("DM001");
      }
      const mine = await myCoupons(pool, as(s));
      expect(mine.items.find((i) => i.couponId === couponId)?.status).toBe("ACTIVE");
      // no coupon list of the company is readable by them
      for (const [name, who] of everyone()) {
        const l = await myCoupons(pool, as(who)).then(
          (r) => JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
          (e: { code?: string }) => e.code ?? "?",
        );
        expect(l, name).not.toContain("TEAMCODE");
      }
    });

    it("US-45: change shipping or the Zap hub", async () => {
      for (const [name, who] of everyone()) {
        expect(
          await codeOf(setProductShipping(pool, { ...as(who), productId: live.id, offersExpress: true })),
          name,
        ).not.toBe("ok");
        expect(
          await codeOf(setZapHub(pool, { ...as(who), warehouseId: s.warehouseId, enabled: true })),
          name,
        ).not.toBe("ok");
      }
      const inv = await myInventory(pool, as(s));
      expect(inv.warehouses.find((w) => w.id === s.warehouseId)?.zapHub).toBe(false);
    });

    it("US-45: change a live price or put it on sale", async () => {
      for (const [name, who] of everyone()) {
        expect(
          await codeOf(setProductPrice(pool, { ...as(who), productId: live.id, pricePaise: 100n * RUPEE })),
          name,
        ).not.toBe("ok");
        const sale = await asActor(pool, { role: "app_web", userId: who.userId }, (c) =>
          sqlState(c.query("SELECT core.product_set_sale_price($1, 10000, false)", [live.id])),
        );
        expect(sale, name).toBe("DM001");
      }
      expect((await myProduct(pool, { ...as(s), productId: live.id })).live?.pricePaise).toBe(
        live.pricePaise,
      );
    });

    it("US-45: see orders, finances, analytics or exports of the company", async () => {
      for (const [name, who] of everyone()) {
        for (const read of [
          () => mySellerOrders(pool, as(who)),
          () => myEarnings(pool, as(who)),
          () => mySellerAnalytics(pool, as(who)),
          () => myEarningsExport(pool, as(who)),
          () => myOrdersExport(pool, as(who)),
        ]) {
          expect(await codeOf(read()), name).toBe("COMPANY_FEE_REQUIRED");
        }
      }
      expect((await mySellerOrders(pool, as(s))).items.length).toBeGreaterThanOrEqual(0);
    });

    it("US-45: the generated sweep: every studio and team function either refuses them or answers with nothing of the company", async () => {
      const { rows } = await pool.query<{ f: string; args: string }>(
        `SELECT p.proname AS f, pg_get_function_identity_arguments(p.oid) AS args
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'core' AND has_function_privilege('app_web', p.oid, 'EXECUTE')
            AND (p.proname ~ '^(draft_|listing_|warehouse_|team_|worker_)' OR p.proname ~ '^product_(set|end|submit|revise|restock|retire|allocate|archive)' OR p.proname IN
                 ('my_products', 'my_product', 'my_seller_orders', 'my_seller_order', 'my_earnings', 'my_brand_progress',
                  'my_inventory', 'my_coupons', 'create_coupon', 'set_coupon_status', 'update_store', 'my_seller_analytics',
                  'my_earnings_export', 'my_orders_export', 'my_team', 'allocate_stock'))
          ORDER BY 1, 2`,
      );
      const names = rows.map((r) => r.f);
      // the sweep is not vacuous, and it sees the new functions
      for (const f of [
        "draft_update",
        "product_set_price",
        "product_set_shipping",
        "create_coupon",
        "my_earnings",
        "my_team",
        "team_invite",
        "worker_propose_price",
      ]) {
        expect(names, f).toContain(f);
      }
      // the functions a worker is meant to call (on their own work): everything else must refuse or be empty
      const WORKER_OWN = new Set([
        "worker_propose_price",
        "worker_withdraw_proposal",
        "worker_drafts",
        "team_respond",
        "team_leave",
      ]);
      const secrets = [s.handle, "Moon Lamps", live.id, draftA, draftB, "TEAMCODE"];
      const arg = (type: string): unknown => {
        if (/^uuid\[\]/.test(type)) return [live.id];
        if (/^uuid/.test(type)) return live.id;
        if (/^bigint/.test(type)) return "10000";
        if (/^integer|^int/.test(type)) return 1;
        if (/^boolean/.test(type)) return false;
        if (/^jsonb/.test(type)) return "{}";
        if (/^timestamp/.test(type)) return null;
        return "x";
      };
      const leaks: string[] = [];
      for (const r of rows) {
        if (WORKER_OWN.has(r.f)) continue;
        const types =
          r.args.length === 0
            ? []
            : r.args
                .split(", ")
                .map((a) => a.replace(/^[a-z_]+ /, "").replace(/^(IN|OUT|INOUT|VARIADIC) /, ""));
        const params = types.map(arg);
        const call = `SELECT core.${r.f}(${params.map((_p, i) => `$${i + 1}::${types[i]}`).join(", ")}) AS r`;
        for (const [name, who] of everyone()) {
          const out = await asActor(pool, { role: "app_web", userId: who.userId }, async (c) => {
            try {
              const res = await c.query(call, params);
              return `ok:${JSON.stringify(res.rows[0]?.r ?? null)}`;
            } catch (error) {
              return `error:${(error as { code?: string }).code}`;
            }
          });
          if (out.startsWith("error:")) continue; // refused: a code (DM001 and the like) or a SQL error
          for (const secret of secrets)
            if (out.includes(secret)) leaks.push(`${r.f} as ${name}: answers with ${secret}`);
          // a successful answer to a write-shaped function would also be a bug: none of them may succeed
          if (
            /^(draft_|listing_|product_|warehouse_|team_invite|team_remove|team_revoke|team_assign|team_decide|create_coupon|set_coupon|update_store)/.test(
              r.f,
            )
          ) {
            leaks.push(`${r.f} as ${name}: succeeded`);
          }
        }
      }
      expect(leaks).toEqual([]);
    });

    it("US-45: another company's worker, another worker of the same company and a stranger cannot propose on, withdraw from or see a worker's draft", async () => {
      const mine = await draft(s, { quantity: 2 });
      const member =
        (await myTeam(pool, as(s))).members.find((m) => m.handle === handles.get(wk.userId))?.memberId ?? "";
      await assignDraft(pool, { ...as(s), productId: mine, memberId: member });
      const proposal = await proposePrice(pool, { ...as(wk), productId: mine, pricePaise: 600n * RUPEE });
      const second = await user(pool);
      await withHandle(second);
      await join(s, second); // a second worker of the same company, with nothing assigned
      for (const [name, who] of [...everyone(), ["a second worker of the same company", second]] as const) {
        if (who === wk) continue;
        expect(
          await codeOf(proposePrice(pool, { ...as(who), productId: mine, pricePaise: 650n * RUPEE })),
          name,
        ).toBe("NOT_FOUND");
        expect(
          await codeOf(withdrawProposal(pool, { ...as(who), proposalId: proposal.proposalId })),
          name,
        ).toBe("NOT_FOUND");
      }
      for (const who of [otherWk, second]) {
        const seen = await workerDrafts(pool, as(who)).then(json, (e: { code?: string }) => e.code ?? "?");
        expect(seen, "their own view holds none of the draft").not.toContain(mine);
      }
      // the proposal is still pending and still theirs
      expect(
        (await workerDrafts(pool, as(wk))).drafts.find((d) => d.productId === mine)?.proposal?.proposalId,
      ).toBe(proposal.proposalId);
      // the owner of another company cannot assign, decide or remove across companies
      expect(await codeOf(assignDraft(pool, { ...as(other), productId: mine, memberId: member }))).toBe(
        "NOT_FOUND",
      );
      expect(
        await codeOf(decideProposal(pool, { ...as(other), proposalId: proposal.proposalId, approve: true })),
      ).toBe("NOT_FOUND");
      expect(await codeOf(removeWorker(pool, { ...as(other), memberId: member }))).toBe("NOT_FOUND");
      await withdrawProposal(pool, { ...as(wk), proposalId: proposal.proposalId });
    });

    it("US-45: removing a worker while they propose leaves a consistent state: no open assignment and no pending proposal remain for them", async () => {
      const racer = await user(pool);
      await withHandle(racer);
      const id = await join(s, racer);
      const mine = await draft(s, { quantity: 2 });
      await assignDraft(pool, { ...as(s), productId: mine, memberId: id });
      const results = await Promise.all([
        codeOf(removeWorker(pool, { ...as(s), memberId: id })),
        codeOf(proposePrice(pool, { ...as(racer), productId: mine, pricePaise: 610n * RUPEE })),
        codeOf(proposePrice(pool, { ...as(racer), productId: mine, pricePaise: 620n * RUPEE })),
      ]);
      expect(results[0]).toBe("ok");
      for (const r of results.slice(1)) expect(["ok", "NOT_FOUND"]).toContain(r);
      const { rows } = await pool.query<{ open: string; pending: string }>(
        `SELECT (SELECT count(*) FROM core.draft_assignment WHERE member_id = $1 AND ended_at IS NULL) AS open,
                (SELECT count(*) FROM core.price_proposal WHERE member_id = $1 AND state = 'PENDING') AS pending`,
        [id],
      );
      expect(rows[0]).toEqual({ open: "0", pending: "0" });
    });

    it("US-45: spend: a worker's wallet is theirs; no company command spends for them, and the ledger still reconciles", async () => {
      expect(await reconcile(pool)).toEqual(CLEAN);
      // the worker's own purchases from OTHER companies work as for any player
      const buy = asFixture(await publishListing(pool, other, { quantity: 3 }));
      const receipt = await payFor(pool, wk, await checkout(pool, wk, [buy], standard(shop(other))));
      expect(receipt.orderGroupId).toBeTruthy();
      expect(await reconcile(pool)).toEqual(CLEAN);
    });
  });

  // ------------------------------------------------------------------ relationship rules
  describe("US-41: the owner, current workers and excluded former workers cannot buy or redeem their own company's", () => {
    let current: TestUser;
    let former: TestUser;
    let invitee: TestUser;
    let product: ReturnType<typeof asFixture>;
    let coupon: { id: string; code: string };

    beforeAll(async () => {
      current = await user(pool);
      former = await user(pool);
      invitee = await user(pool);
      for (const u of [current, former, invitee]) await withHandle(u);
      product = asFixture(await publishListing(pool, s, { quantity: 20 }));
      coupon = await merchantCoupon(pool, shop(s), {
        percent: 10,
        publicCode: `PARTY${letters(4).toUpperCase()}`,
      });
      const m = await join(s, former);
      await removeWorker(pool, { ...as(s), memberId: m });
      await join(s, current);
    });

    it("US-41: a current worker cannot add the company's product to the cart, quote it or redeem its coupon", async () => {
      expect(await codeOf(cartAdd(pool, { ...as(current), productId: product.id }))).toBe("SELF_PURCHASE");
      expect(await codeOf(checkout(pool, current, [product], standard(shop(s))))).toBe("SELF_PURCHASE");
      // with the company's coupon on the company's product, the coupon is refused first
      expect(await codeOf(checkout(pool, current, [product], standard(shop(s)), coupon.code))).toBe(
        "COUPON_NOT_APPLICABLE",
      );
      // the coupon rule itself, as the quote and the pay ask it (owners: company -> owner)
      const asked = async (who: TestUser) =>
        (
          await pool.query<{ p: string[] | null }>(
            "SELECT core.coupon_problem($1, $2, jsonb_build_object($3::text, $4::text)) AS p",
            [coupon.id, who.userId, s.companyId, s.u.userId],
          )
        ).rows[0]?.p?.[0] ?? null;
      expect(await asked(current)).toBe("COUPON_NOT_APPLICABLE");
      expect(await asked(stranger)).toBeNull();
    });

    it("US-41: an excluded former worker is still a party: no cart, no quote, no coupon", async () => {
      expect(await codeOf(cartAdd(pool, { ...as(former), productId: product.id }))).toBe("SELF_PURCHASE");
      expect(await codeOf(checkout(pool, former, [product], standard(shop(s))))).toBe("SELF_PURCHASE");
      expect(await codeOf(checkout(pool, former, [product], standard(shop(s)), coupon.code))).toBe(
        "COUPON_NOT_APPLICABLE",
      );
      const { rows } = await pool.query<{ p: string[] | null }>(
        "SELECT core.coupon_problem($1, $2, jsonb_build_object($3::text, $4::text)) AS p",
        [coupon.id, former.userId, s.companyId, s.u.userId],
      );
      expect(rows[0]?.p?.[0]).toBe("COUPON_NOT_APPLICABLE");
    });

    it("US-41: the owner still cannot; a stranger and a person who only holds an invitation still can", async () => {
      expect(await codeOf(cartAdd(pool, { ...as(s), productId: product.id }))).toBe("SELF_PURCHASE");
      expect(await codeOf(checkout(pool, s.u, [product], standard(shop(s))))).toBe("SELF_PURCHASE");
      expect(await codeOf(checkout(pool, s.u, [product], standard(shop(s)), coupon.code))).toBe(
        "COUPON_NOT_APPLICABLE",
      );
      await inviteWorker(pool, { ...as(s), handle: handles.get(invitee.userId) ?? "" });
      const receipt = await payFor(
        pool,
        invitee,
        await checkout(pool, invitee, [product], standard(shop(s)), coupon.code),
      );
      expect(receipt).toBeTruthy();
      const p2 = asFixture(await publishListing(pool, s, { quantity: 2 }));
      const buyer = await user(pool);
      expect(
        await payFor(pool, buyer, await checkout(pool, buyer, [p2], standard(shop(s)), coupon.code)),
      ).toBeTruthy();
    });

    it("US-41: a worker who accepts between the quote and the pay cannot complete the purchase or the redemption (the structural backstops)", async () => {
      const racer = await user(pool);
      await withHandle(racer);
      const p3 = asFixture(await publishListing(pool, s, { quantity: 4 }));
      const plain = await checkout(pool, racer, [p3], standard(shop(s)));
      const withCoupon = await checkout(pool, racer, [p3], standard(shop(s)), coupon.code);
      const inv = await inviteWorker(pool, { ...as(s), handle: handles.get(racer.userId) ?? "" });
      await respondToInvitation(pool, { ...as(racer), inviteId: inv.memberId, accept: true });
      expect(await codeOf(payFor(pool, racer, plain))).toBe("SELF_PURCHASE");
      expect(await codeOf(payFor(pool, racer, withCoupon))).toBe("COUPON_NOT_APPLICABLE");
      // even with the pay function's own checks out of the way, the rows are refused
      const direct = await pool
        .query(
          `INSERT INTO core.coupon_redemption (coupon_id, user_id, order_group_id, discount_paise) VALUES ($1, $2, $3, 0)`,
          [coupon.id, racer.userId, uuidv7()],
        )
        .then(
          () => "no error",
          (e: { code?: string }) => e.code ?? "?",
        );
      expect(direct).toBe("DM001");
      expect(await reconcile(pool)).toEqual(CLEAN);
      await removeWorker(pool, { ...as(s), memberId: inv.memberId });
    });

    it("US-41: a worker cannot review the company's product, nor report it, nor count towards its brand buyers; the party list names owner, workers and former workers", async () => {
      const { rows } = await pool.query<{ ids: string[] }>("SELECT core.company_party_ids($1) AS ids", [
        s.companyId,
      ]);
      const ids = rows[0]?.ids ?? [];
      expect(ids).toEqual(expect.arrayContaining([s.u.userId, current.userId, former.userId]));
      expect(ids).not.toContain(invitee.userId);
      expect(ids).not.toContain(stranger.userId);
      for (const who of [current, former, s.u]) {
        const { rows: r } = await pool.query<{ why: string | null }>(
          "SELECT core.review_ineligibility($1, $2) AS why",
          [who.userId, product.id],
        );
        expect(r[0]?.why, who.userId).toBe("SELLER");
      }
      expect(
        await codeOf(
          createReport(pool, {
            ...as(current),
            targetType: "PRODUCT",
            targetId: product.id,
            reason: "OTHER",
          }),
        ),
      ).not.toBe("ok");
      expect(
        await codeOf(
          createReport(pool, { ...as(former), targetType: "PRODUCT", targetId: product.id, reason: "OTHER" }),
        ),
      ).not.toBe("ok");
    });

    it("US-41: a person cannot be invited once they own a company, and a worker cannot register one", async () => {
      expect(await codeOf(inviteWorker(pool, { ...as(s), handle: handles.get(other.u.userId) ?? "" }))).toBe(
        "NOT_FOUND",
      );
    });
  });

  it("US-45: the ledger still reconciles after the whole team journey", async () => {
    expect(await reconcile(pool)).toEqual(CLEAN);
  });
});

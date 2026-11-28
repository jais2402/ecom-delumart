import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as me from "../src/app/api/v1/me/route";
import * as respond from "../src/app/api/v1/me/team/invitations/[id]/route";
import * as leave from "../src/app/api/v1/me/team/leave/route";
import * as meTeam from "../src/app/api/v1/me/team/route";
import * as profile from "../src/app/api/v1/profile/route";
import * as assignment from "../src/app/api/v1/studio/products/[id]/assignment/route";
import * as studioProduct from "../src/app/api/v1/studio/products/[id]/route";
import * as studioProducts from "../src/app/api/v1/studio/products/route";
import * as invitation from "../src/app/api/v1/studio/team/invitations/[id]/route";
import * as invitations from "../src/app/api/v1/studio/team/invitations/route";
import * as member from "../src/app/api/v1/studio/team/members/[id]/route";
import * as proposals from "../src/app/api/v1/studio/team/proposals/[id]/route";
import * as team from "../src/app/api/v1/studio/team/route";
import * as propose from "../src/app/api/v1/workspace/drafts/[id]/proposal/route";
import * as workerDrafts from "../src/app/api/v1/workspace/drafts/route";
import * as withdraw from "../src/app/api/v1/workspace/proposals/[id]/route";
import { startTestApp, type TestApp } from "./helpers/app";
import { arr, Browser, type CallResult, str } from "./helpers/browser";
import { player, R } from "./helpers/flows";
import { draftBody, publishedListing, type Seller, seller, userIdOf } from "./helpers/studio";

/** The shop team through the routes (migrations 0121, 0122; decisions.md #24): US-45, US-41. */
let app: TestApp;
let owner: Seller;
let stranger: Browser;
let listingId = "";

beforeAll(async () => {
  app = await startTestApp({ env: { RATE_LIMIT_MULTIPLIER: "20" } });
  owner = await seller(app);
  stranger = (await player({ pin: false })).b;
  listingId = await publishedListing(owner.b, { quantity: 5 });
}, 180_000);
afterAll(async () => {
  await app.stop();
});

const p = (id: string) => ({ params: { id } });
const expectPrivate = (res: CallResult) => expect(res.headers.get("cache-control")).toBe("private, no-store");
const handleOf = async (b: Browser): Promise<string> => {
  // the username chosen at onboarding (it cannot be changed afterwards); an empty update reads it
  const res = await b.call(profile.POST, "POST", "/api/v1/profile", { body: {} });
  expect(res.status).toBe(200);
  const handle = (res.json as { handle: string | null }).handle;
  expect(handle).toBeTruthy();
  return handle ?? "";
};

const getTeam = (b: Browser) => b.call(team.GET, "GET", "/api/v1/studio/team");
const invite = (b: Browser, handle: string) =>
  b.call(invitations.POST, "POST", "/api/v1/studio/team/invitations", { body: { handle } });
const myInvites = (b: Browser) => b.call(meTeam.GET, "GET", "/api/v1/me/team");
const answer = (b: Browser, id: string, accept: boolean) =>
  b.call(respond.POST, "POST", `/api/v1/me/team/invitations/${id}`, { ...p(id), body: { accept } });
const workspace = (b: Browser) => b.call(workerDrafts.GET, "GET", "/api/v1/workspace/drafts");
const proposeCall = (b: Browser, id: string, priceRupees: number) =>
  b.call(propose.PUT, "PUT", `/api/v1/workspace/drafts/${id}/proposal`, { ...p(id), body: { priceRupees } });
const decide = (b: Browser, id: string, approve: boolean) =>
  b.call(proposals.POST, "POST", `/api/v1/studio/team/proposals/${id}`, { ...p(id), body: { approve } });
const assign = (b: Browser, id: string, memberId: string | null) =>
  b.call(assignment.PUT, "PUT", `/api/v1/studio/products/${id}/assignment`, { ...p(id), body: { memberId } });
const b2 = (b: Browser, id: string) =>
  b.call(invitation.DELETE, "DELETE", `/api/v1/studio/team/invitations/${id}`, p(id));
const removeMember = (b: Browser, id: string) =>
  b.call(member.DELETE, "DELETE", `/api/v1/studio/team/members/${id}`, p(id));

describe("access guards", () => {
  const id = randomUUID();
  const routes: [string, (b: Browser) => Promise<CallResult>][] = [
    ["GET studio/team", (b) => getTeam(b)],
    ["POST studio/team/invitations", (b) => invite(b, "someone")],
    [
      "DELETE studio/team/invitations/:id",
      (b) => b.call(invitation.DELETE, "DELETE", `/api/v1/studio/team/invitations/${id}`, p(id)),
    ],
    ["DELETE studio/team/members/:id", (b) => removeMember(b, id)],
    ["POST studio/team/proposals/:id", (b) => decide(b, id, true)],
    ["PUT studio/products/:id/assignment", (b) => assign(b, id, null)],
    ["GET me/team", (b) => myInvites(b)],
    ["POST me/team/invitations/:id", (b) => answer(b, id, true)],
    ["POST me/team/leave", (b) => b.call(leave.POST, "POST", "/api/v1/me/team/leave")],
    ["GET workspace/drafts", (b) => workspace(b)],
    ["PUT workspace/drafts/:id/proposal", (b) => proposeCall(b, id, 500)],
    [
      "DELETE workspace/proposals/:id",
      (b) => b.call(withdraw.DELETE, "DELETE", `/api/v1/workspace/proposals/${id}`, p(id)),
    ],
  ];

  it("401 AUTH_REQUIRED without a sign-in session, private and no-store", async () => {
    const b = new Browser();
    b.csrfToken = str((await b.call(R.csrf.GET, "GET", "/api/v1/auth/csrf")).json.csrfToken);
    for (const [name, call] of routes) {
      const res = await call(b);
      expect(res.status, name).toBe(401);
      expect(res.json.error?.code, name).toBe("AUTH_REQUIRED");
      expectPrivate(res);
    }
  });

  it("CSRF guards every write: no token is 403", async () => {
    for (const [name, call] of routes.filter(([n]) => !n.startsWith("GET"))) {
      const token = stranger.csrfToken;
      stranger.csrfToken = null;
      const res = await call(stranger);
      stranger.csrfToken = token;
      expect(res.status, name).toBe(403);
    }
  });

  it("a signed-in player who is not a company owner has no Team page (403) and no workspace (404)", async () => {
    const res = await getTeam(stranger);
    expect(res.status).toBe(403);
    expect(res.json.error?.code).toBe("COMPANY_FEE_REQUIRED");
    expect((await invite(stranger, "someone")).status).toBe(403);
    expect((await workspace(stranger)).status).toBe(404);
    expect((await myInvites(stranger)).status).toBe(200);
    expect((await myInvites(stranger)).json.invitations).toEqual([]);
  });

  it("a malformed path id is 404 and an unknown body field is refused", async () => {
    expect((await removeMember(owner.b, "not-a-uuid")).status).toBe(404);
    const res = await owner.b.call(invitations.POST, "POST", "/api/v1/studio/team/invitations", {
      body: { handle: "abc", email: "x@y.example" },
    });
    expect(res.status).toBe(400);
  });
});

describe("US-45: invite, accept, propose, approve, remove through the routes", () => {
  it("the whole journey, with no person's contact data or id anywhere", async () => {
    const worker = (await player({ pin: false })).b;
    const handle = await handleOf(worker);
    const workerId = await userIdOf(app, worker);
    const ownerId = await userIdOf(app, owner.b);

    // the owner invites by public handle: the invitee sees it in their account, nobody else does
    const made = await invite(owner.b, handle);
    expect(made.status).toBe(201);
    expectPrivate(made);
    const inviteId = str(made.json.id);
    expect(arr((await myInvites(worker)).json.invitations).map((i) => str(i.inviteId))).toEqual([inviteId]);
    expect(arr((await myInvites(stranger)).json.invitations)).toEqual([]);
    expect((await answer(stranger, inviteId, true)).status).toBe(404);
    // anyone who cannot be invited is the same 404
    const unknown = await invite(owner.b, "nobody-by-that-name");
    const self = await invite(owner.b, `wk-${"q".repeat(8)}`);
    // the same answer for a handle that cannot be invited as for one that can (decisions.md #24)
    expect([unknown.status, self.status, made.status]).toEqual([201, 201, 201]);
    expect(Object.keys(unknown.json).sort()).toEqual(Object.keys(made.json).sort());
    for (const silent of [unknown, self]) {
      expect((await b2(owner.b, str(silent.json.id))).status).toBe(200);
    }

    const accepted = await answer(worker, inviteId, true);
    expect(accepted.status).toBe(200);
    expect(accepted.json.state).toBe("ACTIVE");
    const t = await getTeam(owner.b);
    expect(arr(t.json.members).map((m) => m.handle)).toEqual([handle]);
    const memberId = str(arr(t.json.members)[0]?.memberId);

    // the owner makes a draft and assigns it; the worker sees only that
    const created = await owner.b.call(studioProducts.POST, "POST", "/api/v1/studio/products", {
      body: draftBody({ name: "Assigned Storm", priceRupees: 1_000 }),
    });
    expect(created.status).toBe(201);
    const draftId = str(created.json.product?.id);
    const other = await owner.b.call(studioProducts.POST, "POST", "/api/v1/studio/products", {
      body: draftBody({ name: "Unassigned Storm" }),
    });
    const otherId = str(other.json.product?.id);
    expect((await assign(owner.b, draftId, memberId)).status).toBe(200);
    const view = await workspace(worker);
    expect(view.status).toBe(200);
    expectPrivate(view);
    expect(arr(view.json.drafts).map((d) => str(d.productId))).toEqual([draftId]);
    expect(view.text).not.toContain(otherId);
    expect(view.text).not.toContain(listingId);
    expect(arr(view.json.drafts)[0]).toMatchObject({ pricePaise: "100000" });

    // the worker proposes a price; a live listing's price and another draft are out of reach
    expect((await proposeCall(worker, otherId, 700)).status).toBe(404);
    expect((await proposeCall(worker, listingId, 700)).status).toBe(404);
    expect((await proposeCall(worker, draftId, 5)).status).toBe(422);
    const proposed = await proposeCall(worker, draftId, 800);
    expect(proposed.status).toBe(201);
    const proposalId = str(proposed.json.id);
    expect(arr((await getTeam(owner.b)).json.proposals).map((x) => str(x.proposedPricePaise))).toEqual([
      "80000",
    ]);
    // a worker cannot decide it
    expect((await decide(worker, proposalId, true)).status).toBe(403);
    const draftPrice = async () =>
      (await owner.b.call(studioProduct.GET, "GET", `/api/v1/studio/products/${draftId}`, p(draftId))).json
        .product?.current?.pricePaise;
    expect(String(await draftPrice())).toBe("100000");
    const approved = await decide(owner.b, proposalId, true);
    expect(approved.status).toBe(200);
    expect(approved.json.state).toBe("APPROVED");
    expect(String(await draftPrice())).toBe("80000");

    // removal: the worker loses the view; the owner sees an excluded former worker
    expect((await removeMember(owner.b, memberId)).status).toBe(200);
    expect((await workspace(worker)).status).toBe(404);
    const after = await getTeam(owner.b);
    expect(arr(after.json.former).map((f) => [f.handle, f.state])).toEqual([[handle, "REMOVED"]]);
    expect(arr(after.json.audit).map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "INVITED",
        "ACCEPTED",
        "DRAFT_ASSIGNED",
        "PRICE_PROPOSED",
        "PRICE_APPROVED",
        "REMOVED",
      ]),
    );

    // nothing the owner, the worker or the audit trail returned carries a user id, email or phone
    for (const text of [t.text, view.text, after.text, (await myInvites(worker)).text]) {
      expect(text).not.toContain(workerId);
      expect(text).not.toContain(ownerId);
      expect(text).not.toMatch(/"(email|phone)"|@example/);
    }
    for (const b of [owner.b, worker]) for (const seen of b.seen) expect(seen).not.toContain(workerId);
    expect(me.GET).toBeDefined();
  });

  it("a worker cannot reach the owner's studio reads or writes", async () => {
    const worker = (await player({ pin: false })).b;
    const handle = await handleOf(worker);
    const made = await invite(owner.b, handle);
    await answer(worker, str(made.json.id), true);
    for (const [name, res] of [
      ["team", await getTeam(worker)],
      ["invite", await invite(worker, "someone")],
    ] as const) {
      expect(res.status, name).toBe(403);
    }
    const orders = await worker.call(
      (await import("../src/app/api/v1/studio/orders/route")).GET,
      "GET",
      "/api/v1/studio/orders",
    );
    const earnings = await worker.call(
      (await import("../src/app/api/v1/studio/earnings/route")).GET,
      "GET",
      "/api/v1/studio/earnings",
    );
    const analytics = await worker.call(
      (await import("../src/app/api/v1/studio/analytics/route")).GET,
      "GET",
      "/api/v1/studio/analytics",
    );
    const coupons = await worker.call(
      (await import("../src/app/api/v1/studio/coupons/route")).POST,
      "POST",
      "/api/v1/studio/coupons",
      {
        body: { kind: "PERCENT", value: 10, isPublic: false },
      },
    );
    const price = await worker.call(
      (await import("../src/app/api/v1/studio/products/[id]/price/route")).POST,
      "POST",
      `/api/v1/studio/products/${listingId}/price`,
      {
        ...p(listingId),
        body: { priceRupees: 100 },
      },
    );
    const shipping = await worker.call(
      (await import("../src/app/api/v1/studio/products/[id]/shipping/route")).POST,
      "POST",
      `/api/v1/studio/products/${listingId}/shipping`,
      {
        ...p(listingId),
        body: { offersExpress: true },
      },
    );
    for (const [name, res] of Object.entries({ orders, earnings, analytics, coupons, price, shipping })) {
      expect(res.status, name).toBeGreaterThanOrEqual(400);
      expect(res.status, name).toBeLessThan(500);
    }
    // the live price is unchanged
    const live = await owner.b.call(
      studioProduct.GET,
      "GET",
      `/api/v1/studio/products/${listingId}`,
      p(listingId),
    );
    expect(String(live.json.product?.live?.pricePaise)).toBe("100000");
  });
});

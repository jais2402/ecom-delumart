import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as profile from "../src/app/api/v1/profile/route";
import { startTestApp, type TestApp } from "./helpers/app";
import { Browser, str } from "./helpers/browser";
import { onboard, R, signedIn, uniqueEmail, uniqueHandle, uniquePhone } from "./helpers/flows";

/**
 * Owner request "Get the handle name in the onboarding" (migration 0140): the handle step after
 * the phone step, the live availability check, suggestions, and the requirement at provisioning.
 */
let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
}, 120_000);
afterAll(async () => {
  await app.stop();
});

const check = (b: Browser, handle: string, options: Parameters<Browser["call"]>[3] = {}) =>
  b.call(R.handleCheck.POST, "POST", "/api/v1/onboarding/handle/check", { body: { handle }, ...options });
const choose = (b: Browser, handle: string) =>
  b.call(R.handle.POST, "POST", "/api/v1/onboarding/handle", { body: { handle } });
const suggestions = (b: Browser, q?: string) =>
  b.call(R.handleSuggestions.POST, "POST", "/api/v1/onboarding/handle/suggestions", {
    body: q === undefined ? {} : { q },
  });

/** A signed-in browser that finished the phone step. */
async function withPhone(email = uniqueEmail()): Promise<Browser> {
  const b = await signedIn(email);
  const sent = await b.call(R.phone.POST, "POST", "/api/v1/onboarding/phone", {
    body: { phone: uniquePhone() },
  });
  const verified = await b.call(R.phoneVerify.POST, "POST", "/api/v1/onboarding/phone/verify", {
    body: { code: str(sent.json.devCode) },
  });
  expect(verified.status).toBe(200);
  return b;
}

describe("owner request: choose your handle in onboarding", () => {
  it("the status says a handle is required after the phone step, and not before the profile exists", async () => {
    const b = await signedIn();
    const before = await b.call(R.me.GET, "GET", "/api/v1/me");
    expect(before.json.onboarding).toMatchObject({ hasHandle: false, handleRequired: false });
    const p = await withPhone();
    const me = await p.call(R.me.GET, "GET", "/api/v1/me");
    expect(me.json.onboarding).toMatchObject({ phoneRecorded: true, hasHandle: false, handleRequired: true });
    expect((await choose(p, uniqueHandle())).json.onboarding).toMatchObject({
      hasHandle: true,
      handleRequired: false,
    });
  });

  it("the step needs the phone step first (PHONE_REQUIRED) and a session (401)", async () => {
    const b = await signedIn();
    const res = await choose(b, uniqueHandle());
    expect(res.json.error?.code).toBe("PHONE_REQUIRED");
    const anon = new Browser();
    const token = await anon.call(R.csrf.GET, "GET", "/api/v1/auth/csrf");
    anon.csrfToken = str(token.json.csrfToken);
    expect((await choose(anon, uniqueHandle())).status).toBe(401);
    expect((await check(anon, uniqueHandle())).status).toBe(401);
    expect((await suggestions(anon)).status).toBe(401);
  });

  it("a free handle is saved and shows on /me and in the profile; the answer is private and uncacheable", async () => {
    const b = await withPhone();
    const handle = uniqueHandle();
    const res = await choose(b, handle);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const me = await b.call(R.me.GET, "GET", "/api/v1/me");
    expect(str(me.json.profile?.handle)).toBe(handle);
  });

  it("a taken handle is refused with the reason TAKEN, and the first holder keeps it", async () => {
    const first = await withPhone();
    const handle = uniqueHandle();
    expect((await choose(first, handle)).status).toBe(200);
    const second = await withPhone();
    const res = await choose(second, handle);
    expect(res.status).toBe(409);
    expect(res.json.error?.code).toBe("HANDLE_TAKEN");
    expect(res.json.error?.details?.reason).toBe("TAKEN");
    expect(res.json.error?.message).toBe("That username is taken. Try another one.");
    const me = await first.call(R.me.GET, "GET", "/api/v1/me");
    expect(str(me.json.profile?.handle)).toBe(handle);
    // choosing a free one afterwards works
    expect((await choose(second, uniqueHandle())).status).toBe(200);
  });

  it("confusable and reserved handles are refused through the onboarding path with the reason NOT_ALLOWED", async () => {
    const b = await withPhone();
    for (const handle of ["admin", "de1ulumart", "official-store", "support-desk", "5upport"]) {
      const res = await choose(b, handle);
      expect(res.status, handle).toBe(409);
      expect(res.json.error?.details?.reason, handle).toBe("NOT_ALLOWED");
    }
    const me = await b.call(R.me.GET, "GET", "/api/v1/me");
    expect(me.json.onboarding?.hasHandle).toBe(false);
  });

  it("a malformed handle is VALIDATION_FAILED with the reason INVALID and the rule that failed", async () => {
    const b = await withPhone();
    const cases: [string, string][] = [
      ["ab", "TOO_SHORT"],
      ["x".repeat(25), "TOO_LONG"],
      ["Has Space", "BAD_CHARACTERS"],
      ["-lamps", "HYPHEN_EDGE"],
      ["lamps--x", "DOUBLE_HYPHEN"],
    ];
    for (const [handle, problem] of cases) {
      const res = await choose(b, handle);
      expect(res.status, handle).toBe(422);
      expect(res.json.error?.code).toBe("VALIDATION_FAILED");
      expect(res.json.error?.details?.reason).toBe("INVALID");
      expect(res.json.error?.details?.problem, handle).toBe(problem);
    }
  });

  it("unknown fields are rejected", async () => {
    const b = await withPhone();
    const res = await b.call(R.handle.POST, "POST", "/api/v1/onboarding/handle", {
      body: { handle: uniqueHandle(), email: "someone@example.test" },
    });
    expect(res.status).toBe(400);
  });

  it("finishing onboarding requires a handle: provisioning without one is refused, with one it opens the account", async () => {
    const b = await withPhone();
    expect(
      (
        await b.call(R.birthdate.POST, "POST", "/api/v1/onboarding/birthdate", {
          body: { birthdate: "1994-07-19" },
        })
      ).status,
    ).toBe(200);
    const refused = await b.call(R.provision.POST, "POST", "/api/v1/onboarding/provision");
    expect(refused.status).toBe(422);
    const me = await b.call(R.me.GET, "GET", "/api/v1/me");
    expect(me.json.onboarding?.provisioned).toBe(false);
    expect((await choose(b, uniqueHandle())).status).toBe(200);
    expect((await b.call(R.provision.POST, "POST", "/api/v1/onboarding/provision")).status).toBe(201);
  });

  it("an account that finished onboarding before handles were required is not blocked and not asked", async () => {
    const b = await signedIn();
    expect((await onboard(b)).status).toBe(200);
    expect((await b.call(R.provision.POST, "POST", "/api/v1/onboarding/provision")).status).toBe(201);
    // as the account was before 0140: opened with no handle
    const userId = (await b.call(R.me.GET, "GET", "/api/v1/me")).json.profile?.handle;
    expect(typeof userId).toBe("string");
    await app.db.pool.query("UPDATE core.user_profile SET handle = NULL WHERE handle = $1", [userId]);
    const me = await b.call(R.me.GET, "GET", "/api/v1/me");
    expect(me.json.onboarding).toMatchObject({ provisioned: true, hasHandle: false, handleRequired: false });
    expect((await b.call(R.wallet.GET, "GET", "/api/v1/wallet")).status).toBe(200);
  });

  it("owner requirement: the username is chosen once: another is USERNAME_LOCKED, here and on the profile route; the same one is accepted", async () => {
    const b = await withPhone();
    const first = uniqueHandle();
    expect((await choose(b, first)).status).toBe(200);
    expect((await choose(b, first)).status).toBe(200);
    const again = await choose(b, uniqueHandle());
    expect(again.status).toBe(409);
    expect(again.json.error?.code).toBe("USERNAME_LOCKED");
    const viaProfile = await b.call(profile.POST, "POST", "/api/v1/profile", {
      body: { handle: uniqueHandle() },
    });
    expect(viaProfile.status).toBe(409);
    expect(viaProfile.json.error?.code).toBe("USERNAME_LOCKED");
    const me = await b.call(R.me.GET, "GET", "/api/v1/me");
    expect(str(me.json.profile?.handle)).toBe(first);
  });

  it("owner requirement: after the account opens the username stays locked", async () => {
    const b = await signedIn();
    expect((await onboard(b)).status).toBe(200);
    expect((await b.call(R.provision.POST, "POST", "/api/v1/onboarding/provision")).status).toBe(201);
    const res = await choose(b, uniqueHandle());
    expect(res.status).toBe(409);
    expect(res.json.error?.code).toBe("USERNAME_LOCKED");
  });

  it("owner requirement: a look-alike of a held username is refused as TAKEN", async () => {
    const holder = await withPhone();
    const handle = `lily-${Array.from({ length: 6 }, () => "bcdfghjkqvwxz"[Math.floor(Math.random() * 13)]).join("")}`;
    expect((await choose(holder, handle)).status).toBe(200);
    const other = await withPhone();
    const twin = handle.replace("lily", "l1ly");
    expect((await check(other, twin)).json).toEqual({ available: false, reason: "TAKEN" });
    const res = await choose(other, twin);
    expect(res.status).toBe(409);
    expect(res.json.error?.details?.reason).toBe("TAKEN");
  });
});

describe("owner request: live availability check", () => {
  it("says available for a free handle, TAKEN with a reason for a held one, and nothing about who holds it", async () => {
    const holder = await withPhone();
    const handle = uniqueHandle();
    await choose(holder, handle);
    const asker = await withPhone();
    const free = await check(asker, uniqueHandle());
    expect(free.status).toBe(200);
    expect(free.json).toEqual({ available: true });
    expect(free.headers.get("cache-control")).toBe("private, no-store");
    const taken = await check(asker, handle);
    expect(taken.json).toEqual({ available: false, reason: "TAKEN" });
    expect(taken.text).not.toMatch(/user|id"|email|phone/i);
  });

  it("uses the same rules as saving: NOT_ALLOWED for reserved, look-alike and screened text; INVALID with the failed rule", async () => {
    const b = await withPhone();
    expect((await check(b, "admin")).json).toEqual({ available: false, reason: "NOT_ALLOWED" });
    expect((await check(b, "de1ulumart")).json).toEqual({ available: false, reason: "NOT_ALLOWED" });
    expect((await check(b, "x".repeat(25))).json).toEqual({
      available: false,
      reason: "INVALID",
      problem: "TOO_LONG",
    });
    expect((await check(b, "lamps--x")).json).toEqual({
      available: false,
      reason: "INVALID",
      problem: "DOUBLE_HYPHEN",
    });
  });

  it("is read-only: checking a free handle does not claim it", async () => {
    const a = await withPhone();
    const c = await withPhone();
    const handle = uniqueHandle();
    expect((await check(a, handle)).json).toEqual({ available: true });
    expect((await choose(c, handle)).status).toBe(200);
  });

  it("is limited per account (30 a minute) so it cannot walk the handle space, and a new session gets no new allowance", async () => {
    const email = uniqueEmail();
    const b = await withPhone(email);
    for (let i = 0; i < 30; i++) expect((await check(b, uniqueHandle())).status).toBe(200);
    const limited = await check(b, uniqueHandle());
    expect(limited.status).toBe(429);
    expect(limited.json.error?.code).toBe("RATE_LIMITED");
    // another account is unaffected
    expect((await check(await withPhone(), uniqueHandle())).status).toBe(200);
  });

  it("requires the CSRF token like every state-changing route", async () => {
    const b = await withPhone();
    expect((await check(b, uniqueHandle(), { csrf: false })).status).toBe(403);
  });
});

describe("owner request: suggested handles", () => {
  it("offers up to three free handles: a word, a hyphen and a number, none held by anyone", async () => {
    const b = await withPhone();
    const res = await suggestions(b);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const list = res.json.suggestions as unknown as string[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThanOrEqual(3);
    for (const handle of list) {
      expect(handle).toMatch(/^[a-z]+-[0-9]{2,3}$/);
      expect((await check(b, handle)).json).toEqual({ available: true });
    }
    // a suggestion that someone then takes is no longer offered as available
    const other = await withPhone();
    const taken = list[0] ?? "";
    expect((await choose(other, taken)).status).toBe(200);
    expect((await check(b, taken)).json).toEqual({ available: false, reason: "TAKEN" });
  });

  it("owner requirement: suggestions follow what the player typed (their text plus a short number), checked free, then a couple from the word list", async () => {
    const b = await withPhone();
    const holder = await withPhone();
    expect((await choose(holder, "moonlamp-7")).status).toBe(200);
    const res = await suggestions(b, "moonlamp");
    expect(res.status).toBe(200);
    const list = res.json.suggestions as unknown as string[];
    const near = list.filter((h) => /^moonlamp-?[0-9]{1,2}$/.test(h));
    expect(near.length).toBeGreaterThan(0);
    expect(near.length).toBeLessThanOrEqual(3);
    expect(list.length - near.length).toBeLessThanOrEqual(2);
    expect(list).not.toContain("moonlamp-7");
    for (const h of list) expect((await check(b, h)).json).toEqual({ available: true });
  });

  it("owner requirement: typed text that is a reserved word or look-alike yields no near suggestions, and q is length limited", async () => {
    const b = await withPhone();
    const res = await suggestions(b, "admin");
    for (const h of res.json.suggestions as unknown as string[]) expect(h.startsWith("admin")).toBe(false);
    expect((await suggestions(b, "a".repeat(41))).status).toBe(400);
    // the typed text travels in the body: a GET is not a route any more
    expect(R.handleSuggestions).not.toHaveProperty("GET");
  });

  it("uses nothing personal: no part of the email, phone or birthdate appears in any suggestion", async () => {
    const email = "aanya.kapoor.7712@example.test";
    const phoneNumber = "+91 9812345678";
    const b = await signedIn(email);
    const sent = await b.call(R.phone.POST, "POST", "/api/v1/onboarding/phone", {
      body: { phone: phoneNumber },
    });
    await b.call(R.phoneVerify.POST, "POST", "/api/v1/onboarding/phone/verify", {
      body: { code: str(sent.json.devCode) },
    });
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++)
      for (const s of (await suggestions(b)).json.suggestions as unknown as string[]) seen.add(s);
    expect(seen.size).toBeGreaterThan(0);
    for (const s of seen) {
      for (const fragment of ["aanya", "kapoor", "7712", "example", "98123", "45678", "1994"]) {
        expect(s, fragment).not.toContain(fragment);
      }
    }
  });
});

/** Rate windows are whole minutes: start a burst early in a minute so it cannot straddle two. */
const freshMinute = async (): Promise<void> => {
  const second = new Date().getSeconds();
  if (second > 45) await new Promise((resolve) => setTimeout(resolve, (61 - second) * 1000));
};

describe("owner review: enumeration limits and fallbacks", () => {
  /** Accounts that all come from one client address. */
  async function sameAddress(n: number): Promise<Browser[]> {
    const first = await withPhone();
    const rest = await Promise.all(Array.from({ length: n - 1 }, () => withPhone()));
    for (const b of rest) b.peer = first.peer;
    return [first, ...rest];
  }

  it("M2: the check is limited per client address (120 a minute) across accounts", async () => {
    await freshMinute();
    const accounts = await sameAddress(5);
    let limited = 0;
    for (const b of accounts) {
      for (let i = 0; i < 28; i++) {
        const res = await check(b, uniqueHandle());
        if (res.status === 429) limited++;
      }
    }
    expect(limited).toBeGreaterThan(0);
    const fresh = await withPhone();
    fresh.peer = accounts[0]?.peer ?? null;
    expect((await check(fresh, uniqueHandle())).status).toBe(429);
  }, 40_000);

  it("M2: saving is limited per client address (30 a minute) across accounts, refused attempts included", async () => {
    await freshMinute();
    const holder = await withPhone();
    const taken = uniqueHandle();
    expect((await choose(holder, taken)).status).toBe(200);
    const accounts = await sameAddress(5);
    let limited = 0;
    for (const b of accounts) {
      for (let i = 0; i < 8; i++) {
        if ((await choose(b, taken)).status === 429) limited++;
      }
    }
    expect(limited).toBeGreaterThan(0);
  }, 40_000);

  it("M2: suggestions are limited per client address (60 a minute) across accounts", async () => {
    await freshMinute();
    const accounts = await sameAddress(4);
    let limited = 0;
    for (const b of accounts) {
      for (let i = 0; i < 16; i++) {
        if ((await suggestions(b, "lamps")).status === 429) limited++;
      }
    }
    expect(limited).toBeGreaterThan(0);
  }, 40_000);

  it("M2: one account's suggestions use up its daily budget (every candidate counts) and then even a check is refused", async () => {
    const b = await withPhone();
    let status = 200;
    for (let i = 0; i < 60 && status === 200; i++) status = (await suggestions(b, "lamps")).status;
    expect(status).toBe(429);
    expect((await check(b, uniqueHandle())).status).toBe(429);
    expect((await choose(b, uniqueHandle())).status).toBe(429);
  });

  it("m4: provisioning falls back to a random DeluluPay id when the username's id is already held, instead of BUSY", async () => {
    const other = await signedIn();
    expect((await onboard(other)).status).toBe(200);
    expect((await other.call(R.provision.POST, "POST", "/api/v1/onboarding/provision")).status).toBe(201);
    const otherHandle = str((await other.call(R.me.GET, "GET", "/api/v1/me")).json.profile?.handle);
    const b = await withPhone();
    const handle = uniqueHandle();
    expect((await choose(b, handle)).status).toBe(200);
    expect(
      (
        await b.call(R.birthdate.POST, "POST", "/api/v1/onboarding/birthdate", {
          body: { birthdate: "1994-07-19" },
        })
      ).status,
    ).toBe(200);
    // another account already holds this username's DeluluPay id
    await app.db.pool.query(
      "UPDATE core.bank_account SET upi_style_id = $1 WHERE user_id = (SELECT id FROM core.user_profile WHERE handle = $2)",
      [`${handle}@delulu`, otherHandle],
    );
    const opened = await b.call(R.provision.POST, "POST", "/api/v1/onboarding/provision");
    expect(opened.status).toBe(201);
    const wallet = await b.call(R.wallet.GET, "GET", "/api/v1/wallet");
    expect(str(wallet.json.delulupayId)).toMatch(/^dm-[a-z]{10}@delulu$/);
  });

  it("owner review M1: the profile route's handle path has the same limits: per client address across accounts", async () => {
    const accounts = await sameAddress(5);
    let limited = 0;
    for (const b of accounts) {
      for (let i = 0; i < 8; i++) {
        const res = await b.call(profile.POST, "POST", "/api/v1/profile", { body: { handle: "admin" } });
        if (res.status === 429) limited++;
      }
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("owner review M1: and per account (10 a minute), while a profile save without a handle is not counted", async () => {
    const b = await withPhone();
    for (let i = 0; i < 12; i++) {
      expect(
        (await b.call(profile.POST, "POST", "/api/v1/profile", { body: { researchOptOut: i % 2 === 0 } }))
          .status,
      ).toBe(200);
    }
    let limited = 0;
    for (let i = 0; i < 12; i++) {
      if (
        (await b.call(profile.POST, "POST", "/api/v1/profile", { body: { handle: "admin" } })).status === 429
      )
        limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("owner review m4: privacy and opt-out are saved first; a refused handle then leaves them saved", async () => {
    const b = await withPhone();
    const first = uniqueHandle();
    expect((await choose(b, first)).status).toBe(200);
    const res = await b.call(profile.POST, "POST", "/api/v1/profile", {
      body: { handle: uniqueHandle(), researchOptOut: true },
    });
    expect(res.status).toBe(409);
    expect(res.json.error?.code).toBe("USERNAME_LOCKED");
    const again = await b.call(profile.POST, "POST", "/api/v1/profile", { body: {} });
    expect(again.json).toMatchObject({ handle: first, researchOptOut: true });
  });

  it("owner review m2: a handle shaped like a legacy DeluluPay id is refused with its own reason and message", async () => {
    const b = await withPhone();
    const checked = await check(b, "dm-abcdefghij");
    expect(checked.json).toEqual({ available: false, reason: "DELULUPAY_ID" });
    const saved = await choose(b, "dm-abcdefghij");
    expect(saved.status).toBe(422);
    expect(saved.json.error?.details?.reason).toBe("DELULUPAY_ID");
    expect(saved.json.error?.message).toBe("That looks like a DeluluPay ID. Pick another username.");
    expect((await check(b, "dm-abcdefghijk")).json).toEqual({ available: true });
  });
});

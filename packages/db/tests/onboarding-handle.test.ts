import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HANDLE_AGREEMENT_CASES } from "../../core/src/screening/handle-cases";
import { onboardingStatus, recordBirthdate, recordHandle, recordPhoneVerified } from "../src/onboarding";
import { filterAvailableHandles, handleAvailability, updateProfile } from "../src/profile";
import { provisionAccount as provisionAs } from "../src/provision";
import {
  clearUsername,
  countRows,
  createTestDatabase,
  provisionAccount,
  provisionInput,
  sessionFor,
  stateOf,
  type TestDatabase,
  type TestProvisionInput,
  uuidv7,
} from "./helpers";

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? "unknown",
  );

/** Letters that spell no protected or generic word in any fold. */
const safe = (n: number) => Array.from(randomBytes(n), (b) => "bcdfghjkqvwxz"[b % 13]).join("");
const fresh = () => `lamps-${safe(9)}`;

/**
 * Owner request "Get the handle name in the onboarding" (migration 0140, docs/decisions.md #25):
 * the handle step after the phone step, the read-only availability check, suggestions, the status
 * flags, the requirement at provisioning, and the earlier behaviour that must still hold.
 */
describe("onboarding handle step (owner request, migration 0140)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 10 });
    pool = db.pool;
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });

  /** A user the sign-in service knows with a live session; the phone step done on request. */
  async function signedIn(withPhone: boolean): Promise<{ input: TestProvisionInput; sid: string }> {
    const input = provisionInput();
    const sid = await sessionFor(pool, input.userId);
    if (withPhone) {
      await recordPhoneVerified(pool, {
        authSessionId: sid,
        phoneFingerprint: input.phoneFingerprint ?? randomBytes(32),
        emailFingerprint: input.emailFingerprint,
      });
    }
    return { input, sid };
  }
  const birth = (u: { input: TestProvisionInput; sid: string }) =>
    recordBirthdate(pool, { authSessionId: u.sid, birthdateEnc: u.input.birthdateEnc, isAdult: true });
  const open = (u: { input: TestProvisionInput; sid: string }) =>
    provisionAs(pool, {
      authSessionId: u.sid,
      emailFingerprint: u.input.emailFingerprint,
      phoneFingerprint: u.input.phoneFingerprint,
      cardNumbers: u.input.cardNumbers,
      alias: u.input.alias,
      upiStyleId: u.input.upiStyleId,
    });

  // ------------------------------------------------------------------ status
  it("owner request: the status gains hasHandle and handleRequired; a phone-verified account with no handle must choose one", async () => {
    const u = await signedIn(false);
    expect(await onboardingStatus(pool, { authSessionId: u.sid })).toMatchObject({
      hasProfile: false,
      hasHandle: false,
      handleRequired: false, // no profile yet: the phone step is first
    });
    await recordPhoneVerified(pool, {
      authSessionId: u.sid,
      phoneFingerprint: u.input.phoneFingerprint ?? randomBytes(32),
      emailFingerprint: u.input.emailFingerprint,
    });
    expect(await onboardingStatus(pool, { authSessionId: u.sid })).toMatchObject({
      hasProfile: true,
      phoneRecorded: true,
      hasHandle: false,
      handleRequired: true,
    });
    const h = fresh();
    expect(await recordHandle(pool, { authSessionId: u.sid, handle: h })).toMatchObject({
      hasHandle: true,
      handleRequired: false,
    });
    const { rows } = await pool.query("SELECT handle FROM core.user_profile WHERE id = $1", [u.input.userId]);
    expect(rows).toEqual([{ handle: h }]);
  });

  it("owner request: the step needs the phone step first (PHONE_REQUIRED) and a signed-in actor", async () => {
    const u = await signedIn(false);
    expect(await codeOf(recordHandle(pool, { authSessionId: u.sid, handle: fresh() }))).toBe(
      "PHONE_REQUIRED",
    );
    expect(await codeOf(recordHandle(pool, { authSessionId: uuidv7(), handle: fresh() }))).toMatch(
      /FORBIDDEN|AUTH_REQUIRED/,
    );
  });

  // ------------------------------------------------------------------ the step: uniqueness and refusals
  it("owner request: a taken handle is refused through the onboarding path, ignoring case; the first holder keeps it", async () => {
    const a = await signedIn(true);
    const b = await signedIn(true);
    const h = fresh();
    await recordHandle(pool, { authSessionId: a.sid, handle: h });
    expect(await codeOf(recordHandle(pool, { authSessionId: b.sid, handle: h }))).toBe("HANDLE_TAKEN");
    // the format is lower case only; a differently cased copy of a held handle is a different, invalid string
    expect(await codeOf(recordHandle(pool, { authSessionId: b.sid, handle: h.toUpperCase() }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await handleAvailability(pool, { authSessionId: b.sid, handle: h })).toBe("TAKEN");
    // the table itself only holds lower-case handles, so a case-insensitive clash cannot be built here
    expect(
      await stateOf(pool, "UPDATE core.user_profile SET handle = $2 WHERE id = $1", [
        b.input.userId,
        h.toUpperCase(),
      ]),
    ).toBe("23514");
    const { rows } = await pool.query("SELECT handle FROM core.user_profile WHERE id = $1", [a.input.userId]);
    expect(rows[0]).toEqual({ handle: h });
  });

  it("owner request: the same handle chosen by two people at once gives one winner and one HANDLE_TAKEN", async () => {
    const us = await Promise.all(Array.from({ length: 6 }, () => signedIn(true)));
    const h = fresh();
    const results = await Promise.all(
      us.map((u) => codeOf(recordHandle(pool, { authSessionId: u.sid, handle: h }))),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "HANDLE_TAKEN")).toHaveLength(5);
  });

  it("owner request: look-alikes and reserved names are refused through the onboarding path, on every row of the shared agreement table", async () => {
    const u = await signedIn(true);
    for (const c of HANDLE_AGREEMENT_CASES) {
      if (c.accepted) continue;
      expect(await codeOf(recordHandle(pool, { authSessionId: u.sid, handle: c.handle })), c.handle).toBe(
        /^[a-z0-9-]{3,24}$/.test(c.handle) && !/^-|-$|--/.test(c.handle)
          ? "HANDLE_TAKEN"
          : "VALIDATION_FAILED",
      );
    }
    expect((await onboardingStatus(pool, { authSessionId: u.sid })).hasHandle).toBe(false);
  });

  it.each([
    ["too short", "ab"],
    ["too long", "a".repeat(25)],
    ["upper case", "Lamps-abc"],
    ["a space", "lamps abc"],
    ["leading hyphen", "-lamps"],
    ["trailing hyphen", "lamps-"],
    ["double hyphen", "lamps--abc"],
    ["an at sign", "lamps@abc"],
    ["empty", ""],
  ])("owner request: a malformed handle (%s) is VALIDATION_FAILED and nothing is stored", async (_n, h) => {
    const u = await signedIn(true);
    expect(await codeOf(recordHandle(pool, { authSessionId: u.sid, handle: h }))).toBe("VALIDATION_FAILED");
    expect(await handleAvailability(pool, { authSessionId: u.sid, handle: h })).toBe("INVALID");
    expect((await onboardingStatus(pool, { authSessionId: u.sid })).hasHandle).toBe(false);
  });

  it("owner requirement: a username is chosen once: a different one is USERNAME_LOCKED, the same one again is a no-op, and the first stays", async () => {
    const a = await signedIn(true);
    const first = fresh();
    await recordHandle(pool, { authSessionId: a.sid, handle: first });
    expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: first }))).toBe("ok");
    expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: fresh() }))).toBe(
      "USERNAME_LOCKED",
    );
    expect(
      (await pool.query("SELECT handle FROM core.user_profile WHERE id = $1", [a.input.userId])).rows[0],
    ).toEqual({ handle: first });
    // the same after the account opens; the profile edit takes no handle at all (migration 0143)
    await birth(a);
    await open(a);
    expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: fresh() }))).toBe(
      "USERNAME_LOCKED",
    );
    expect(await codeOf(updateProfile(pool, { authSessionId: a.sid, researchOptOut: false }))).toBe("ok");
    expect(await codeOf(updateProfile(pool, { authSessionId: a.sid, researchOptOut: true }))).toBe("ok");
  });

  it("owner requirement: an account that has no username sets it once, then it is locked", async () => {
    const u = await provisionAccount(pool, provisionInput());
    await pool.query("UPDATE core.user_profile SET handle = NULL WHERE id = $1", [u.userId]);
    expect(await codeOf(recordHandle(pool, { authSessionId: u.authSessionId, handle: fresh() }))).toBe("ok");
    expect(await codeOf(recordHandle(pool, { authSessionId: u.authSessionId, handle: fresh() }))).toBe(
      "USERNAME_LOCKED",
    );
  });

  it("owner requirement: unique ignoring case and confusable-folded: a look-alike of a held username is TAKEN", async () => {
    const a = await signedIn(true);
    const b = await signedIn(true);
    const base = `lily-${safe(6)}`;
    await recordHandle(pool, { authSessionId: a.sid, handle: base });
    for (const twin of [
      base.replace("lily", "l1ly"), // 1 for i
      base.replace("lily", "iily"), // i for l
      base.replace("-", ""), // hyphen dropped
    ]) {
      expect(await handleAvailability(pool, { authSessionId: b.sid, handle: twin }), twin).toBe("TAKEN");
      expect(await codeOf(recordHandle(pool, { authSessionId: b.sid, handle: twin })), twin).toBe(
        "HANDLE_TAKEN",
      );
    }
    // rn reads as m
    const c = await signedIn(true);
    const d = await signedIn(true);
    const first = `mrnoon-${safe(6)}`;
    await recordHandle(pool, { authSessionId: c.sid, handle: first });
    expect(
      await handleAvailability(pool, { authSessionId: d.sid, handle: first.replace("mrnoon", "rnrnoon") }),
    ).not.toBe("AVAILABLE");
    expect(
      await handleAvailability(pool, { authSessionId: d.sid, handle: first.replace("mrnoon", "mmoon") }),
    ).toBe("TAKEN");
    // an unrelated handle is free
    expect(await handleAvailability(pool, { authSessionId: b.sid, handle: fresh() })).toBe("AVAILABLE");
  });

  it("owner requirement: two people choosing look-alike usernames at once get one winner", async () => {
    const us = await Promise.all(Array.from({ length: 4 }, () => signedIn(true)));
    const stem = safe(7);
    const spellings = [`pixel-${stem}`, `p1xel-${stem}`, `pixe1-${stem}`, `pixel${stem}`];
    const results = await Promise.all(
      us.map((u, i) => codeOf(recordHandle(pool, { authSessionId: u.sid, handle: spellings[i] ?? "" }))),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "HANDLE_TAKEN")).toHaveLength(3);
  });

  // ------------------------------------------------------------------ availability
  it("owner request: availability answers only AVAILABLE, INVALID, NOT_ALLOWED or TAKEN and agrees with core.update_profile", async () => {
    const holder = await signedIn(true);
    const asker = await signedIn(true);
    const taken = fresh();
    await recordHandle(pool, { authSessionId: holder.sid, handle: taken });
    const probes = [
      fresh(),
      taken,
      "admin",
      "de1ulumart",
      "official-store",
      "ab",
      "Mixed-Case",
      ...HANDLE_AGREEMENT_CASES.map((c) => c.handle),
    ];
    const seen = new Set<string>();
    // a fresh account for every probe batch keeps every probe inside the per-account limits
    let checker = asker;
    let used = 0;
    for (const h of probes) {
      if (used === 25) {
        checker = await signedIn(true);
        used = 0;
      }
      used += 1;
      const answer = await handleAvailability(pool, { authSessionId: checker.sid, handle: h });
      seen.add(answer);
      expect(["AVAILABLE", "INVALID", "NOT_ALLOWED", "TAKEN"]).toContain(answer);
      if (answer === "AVAILABLE") {
        // the step would accept it too (a well-formed handle that is available)
        const probe = await signedIn(true);
        expect(await codeOf(recordHandle(pool, { authSessionId: probe.sid, handle: h })), h).toBe("ok");
      } else if (answer === "NOT_ALLOWED" || answer === "TAKEN") {
        const probe = await signedIn(true);
        expect(await codeOf(recordHandle(pool, { authSessionId: probe.sid, handle: h })), h).toBe(
          "HANDLE_TAKEN",
        );
      }
    }
    expect([...seen].sort()).toEqual(["AVAILABLE", "INVALID", "NOT_ALLOWED", "TAKEN"]);
  });

  it("owner request: a handle the caller already holds is AVAILABLE to the caller and TAKEN to others", async () => {
    const a = await signedIn(true);
    const b = await signedIn(true);
    const h = fresh();
    await recordHandle(pool, { authSessionId: a.sid, handle: h });
    expect(await handleAvailability(pool, { authSessionId: a.sid, handle: h })).toBe("AVAILABLE");
    expect(await handleAvailability(pool, { authSessionId: b.sid, handle: h })).toBe("TAKEN");
  });

  it("owner request: the availability check is read-only (no row of any table changes) and reveals only the answer", async () => {
    const a = await signedIn(true);
    const before = await pool.query(
      "SELECT (SELECT count(*) FROM core.user_profile) AS p, (SELECT count(*) FROM ledger.journal) AS j, (SELECT count(*) FROM audit.audit_log) AS e",
    );
    await handleAvailability(pool, { authSessionId: a.sid, handle: fresh() });
    await handleAvailability(pool, { authSessionId: a.sid, handle: "admin" });
    const after = await pool.query(
      "SELECT (SELECT count(*) FROM core.user_profile) AS p, (SELECT count(*) FROM ledger.journal) AS j, (SELECT count(*) FROM audit.audit_log) AS e",
    );
    expect(after.rows).toEqual(before.rows);
    // the function returns one scalar text
    const { rows } = await pool.query(
      "SELECT pg_get_function_result('core.handle_availability(text)'::regprocedure) AS t",
    );
    expect(rows[0]).toEqual({ t: "text" });
  });

  it("owner request: the availability check is limited per account (per minute) and the limit is configuration with a default of 30", async () => {
    const a = await signedIn(true);
    const other = await signedIn(true);
    const answers: string[] = [];
    for (let i = 0; i < 31; i++) {
      answers.push(await codeOf(handleAvailability(pool, { authSessionId: a.sid, handle: fresh() })));
    }
    expect(answers.slice(0, 30).every((r) => r === "ok")).toBe(true);
    expect(answers[30]).toBe("RATE_LIMITED");
    // still blocked on the next call, and another account is unaffected
    expect(await codeOf(handleAvailability(pool, { authSessionId: a.sid, handle: fresh() }))).toBe(
      "RATE_LIMITED",
    );
    expect(await codeOf(handleAvailability(pool, { authSessionId: other.sid, handle: fresh() }))).toBe("ok");
  });

  it("owner request: the availability check is limited per account per day and refused without a session", async () => {
    const a = await signedIn(true);
    const day = Buffer.from(
      (
        await pool.query<{ s: Buffer }>(
          "SELECT sha256(convert_to('handle.check.day:' || $1::text, 'UTF8')) AS s",
          [a.input.userId],
        )
      ).rows[0]?.s ?? Buffer.alloc(0),
    );
    // the day counter already at its limit (600): the next call is refused whatever the minute counter says
    await pool.query(
      `INSERT INTO core.rate_counter (scope, subject, window_start, count)
       VALUES ('handle.check.day', $1, to_timestamp(floor(extract(epoch FROM clock_timestamp()) / 86400) * 86400), 600)`,
      [day],
    );
    expect(await codeOf(handleAvailability(pool, { authSessionId: a.sid, handle: fresh() }))).toBe(
      "RATE_LIMITED",
    );
    expect(await codeOf(handleAvailability(pool, { authSessionId: uuidv7(), handle: fresh() }))).toMatch(
      /FORBIDDEN|AUTH_REQUIRED/,
    );
  });

  it("owner request: the per-minute limit follows configuration, not a literal", async () => {
    const a = await signedIn(true);
    const cfg = await pool.query<{ id: number; values: Record<string, unknown> }>(
      "SELECT id, values FROM core.config_version ORDER BY id DESC LIMIT 1",
    );
    const row = cfg.rows[0];
    if (!row) throw new Error("no configuration version");
    try {
      await pool.query(
        "UPDATE core.config_version SET values = values || '{\"handle_checks_per_minute\": 2}'::jsonb WHERE id = $1",
        [row.id],
      );
      const r = [] as string[];
      for (let i = 0; i < 3; i++)
        r.push(await codeOf(handleAvailability(pool, { authSessionId: a.sid, handle: fresh() })));
      expect(r).toEqual(["ok", "ok", "RATE_LIMITED"]);
    } finally {
      await pool.query("UPDATE core.config_version SET values = $2::jsonb WHERE id = $1", [
        row.id,
        JSON.stringify(row.values),
      ]);
    }
  });

  // ------------------------------------------------------------------ suggestions
  it("owner request: the suggestion filter returns only available, well-formed candidates, in order, at most 12 per call", async () => {
    const holder = await signedIn(true);
    const asker = await signedIn(true);
    const taken = fresh();
    await recordHandle(pool, { authSessionId: holder.sid, handle: taken });
    const ok1 = fresh();
    const ok2 = fresh();
    const out = await filterAvailableHandles(pool, {
      authSessionId: asker.sid,
      candidates: [ok1, taken, "admin", "Bad Handle", ok2],
    });
    expect(out).toEqual([ok1, ok2]);
    expect(
      await codeOf(
        filterAvailableHandles(pool, {
          authSessionId: asker.sid,
          candidates: Array.from({ length: 13 }, fresh),
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(await codeOf(filterAvailableHandles(pool, { authSessionId: asker.sid, candidates: [] }))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("owner request: suggestion calls are limited per account per hour (configuration; default 120)", async () => {
    const a = await signedIn(true);
    const cfg = await pool.query<{ id: number; values: Record<string, unknown> }>(
      "SELECT id, values FROM core.config_version ORDER BY id DESC LIMIT 1",
    );
    const row = cfg.rows[0];
    if (!row) throw new Error("no configuration version");
    try {
      await pool.query(
        "UPDATE core.config_version SET values = values || '{\"handle_suggestion_calls_per_hour\": 3}'::jsonb WHERE id = $1",
        [row.id],
      );
      const answers: string[] = [];
      for (let i = 0; i < 4; i++) {
        answers.push(
          await codeOf(filterAvailableHandles(pool, { authSessionId: a.sid, candidates: [fresh()] })),
        );
      }
      expect(answers).toEqual(["ok", "ok", "ok", "RATE_LIMITED"]);
    } finally {
      await pool.query("UPDATE core.config_version SET values = $2::jsonb WHERE id = $1", [
        row.id,
        JSON.stringify(row.values),
      ]);
    }
  });

  it("owner request: nothing personal reaches the database through the check, the suggestions or the rate counters", async () => {
    const a = await signedIn(true);
    await handleAvailability(pool, { authSessionId: a.sid, handle: fresh() });
    await filterAvailableHandles(pool, { authSessionId: a.sid, candidates: [fresh()] });
    const { rows } = await pool.query<{ scope: string; subject: Buffer }>(
      "SELECT scope, subject FROM core.rate_counter WHERE scope LIKE 'handle.%'",
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.subject).toHaveLength(32); // a digest, never the user id or a handle
      expect(r.subject.toString("utf8")).not.toContain(a.input.userId);
    }
  });

  // ------------------------------------------------------------------ provisioning
  it("owner request: finishing onboarding requires a handle: provisioning without one is refused and creates nothing", async () => {
    const u = await signedIn(true);
    await birth(u);
    expect(await codeOf(open(u))).toBe("VALIDATION_FAILED");
    const none = await pool.query("SELECT count(*)::int AS n FROM ledger.ledger_account WHERE user_id = $1", [
      u.input.userId,
    ]);
    expect(none.rows[0]).toEqual({ n: 0 });
    expect((await onboardingStatus(pool, { authSessionId: u.sid })).provisioned).toBe(false);
    await recordHandle(pool, { authSessionId: u.sid, handle: fresh() });
    const opened = await open(u);
    expect(opened.created).toBe(true);
    expect(await onboardingStatus(pool, { authSessionId: u.sid })).toMatchObject({
      provisioned: true,
      hasHandle: true,
      handleRequired: false,
    });
  });

  it("owner request: the order of the earlier checks is unchanged (phone, then birthdate, then adult, then handle)", async () => {
    const noPhone = await signedIn(false);
    expect(await codeOf(open(noPhone))).toBe("PHONE_REQUIRED");
    const noBirth = await signedIn(true);
    await recordHandle(pool, { authSessionId: noBirth.sid, handle: fresh() });
    expect(await codeOf(open(noBirth))).toBe("VALIDATION_FAILED"); // record your birthdate first
    const minor = await signedIn(true);
    await recordBirthdate(pool, {
      authSessionId: minor.sid,
      birthdateEnc: minor.input.birthdateEnc,
      isAdult: false,
    }).catch(() => undefined);
    expect(await codeOf(open(minor))).toBe("UNDERAGE");
  });

  it("owner request: an account that finished onboarding before handles were required is not blocked, not prompted and not changed", async () => {
    // an account as 0075 left it: opened with no handle (made as the owner, the way the earlier code path did)
    const u = await signedIn(true);
    await birth(u);
    await pool.query("UPDATE core.user_profile SET handle = 'legacy-holder-x' WHERE id = $1", [
      u.input.userId,
    ]);
    await open(u);
    await pool.query("UPDATE core.user_profile SET handle = NULL WHERE id = $1", [u.input.userId]);
    const s = await onboardingStatus(pool, { authSessionId: u.sid });
    expect(s).toMatchObject({ provisioned: true, hasHandle: false, handleRequired: false });
    // repeating provisioning answers from the stored records exactly as before
    const again = await open(u);
    expect(again.created).toBe(false);
    // shopping is not gated: the username step still sets the handle later
    expect(await codeOf(recordHandle(pool, { authSessionId: u.sid, handle: fresh() }))).toBe("ok");
  });

  it("owner review m3: a DeluluPay id that is already held is DELULUPAY_ID_TAKEN, before anything is created; another id works", async () => {
    const holder = await provisionAccount(pool, provisionInput());
    const held = (
      await pool.query<{ upi_style_id: string }>(
        "SELECT upi_style_id FROM core.bank_account WHERE user_id = $1",
        [holder.userId],
      )
    ).rows[0]?.upi_style_id;
    if (!held) throw new Error("no id");
    const u = await signedIn(true);
    await recordHandle(pool, { authSessionId: u.sid, handle: fresh() });
    await birth(u);
    const attempt = (upiStyleId: string) =>
      provisionAs(pool, {
        authSessionId: u.sid,
        emailFingerprint: u.input.emailFingerprint,
        phoneFingerprint: u.input.phoneFingerprint,
        cardNumbers: u.input.cardNumbers,
        alias: u.input.alias,
        upiStyleId,
      });
    expect(await codeOf(attempt(held))).toBe("DELULUPAY_ID_TAKEN");
    expect(
      await countRows(pool, "SELECT count(*) AS n FROM ledger.ledger_account WHERE user_id = $1", [
        u.input.userId,
      ]),
    ).toBe(0);
    expect((await attempt(u.input.upiStyleId)).created).toBe(true);
  });

  // ------------------------------------------------------------------ earlier behaviour (0075 phone claims) still holds
  it("owner request: phone-claim rules of 0075 still hold: a number held by another account is one uniform CONFLICT, and the handle step does not release or take a number", async () => {
    const holder = await provisionAccount(pool, provisionInput());
    const fp = (
      await pool.query<{ phone_fingerprint: Buffer }>(
        "SELECT phone_fingerprint FROM core.user_profile WHERE id = $1",
        [holder.userId],
      )
    ).rows[0]?.phone_fingerprint;
    if (!fp) throw new Error("no fingerprint");
    const thief = await signedIn(false);
    expect(
      await codeOf(
        recordPhoneVerified(pool, {
          authSessionId: thief.sid,
          phoneFingerprint: fp,
          emailFingerprint: thief.input.emailFingerprint,
        }),
      ),
    ).toBe("CONFLICT");
    // the status keeps every earlier key with its earlier meaning
    const s = await onboardingStatus(pool, { authSessionId: holder.authSessionId });
    expect(s).toMatchObject({
      hasProfile: true,
      phoneRecorded: true,
      phoneVerified: true,
      phoneReverifyRequired: false,
      hasBirthdate: true,
      isAdult: true,
      provisioned: true,
    });
  });

  it("owner request: an unverified number (mode 'unverified') still reports phoneVerified false while the handle step works", async () => {
    await pool.query(
      "UPDATE core.deployment_setting SET value = 'unverified' WHERE key = 'identity.phone_verification'",
    );
    try {
      const u = await signedIn(true);
      const s = await recordHandle(pool, { authSessionId: u.sid, handle: fresh() });
      expect(s).toMatchObject({ phoneRecorded: true, hasHandle: true });
    } finally {
      await pool.query(
        "UPDATE core.deployment_setting SET value = 'sms' WHERE key = 'identity.phone_verification'",
      );
    }
  });

  // ------------------------------------------------------------------ review fixes (0142)
  it.each([
    ["c1ub-x", "club-x"],
    ["pixe1-y", "pixel-y"],
    ["mrnoonq", "mmoonq"],
    ["lamp-works", "lampworks"],
    ["d3lulu-fan", "delulu-fan"],
  ])("owner review M1: %s and %s claimed at once never both succeed", async (a, b) => {
    for (let round = 0; round < 3; round++) {
      const tag = safe(5);
      const us = await Promise.all([signedIn(true), signedIn(true), signedIn(true), signedIn(true)]);
      const names = [a, b, a, b].map((n) => `${n}-${tag}${round}`.slice(0, 24));
      const results = await Promise.all(
        us.map((u, i) => codeOf(recordHandle(pool, { authSessionId: u.sid, handle: names[i] ?? "" }))),
      );
      // the confusable fold may make some of these NOT_ALLOWED/INVALID outright; at most one can ever be saved
      expect(results.filter((r) => r === "ok").length, `${a}/${b} ${results}`).toBeLessThanOrEqual(1);
      const held = (
        await pool.query(
          "SELECT handle FROM core.user_profile WHERE id = ANY($1::uuid[]) AND handle IS NOT NULL",
          [us.map((u) => u.input.userId)],
        )
      ).rows;
      expect(held.length).toBeLessThanOrEqual(1);
    }
  });

  it("owner review M1: the pair c1ub/club is really contested (one wins, the other is TAKEN)", async () => {
    const tag = safe(6);
    const x = await signedIn(true);
    const y = await signedIn(true);
    const out = await Promise.all([
      codeOf(recordHandle(pool, { authSessionId: x.sid, handle: `c1ub-${tag}` })),
      codeOf(recordHandle(pool, { authSessionId: y.sid, handle: `club-${tag}` })),
    ]);
    expect([...out].sort()).toEqual(["HANDLE_TAKEN", "ok"]);
  });

  const dayCounter = async (userId: string): Promise<number> =>
    Number(
      (
        await pool.query<{ count: number }>(
          `SELECT coalesce(sum(count), 0)::int AS count FROM core.rate_counter
            WHERE scope = 'handle.check.day' AND subject = sha256(convert_to('handle.check.day:' || $1::text, 'UTF8'))`,
          [userId],
        )
      ).rows[0]?.count ?? 0,
    );
  const setDayCounter = (userId: string, n: number) =>
    pool.query(
      `INSERT INTO core.rate_counter (scope, subject, window_start, count)
       VALUES ('handle.check.day', sha256(convert_to('handle.check.day:' || $1::text, 'UTF8')),
               to_timestamp(floor(extract(epoch FROM clock_timestamp()) / 86400) * 86400), $2)
       ON CONFLICT (scope, subject, window_start) DO UPDATE SET count = $2`,
      [userId, n],
    );

  it("owner review M2: every suggestion candidate counts against the same daily budget as a check", async () => {
    const a = await signedIn(true);
    await filterAvailableHandles(pool, {
      authSessionId: a.sid,
      candidates: Array.from({ length: 12 }, fresh),
    });
    expect(await dayCounter(a.input.userId)).toBe(12);
    await handleAvailability(pool, { authSessionId: a.sid, handle: fresh() });
    expect(await dayCounter(a.input.userId)).toBe(13);
    await setDayCounter(a.input.userId, 595);
    expect(
      await codeOf(
        filterAvailableHandles(pool, { authSessionId: a.sid, candidates: Array.from({ length: 12 }, fresh) }),
      ),
    ).toBe("RATE_LIMITED");
    expect(
      await codeOf(
        filterAvailableHandles(pool, { authSessionId: a.sid, candidates: Array.from({ length: 3 }, fresh) }),
      ),
    ).toBe("ok");
  });

  it("owner review M2: refused and successful record_handle attempts count, and the daily budget stops them", async () => {
    const holder = await signedIn(true);
    const taken = fresh();
    await recordHandle(pool, { authSessionId: holder.sid, handle: taken });
    const a = await signedIn(true);
    for (let i = 0; i < 3; i++)
      expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: taken }))).toBe("HANDLE_TAKEN");
    expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: "ab" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await dayCounter(a.input.userId)).toBe(4);
    await setDayCounter(a.input.userId, 600);
    expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: fresh() }))).toBe("RATE_LIMITED");
    expect(await codeOf(recordHandle(pool, { authSessionId: a.sid, handle: taken }))).toBe("RATE_LIMITED");
    expect(await codeOf(filterAvailableHandles(pool, { authSessionId: a.sid, candidates: [fresh()] }))).toBe(
      "RATE_LIMITED",
    );
    expect(await codeOf(handleAvailability(pool, { authSessionId: a.sid, handle: fresh() }))).toBe(
      "RATE_LIMITED",
    );
  });

  it.each(["-abcdef", "abcdef-", "ab--cdefg"])(
    "owner review m1: the step refuses the malformed handle %s, and the profile edit takes no handle at all",
    async (h) => {
      const p = await provisionAccount(pool, provisionInput());
      await clearUsername(pool, p.userId);
      expect(await codeOf(recordHandle(pool, { authSessionId: p.authSessionId, handle: h }))).toBe(
        "VALIDATION_FAILED",
      );
      expect(
        await stateOf(pool, "SELECT core.update_profile($1, NULL, NULL)", [fresh()], {
          role: "app_web",
          userId: p.userId,
        }),
      ).toBe("DM001");
    },
  );

  it("owner review m4: the shape of a legacy random DeluluPay id is refused as a username, longer or shorter is fine", async () => {
    const u = await signedIn(true);
    expect(await handleAvailability(pool, { authSessionId: u.sid, handle: "dm-abcdefghij" })).toBe("INVALID");
    expect(await codeOf(recordHandle(pool, { authSessionId: u.sid, handle: "dm-abcdefghij" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(await handleAvailability(pool, { authSessionId: u.sid, handle: `dm-${safe(11)}` })).toBe(
      "AVAILABLE",
    );
    expect(await handleAvailability(pool, { authSessionId: u.sid, handle: `dm-${safe(9)}` })).toBe(
      "AVAILABLE",
    );
  });

  // ------------------------------------------------------------------ grants
  it("owner request: the new functions are executable by the intended roles only", async () => {
    const can = async (role: string, sig: string) =>
      (
        await pool.query<{ ok: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [
          role,
          sig,
        ])
      ).rows[0]?.ok;
    for (const role of ["app_web", "app_pay", "app_jobs", "anon", "authenticated"]) {
      expect(await can(role, "core.record_handle(text)"), `record_handle ${role}`).toBe(role === "app_pay");
      expect(await can(role, "core.handle_availability(text)"), `availability ${role}`).toBe(
        role === "app_web",
      );
      expect(await can(role, "core.filter_available_handles(text[])"), `filter ${role}`).toBe(
        role === "app_web",
      );
      expect(await can(role, "core.handle_refusal(text, uuid)"), `refusal ${role}`).toBe(false);
      expect(await can(role, "core.handle_rate(uuid, text, int, text, int)"), `rate ${role}`).toBe(false);
      expect(await can(role, "core.onboarding_status()"), `status ${role}`).toBe(role === "app_pay");
    }
  });

  it("owner request: a raw direct write of a handle is still impossible for the application roles", async () => {
    const u = await signedIn(true);
    expect(
      await stateOf(
        pool,
        "UPDATE core.user_profile SET handle = $2 WHERE id = $1",
        [u.input.userId, fresh()],
        {
          role: "app_web",
          userId: u.input.userId,
        },
      ),
    ).not.toBe("ok");
  });
});

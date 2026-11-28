import { createCipheriv, randomBytes } from "node:crypto";
import { CONTACT_FLAG_CODES, CONTACT_RULES, CONTACT_TOPICS, DomainError } from "@delulu/core";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEPARATOR_ACCEPTS, SEPARATOR_REJECTS } from "../../core/src/screening/separator-cases";
import {
  adminContactMessage,
  adminContactMessages,
  markContactMessageHandled,
  revealContactEmailSealed,
  submitContactMessage,
} from "../src/contact";
import { user } from "./checkout-fixtures";
import { createTestDatabase, stateOf, type TestDatabase, type TestUser, uuidv7 } from "./helpers";

/**
 * The "Contact us" form and the Messages console (migration 0152; decision #27). The reply address
 * is sealed by the web server; here a test key stands in for FIELD_KEY with the same AES-256-GCM
 * layout (key id, nonce, ciphertext, tag), so the column can be shown to hold no plaintext.
 */
const EMAIL = "fake.sender@example.test";
const TEST_KEY = randomBytes(32);

function seal(plaintext: string, messageId: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", TEST_KEY, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(`contact_message:${messageId}`, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, body, cipher.getAuthTag()]);
}

async function errorOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? "unexpected"}`;
  }
  return "ok";
}

describe("contact messages (migration 0152; decision 27)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let player: TestUser;

  const send = (
    who: TestUser | null,
    message = "My parcel took the scenic route.",
    options: {
      topic?: (typeof CONTACT_TOPICS)[number];
      email?: string | null;
      id?: string;
      flags?: string[];
    } = {},
  ) => {
    const id = options.id ?? uuidv7();
    return submitContactMessage(pool, {
      authSessionId: who?.authSessionId ?? null,
      id,
      topic: options.topic ?? "ORDER",
      message,
      flags: (options.flags ?? []) as never,
      replyEmailSealed: options.email ? seal(options.email, id) : null,
    });
  };

  beforeAll(async () => {
    db = await createTestDatabase({ poolSize: 16 });
    pool = db.pool;
    admin = await user(pool);
    player = await user(pool);
    await pool.query("UPDATE core.user_profile SET role = 'SUPER_ADMIN' WHERE id = $1", [admin.userId]);
  }, 120_000);
  afterAll(async () => {
    await db.drop();
  });

  it("wave 2: the topics, flags and limits agree with core", async () => {
    const { rows } = await pool.query<{
      t: string[];
      f: string[];
      b: number;
      a: number;
      g: number;
      p: number;
    }>(
      `SELECT core.contact_topics() AS t, core.contact_flag_codes() AS f,
              core.contact_setting('contact_body_max_chars') AS b,
              core.contact_setting('contact_messages_per_account_per_day') AS a,
              core.contact_setting('contact_guest_messages_per_hour') AS g,
              core.contact_setting('contact_admin_page_size') AS p`,
    );
    expect(rows[0]).toEqual({
      t: [...CONTACT_TOPICS],
      f: [...CONTACT_FLAG_CODES],
      b: CONTACT_RULES.bodyMaxChars,
      a: CONTACT_RULES.perAccountPerDay,
      g: CONTACT_RULES.guestPerHour,
      p: CONTACT_RULES.adminPageSize,
    });
  });

  describe("sending", () => {
    it("wave 2: a signed-out visitor sends a message with a reply address; the column holds ciphertext only (encryption at rest)", async () => {
      const r = await send(null, "Where is my moon lamp?", { email: EMAIL });
      const { rows } = await pool.query<{ user_id: string | null; reply_email_enc: Buffer; body: string }>(
        "SELECT user_id, reply_email_enc, body FROM private.contact_message WHERE id = $1",
        [r.id],
      );
      expect(rows[0]?.user_id).toBeNull();
      const stored = rows[0]?.reply_email_enc ?? Buffer.alloc(0);
      expect(stored.length).toBeGreaterThan(29);
      expect(stored.includes(Buffer.from(EMAIL, "utf8"))).toBe(false);
      expect(stored.toString("latin1")).not.toContain("example.test");
      expect(stored.toString("hex")).not.toContain(Buffer.from("fake.sender").toString("hex"));
    });

    it("wave 2: a signed-in sender is linked to the account and may not give a reply address", async () => {
      const r = await send(player, "The card page is sleepy.", { topic: "BUG" });
      const { rows } = await pool.query(
        "SELECT user_id, reply_email_enc FROM private.contact_message WHERE id = $1",
        [r.id],
      );
      expect(rows[0]).toEqual({ user_id: player.userId, reply_email_enc: null });
      expect(await errorOf(send(player, "Reply here please", { email: EMAIL }))).toBe("VALIDATION_FAILED");
    });

    it("wave 2: the database refuses unknown topics, over-long bodies, hidden characters, contact details, links and card numbers (backstop of the screening)", async () => {
      expect(await errorOf(send(null, "Hello", { topic: "SPAM" as never }))).toBe("VALIDATION_FAILED");
      for (const body of [
        "",
        "x".repeat(1001),
        "zero​width",
        "bell\u0007",
        "write me at someone@example.com",
        "call 98765 43210",
        "card 4111 1111 1111 1111",
        "see www.example.com",
        "see delulu.shop",
      ]) {
        expect(
          await stateOf(
            pool,
            "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', $1, NULL, '{}')",
            [body],
            {
              role: "app_web",
            },
          ),
          JSON.stringify(body),
        ).toBe("DM001");
      }
      expect(
        await stateOf(
          pool,
          "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', 'two\nlines are fine', NULL, '{}')",
          [],
          {
            role: "app_web",
          },
        ),
      ).toBe("no error");
      expect(
        await stateOf(
          pool,
          "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', 'hello', NULL, '{LINK}')",
          [],
          {
            role: "app_web",
          },
        ),
      ).toBe("DM001");
      expect(
        await stateOf(
          pool,
          "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', 'hello', '\\x00'::bytea, '{}')",
          [],
          {
            role: "app_web",
          },
        ),
      ).toBe("DM001");
    });

    it("wave 2: the same id cannot be sent twice", async () => {
      const id = uuidv7();
      await send(null, "First try", { id });
      expect(await errorOf(send(null, "Second try", { id }))).toBe("CONFLICT");
    });

    it("wave 2: an account sends at most the configured number of messages in 24 hours (RATE_LIMITED after)", async () => {
      const u = await user(pool);
      for (let i = 0; i < CONTACT_RULES.perAccountPerDay; i++) await send(u, `Message number ${i}`);
      expect(await errorOf(send(u, "One too many"))).toBe("RATE_LIMITED");
      // another account is not affected
      const other = await user(pool);
      expect((await send(other, "Mine still goes")).id).toBeTruthy();
    });

    it("wave 2: all signed-out senders together are capped per hour (a flood backstop from configuration)", async () => {
      const setCap = (n: number) =>
        pool.query(
          `INSERT INTO core.config_version (values, effective_from)
           SELECT jsonb_set(cv.values, '{contact_guest_messages_per_hour}', to_jsonb($1::int)), now() - interval '1 second'
             FROM core.config_version cv ORDER BY cv.id DESC LIMIT 1`,
          [n],
        );
      const alerts = async () =>
        (
          await pool.query<{ payload: Record<string, unknown> }>(
            "SELECT payload FROM audit.outbox WHERE type = 'contact_guest_cap_reached'",
          )
        ).rows.map((r) => r.payload);
      // guests already sent within the hour (earlier tests), so a cap of 1 is reached
      await setCap(1);
      try {
        const before = await pool.query<{ n: string }>(
          "SELECT count(*) AS n FROM private.contact_message WHERE user_id IS NULL",
        );
        expect(await errorOf(send(null, "Flood one"))).toBe("RATE_LIMITED");
        expect(await errorOf(send(null, "Flood two"))).toBe("RATE_LIMITED");
        const after = await pool.query<{ n: string }>(
          "SELECT count(*) AS n FROM private.contact_message WHERE user_id IS NULL",
        );
        expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
        // wave 2 review m2: the flood is noticed: ONE alert for the hour, with the hour and the cap only
        const found = await alerts();
        expect(found).toHaveLength(1);
        expect(Object.keys(found[0] ?? {}).sort()).toEqual(["cap", "hour"]);
        expect(found[0]?.cap).toBe(1);
        // a signed-in account is not affected by the guest cap
        expect((await send(player, "Signed in still goes")).id).toBeTruthy();
      } finally {
        await setCap(CONTACT_RULES.guestPerHour);
      }
    });

    it("wave 2 review M1/m1: the database refuses card and phone numbers behind any punctuation, CVV/PIN/OTP codes and spelled-out links; legitimate text passes", async () => {
      for (const [body] of SEPARATOR_REJECTS) {
        expect(
          await stateOf(
            pool,
            "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', $1, NULL, '{}')",
            [body],
            {
              role: "app_web",
            },
          ),
          body,
        ).toBe("DM001");
      }
      for (const body of SEPARATOR_ACCEPTS) {
        expect(
          await stateOf(
            pool,
            "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', $1, NULL, '{}')",
            [body],
            {
              role: "app_web",
            },
          ),
          body,
        ).toBe("no error");
      }
    });

    it("wave 2: sending writes one outbox row with the id and topic only: no person, no address, no text", async () => {
      const r = await send(null, "Outbox check message", { email: EMAIL, topic: "FEEDBACK" });
      const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM audit.outbox WHERE aggregate_id = $1",
        [r.id],
      );
      expect(rows.map((x) => x.payload)).toEqual([{ messageId: r.id, topic: "FEEDBACK" }]);
    });
  });

  describe("the Super Admin's console", () => {
    it("wave 2: the list shows topics, flags, excerpts and whether an address exists, never the address", async () => {
      await send(null, "THIS IS LOUD FEEDBACK", { email: EMAIL, topic: "FEEDBACK", flags: ["CAPS"] });
      const page = await adminContactMessages(pool, {
        authSessionId: admin.authSessionId,
        status: "OPEN",
        page: 1,
      });
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.openCount).toBe(page.total);
      const loud = page.items.find((i) => i.excerpt === "THIS IS LOUD FEEDBACK");
      expect(loud).toMatchObject({
        topic: "FEEDBACK",
        flags: ["CAPS"],
        hasReplyEmail: true,
        signedIn: false,
      });
      expect(JSON.stringify(page)).not.toMatch(/example\.test|reply_email|Enc/);
      expect(Object.keys(loud ?? {}).sort()).toEqual(
        [
          "createdAt",
          "excerpt",
          "flags",
          "handledAt",
          "hasReplyEmail",
          "id",
          "signedIn",
          "status",
          "topic",
        ].sort(),
      );
    });

    it("wave 2: the detail shows the body and a signed-in sender's username, never an address", async () => {
      const r = await send(player, "Detail view check");
      const d = await adminContactMessage(pool, { authSessionId: admin.authSessionId, id: r.id });
      const { rows } = await pool.query<{ handle: string }>(
        "SELECT handle FROM core.user_profile WHERE id = $1",
        [player.userId],
      );
      expect(d).toMatchObject({
        body: "Detail view check",
        signedIn: true,
        hasReplyEmail: false,
        username: rows[0]?.handle,
      });
      expect(JSON.stringify(d)).not.toContain(player.userId);
      expect(
        await errorOf(adminContactMessage(pool, { authSessionId: admin.authSessionId, id: uuidv7() })),
      ).toBe("NOT_FOUND");
    });

    it("wave 2: revealing an address needs a recent sign-in and writes an audit row each time (no address in the row)", async () => {
      const r = await send(null, "Please write back", { email: EMAIL });
      const sealed = await revealContactEmailSealed(pool, { authSessionId: admin.authSessionId, id: r.id });
      expect(sealed.equals(seal(EMAIL, r.id))).toBe(false); // a fresh nonce each seal: compare by opening instead
      expect(sealed.length).toBe(1 + 12 + Buffer.byteLength(EMAIL) + 16);
      const log = await pool.query<{
        actor_kind: string;
        actor_id: string;
        detail: unknown;
        reason: string | null;
      }>(
        "SELECT actor_kind, actor_id, detail, reason FROM audit.audit_log WHERE action = 'contact_message.reveal_email' AND target_id = $1",
        [r.id],
      );
      expect(log.rows).toEqual([
        { actor_kind: "SUPER_ADMIN", actor_id: admin.userId, detail: {}, reason: null },
      ]);
      await pool.query("UPDATE auth.sessions SET created_at = now() - interval '1 hour' WHERE id = $1", [
        admin.authSessionId,
      ]);
      try {
        expect(
          await errorOf(revealContactEmailSealed(pool, { authSessionId: admin.authSessionId, id: r.id })),
        ).toBe("REAUTH_REQUIRED");
      } finally {
        await pool.query("UPDATE auth.sessions SET created_at = now() WHERE id = $1", [admin.authSessionId]);
      }
      const signedIn = await send(player, "No address here");
      expect(
        await errorOf(
          revealContactEmailSealed(pool, { authSessionId: admin.authSessionId, id: signedIn.id }),
        ),
      ).toBe("NOT_FOUND");
    });

    it("wave 2: a message is marked handled once (audited); nothing else of it ever changes, even for the owner", async () => {
      const r = await send(null, "Handle me");
      const h = await markContactMessageHandled(pool, { authSessionId: admin.authSessionId, id: r.id });
      expect(h).toMatchObject({ status: "HANDLED" });
      expect(h.handledAt).not.toBeNull();
      expect(
        await errorOf(markContactMessageHandled(pool, { authSessionId: admin.authSessionId, id: r.id })),
      ).toBe("CONFLICT");
      const log = await pool.query(
        "SELECT 1 FROM audit.audit_log WHERE action = 'contact_message.handled' AND target_id = $1",
        [r.id],
      );
      expect(log.rowCount).toBe(1);
      expect(
        await errorOf(pool.query("UPDATE private.contact_message SET body = 'edited' WHERE id = $1", [r.id])),
      ).toBe("42501");
      expect(
        await errorOf(
          pool.query("UPDATE private.contact_message SET status = 'OPEN', handled_at = NULL WHERE id = $1", [
            r.id,
          ]),
        ),
      ).toBe("42501");
      const handled = await adminContactMessages(pool, {
        authSessionId: admin.authSessionId,
        status: "HANDLED",
        page: 1,
      });
      expect(handled.items.map((i) => i.id)).toContain(r.id);
    });

    it("wave 2: a player and a signed-out caller are FORBIDDEN from every console function", async () => {
      const r = await send(null, "Not for players");
      for (const call of [
        () => adminContactMessages(pool, { authSessionId: player.authSessionId, status: "ALL", page: 1 }),
        () => adminContactMessage(pool, { authSessionId: player.authSessionId, id: r.id }),
        () => revealContactEmailSealed(pool, { authSessionId: player.authSessionId, id: r.id }),
        () => markContactMessageHandled(pool, { authSessionId: player.authSessionId, id: r.id }),
      ]) {
        expect(await errorOf(call())).toBe("FORBIDDEN");
      }
      expect(
        await stateOf(pool, "SELECT core.admin_contact_messages('ALL', 1)", [], { role: "app_web" }),
      ).toBe("DM001");
    });
  });

  describe("privileges and row-level security", () => {
    it("wave 2: no application role reads or writes the table, even signed in as the sender", async () => {
      for (const role of ["app_web", "app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        expect(
          await stateOf(pool, "SELECT * FROM private.contact_message", [], { role, userId: player.userId }),
        ).toBe("42501");
        expect(
          await stateOf(
            pool,
            "INSERT INTO private.contact_message (id, topic, body) VALUES (gen_random_uuid(), 'OTHER', 'x')",
            [],
            { role },
          ),
        ).toBe("42501");
      }
    });

    it("wave 2: only app_web executes the contact functions", async () => {
      for (const role of ["app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        for (const sql of [
          "SELECT core.contact_submit(gen_random_uuid(), 'OTHER', 'hi', NULL, '{}')",
          "SELECT core.admin_contact_messages('ALL', 1)",
          "SELECT core.admin_contact_message(gen_random_uuid())",
          "SELECT core.admin_contact_reveal_email(gen_random_uuid())",
          "SELECT core.admin_contact_mark_handled(gen_random_uuid())",
        ]) {
          expect(await stateOf(pool, sql, [], { role }), `${role} ${sql}`).toBe("42501");
        }
      }
    });

    it("wave 2: a sender's messages go with their account (the only foreign key cascades from auth.users; the update guard does not block a delete)", async () => {
      const { rows } = await pool.query<{ ref: string; confdeltype: string }>(
        `SELECT confrelid::regclass::text AS ref, confdeltype FROM pg_constraint
          WHERE conrelid = 'private.contact_message'::regclass AND contype = 'f'`,
      );
      expect(rows).toEqual([{ ref: "auth.users", confdeltype: "c" }]);
      const u = await user(pool);
      const r = await send(u, "Delete me with my account");
      await pool.query("DELETE FROM private.contact_message WHERE user_id = $1", [u.userId]);
      expect((await pool.query("SELECT 1 FROM private.contact_message WHERE id = $1", [r.id])).rowCount).toBe(
        0,
      );
    });
  });
});

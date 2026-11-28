import { DomainError, isInternalPath, STORE_NEWS_RULES } from "@delulu/core";
import fc from "fast-check";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEPARATOR_ACCEPTS, SEPARATOR_REJECTS } from "../../core/src/screening/separator-cases";
import { adminActions, cancelAdminAction, executeDueAdminActions } from "../src/admin-actions";
import { adminStoreNews, proposeStoreNews, proposeStoreNewsClear, publicStoreNews } from "../src/store-news";
import { user } from "./checkout-fixtures";
import { createTestDatabase, plant, stateOf, type TestDatabase, type TestUser, uuidv7 } from "./helpers";

/**
 * The Super Admin's store announcement (migration 0151; decision #27): a publish or a clear through
 * the 24-hour delayed, cancellable queue of decision #16.
 */
const REASON = "Telling shoppers about the winter rails";
const DAY_MS = 86_400_000;

async function errorOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    return `${(e as { code?: string }).code ?? "unexpected"}`;
  }
  return "ok";
}

describe("store news (migration 0151; decision 27)", () => {
  let db: TestDatabase;
  let pool: pg.Pool;
  let admin: TestUser;
  let player: TestUser;

  const publish = (text: string, link: string | null = null, endsAt: string | null = null, who = admin) =>
    proposeStoreNews(pool, { authSessionId: who.authSessionId, text, link, endsAt, reason: REASON });
  const clear = (who = admin) =>
    proposeStoreNewsClear(pool, { authSessionId: who.authSessionId, reason: REASON });
  const cancel = (id: string) =>
    cancelAdminAction(pool, { authSessionId: admin.authSessionId, actionId: id, reason: REASON });
  const makeDue = (id: string) =>
    pool.query(
      "UPDATE audit.pending_action SET not_before = clock_timestamp() - interval '1 second' WHERE id = $1",
      [id],
    );
  const stateOfAction = async (id: string) =>
    (
      await pool.query<{ state: string; outcome: { code?: string } | null }>(
        "SELECT state, outcome FROM audit.pending_action WHERE id = $1",
        [id],
      )
    ).rows[0];
  const runDue = async (id: string) => {
    await makeDue(id);
    await executeDueAdminActions(pool);
    return stateOfAction(id);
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

  it("wave 2: the limits agree with STORE_NEWS_RULES in core", async () => {
    const { rows } = await pool.query<{ c: number; d: number }>(
      "SELECT core.store_news_setting('store_news_max_chars') AS c, core.store_news_setting('store_news_max_days') AS d",
    );
    expect(rows[0]).toEqual({ c: STORE_NEWS_RULES.maxChars, d: STORE_NEWS_RULES.maxDays });
  });

  it("property: the database's internal-path rule agrees with isInternalPath in core", async () => {
    const piece = fc.constantFrom(
      "/",
      "//",
      "deals",
      "..",
      ".",
      "api",
      "API",
      "c",
      "-",
      "_",
      "~",
      "?",
      "#",
      ":",
      " ",
      "é",
    );
    await fc.assert(
      fc.asyncProperty(fc.array(piece, { maxLength: 8 }), async (parts) => {
        const link = parts.join("");
        const { rows } = await pool.query<{ ok: boolean }>("SELECT core.store_news_link_ok($1) AS ok", [
          link,
        ]);
        expect(rows[0]?.ok ?? false, JSON.stringify(link)).toBe(isInternalPath(link));
      }),
      { numRuns: 400 },
    );
  });

  describe("proposing", () => {
    it("wave 2: a publish waits 24 hours, is audited with its terms and notified with no text, reason or person; nothing is public yet", async () => {
      const t0 = Date.now();
      const a = await publish("Winter rails land every morning this week.", "/deals");
      expect(a).toMatchObject({
        kind: "store_news.publish",
        key: "store_news",
        state: "QUEUED",
        details: { text: "Winter rails land every morning this week.", link: "/deals", endsAt: null },
      });
      const wait = Date.parse(a.notBefore) - t0;
      expect(wait).toBeGreaterThan(DAY_MS - 5_000);
      expect(wait).toBeLessThan(DAY_MS + 5_000);
      expect(await publicStoreNews(pool)).toBeNull();
      const log = await pool.query(
        "SELECT actor_kind, actor_id, reason, detail FROM audit.audit_log WHERE action = 'admin_action.propose' AND target_id = $1",
        [a.id],
      );
      expect(log.rows[0]).toMatchObject({
        actor_kind: "SUPER_ADMIN",
        actor_id: admin.userId,
        reason: REASON,
        detail: {
          kind: "store_news.publish",
          proposed: { text: "Winter rails land every morning this week." },
        },
      });
      const outbox = await pool.query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM audit.outbox WHERE aggregate_id = $1",
        [a.id],
      );
      expect(outbox.rows.length).toBeGreaterThan(0);
      const text = JSON.stringify(outbox.rows);
      expect(text).not.toContain("Winter rails");
      expect(text).not.toContain(REASON);
      expect(text).not.toContain(admin.userId);
      await cancel(a.id);
    });

    it("wave 2: only the Super Admin may propose or read; a player is FORBIDDEN", async () => {
      expect(await errorOf(publish("Hello shoppers", null, null, player))).toBe("FORBIDDEN");
      expect(await errorOf(clear(player))).toBe("FORBIDDEN");
      expect(await errorOf(adminStoreNews(pool, { authSessionId: player.authSessionId }))).toBe("FORBIDDEN");
    });

    it("wave 2: proposing needs a recent sign-in (REAUTH_REQUIRED)", async () => {
      await pool.query("UPDATE auth.sessions SET created_at = now() - interval '1 hour' WHERE id = $1", [
        admin.authSessionId,
      ]);
      try {
        expect(await errorOf(publish("Hello shoppers"))).toBe("REAUTH_REQUIRED");
      } finally {
        await pool.query("UPDATE auth.sessions SET created_at = now() WHERE id = $1", [admin.authSessionId]);
      }
    });

    it("wave 2 review M1/m1: the text backstop refuses card and phone numbers behind any punctuation, CVV/PIN/OTP codes and spelled-out links, and accepts legitimate text", async () => {
      const problem = async (text: string) =>
        (await pool.query<{ p: string | null }>("SELECT core.store_news_text_problem($1) AS p", [text]))
          .rows[0]?.p;
      for (const [text] of SEPARATOR_REJECTS) expect(await problem(text), text).not.toBeNull();
      for (const text of SEPARATOR_ACCEPTS) expect(await problem(text), text).toBeNull();
    });

    it("wave 2: the database refuses over-long text, hidden characters, contact details and links in the text, and an external link (backstop of the screening)", async () => {
      for (const [text, link] of [
        ["a".repeat(161), null],
        ["two\nlines", null],
        ["zero​width", null],
        ["Write to news@example.com", null],
        ["Visit www.example.com", null],
        ["See delulu.shop for more", null],
        ["Call 98765 43210", null],
        ["Fine text", "https://example.com"],
        ["Fine text", "//example.com"],
        ["Fine text", "/api/v1/wallet"],
        ["Fine text", "/a/../b"],
        ["Fine text", "/deals?x=1"],
      ] as const) {
        expect(await errorOf(publish(text, link)), `${text} ${link}`).toBe("VALIDATION_FAILED");
      }
      expect(
        await stateOf(
          pool,
          `SELECT core.admin_action_propose('store_news.publish', '{"key":"store_news","text":"Hi","extra":1}'::jsonb, $1)`,
          [REASON],
          { role: "app_web", userId: admin.userId },
        ),
      ).toBe("DM001");
    });

    it("wave 2: an end date must fall after the 24 hours and within the maximum days", async () => {
      const soon = new Date(Date.now() + 3_600_000).toISOString();
      const late = new Date(Date.now() + 91 * DAY_MS).toISOString();
      expect(await errorOf(publish("Short lived", null, soon))).toBe("VALIDATION_FAILED");
      expect(await errorOf(publish("Far away", null, late))).toBe("VALIDATION_FAILED");
      const ok = await publish("Ends in a week", null, new Date(Date.now() + 7 * DAY_MS).toISOString());
      expect(ok.details?.endsAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      await cancel(ok.id);
    });

    it("wave 2: at most one store news change waits at a time, of either kind; clearing needs something live", async () => {
      expect(await errorOf(clear())).toBe("CONFLICT"); // nothing live
      const a = await publish("First message");
      expect(await errorOf(publish("Second message"))).toBe("CONFLICT");
      await cancel(a.id);
      const b = await publish("Second message");
      await cancel(b.id);
    });
  });

  describe("cancelling and running", () => {
    it("wave 2: a cancelled publish never runs, even when it is due", async () => {
      const a = await publish("Never shown");
      await makeDue(a.id);
      await cancel(a.id); // overdue but still queued: it can still be cancelled (decision #16)
      await executeDueAdminActions(pool);
      expect(await stateOfAction(a.id)).toMatchObject({ state: "CANCELLED" });
      expect(await publicStoreNews(pool)).toBeNull();
    });

    it("wave 2: a due publish runs once: the public read returns only the live text and link, and the run is audited", async () => {
      const a = await publish("Winter rails land every morning this week.", "/deals");
      expect(await runDue(a.id)).toMatchObject({ state: "EXECUTED", outcome: { changed: true } });
      const live = await publicStoreNews(pool);
      expect(live).toEqual({ text: "Winter rails land every morning this week.", link: "/deals" });
      const raw = await pool.query<{ r: Record<string, unknown> }>("SELECT core.public_store_news() AS r");
      expect(Object.keys(raw.rows[0]?.r ?? {}).sort()).toEqual(["link", "text"]);
      const log = await pool.query(
        "SELECT actor_kind, detail FROM audit.audit_log WHERE action = 'admin_action.execute' AND target_id = $1",
        [a.id],
      );
      expect(log.rows[0]).toMatchObject({ actor_kind: "SYSTEM", detail: { kind: "store_news.publish" } });
      const view = await adminStoreNews(pool, { authSessionId: admin.authSessionId });
      expect(view.current).toMatchObject({
        text: "Winter rails land every morning this week.",
        link: "/deals",
      });
      expect(view.pending).toEqual([]);
      // running again changes nothing
      await executeDueAdminActions(pool);
      expect((await pool.query("SELECT 1 FROM core.store_news WHERE action_id = $1", [a.id])).rowCount).toBe(
        1,
      );
    });

    it("wave 2: a newer publish replaces the text; a clear through the queue removes it", async () => {
      const b = await publish("Second message, no link.");
      await runDue(b.id);
      expect(await publicStoreNews(pool)).toEqual({ text: "Second message, no link.", link: null });
      const c = await clear();
      expect(
        (await adminStoreNews(pool, { authSessionId: admin.authSessionId })).pending.map((p) => p.id),
      ).toEqual([c.id]);
      expect(await publicStoreNews(pool)).not.toBeNull(); // still live while the clear waits
      expect(await runDue(c.id)).toMatchObject({ state: "EXECUTED", outcome: { changed: true } });
      expect(await publicStoreNews(pool)).toBeNull();
      const history = await adminActions(pool, {
        authSessionId: admin.authSessionId,
        scope: "HISTORY",
        page: 1,
      });
      expect(history.items.some((i) => i.id === c.id && i.kind === "store_news.clear")).toBe(true);
    });

    it("wave 2: a publish whose end date has passed when it runs fails with a code and shows nothing; an ended announcement is not public", async () => {
      const id = uuidv7();
      const payload = { key: "store_news", text: "Too late", link: null, endsAt: "2020-01-01T00:00:00Z" };
      await plant(pool, (c) =>
        c.query(
          `INSERT INTO audit.pending_action (id, action, payload, payload_hash, requested_by, not_before, reason)
           VALUES ($1, 'store_news.publish', $2::jsonb, sha256(convert_to($2::jsonb::text, 'UTF8')), $3, now(), $4)`,
          [id, JSON.stringify(payload), admin.userId, REASON],
        ),
      );
      await executeDueAdminActions(pool);
      expect(await stateOfAction(id)).toMatchObject({
        state: "FAILED",
        outcome: { code: "CONFIG_VALUE_INVALID" },
      });
      // an announcement whose end passed (planted: nothing can move a stored end) is not live
      await plant(pool, (c) =>
        c.query(
          "INSERT INTO core.store_news (id, action_id, kind, body, ends_at) VALUES ($1, $2, 'PUBLISH', 'Ended', now() - interval '1 minute')",
          [uuidv7(), uuidv7()],
        ),
      );
      expect(await publicStoreNews(pool)).toBeNull();
    });
  });

  describe("the record and privileges", () => {
    it("wave 2: core.store_news is append-only, even for the owner", async () => {
      expect(await errorOf(pool.query("UPDATE core.store_news SET body = 'changed'"))).toBe("42501");
      expect(await errorOf(pool.query("DELETE FROM core.store_news"))).toBe("42501");
      expect(await errorOf(pool.query("TRUNCATE core.store_news"))).toBe("42501");
    });

    it("wave 2: no application role reads or writes core.store_news; only app_web runs the public and console reads", async () => {
      for (const role of ["app_web", "app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        expect(await stateOf(pool, "SELECT * FROM core.store_news", [], { role })).toBe("42501");
      }
      for (const role of ["app_pay", "app_jobs", "npc_worker", "research_ro"]) {
        expect(await stateOf(pool, "SELECT core.public_store_news()", [], { role })).toBe("42501");
        expect(await stateOf(pool, "SELECT core.admin_store_news()", [], { role })).toBe("42501");
      }
      expect(await stateOf(pool, "SELECT core.public_store_news()", [], { role: "app_web" })).toBe(
        "no error",
      );
      expect(
        await stateOf(
          pool,
          "SELECT core.admin_action_apply_store_news(gen_random_uuid(), 'store_news.clear', '{}', NULL, '')",
          [],
          {
            role: "app_web",
          },
        ),
      ).toBe("42501");
    });
  });
});

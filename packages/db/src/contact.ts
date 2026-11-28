/**
 * The public "Contact us" form and the Super Admin's Messages console (migration 0152; docs/decisions.md
 * #27). The web server checks and screens the message first (requireContactMessage in core) and seals
 * a signed-out sender's reply address with FIELD_KEY before calling here: this module and the
 * database only ever see the ciphertext. Nothing here logs.
 */
import {
  CONTACT_FLAG_CODES,
  type ContactFlag,
  type ContactTopic,
  DomainError,
  isContactTopic,
} from "@delulu/core";
import type { Pool } from "pg";
import { asWeb, isUuid, one, requireUuid } from "./command";

interface Session {
  authSessionId: string;
}

export type ContactStatus = "OPEN" | "HANDLED";

export interface ContactMessageSummary {
  id: string;
  topic: ContactTopic;
  status: ContactStatus;
  flags: ContactFlag[];
  signedIn: boolean;
  /** Whether a sealed reply address is stored; the address itself is never in a list. */
  hasReplyEmail: boolean;
  createdAt: string;
  handledAt: string | null;
  excerpt: string;
}

export interface ContactMessageDetail extends Omit<ContactMessageSummary, "excerpt"> {
  body: string;
  /** A signed-in sender's public username (null when signed out or none was chosen). */
  username: string | null;
}

export interface ContactMessagePage {
  items: ContactMessageSummary[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  openCount: number;
}

/**
 * Stores a message. `authSessionId` is the sender's session when signed in (then no reply address
 * may be given: the account is the way back), or null. `id` is a fresh uuid made by the server, also
 * the binding of the sealed address.
 */
export async function submitContactMessage(
  pool: Pool,
  input: {
    authSessionId: string | null;
    id: string;
    topic: ContactTopic;
    message: string;
    flags: readonly ContactFlag[];
    replyEmailSealed: Buffer | null;
  },
): Promise<{ id: string }> {
  requireUuid(input.id, "id");
  if (!isContactTopic(input.topic)) throw new DomainError("VALIDATION_FAILED", "choose one of the topics");
  for (const f of input.flags) {
    if (!(CONTACT_FLAG_CODES as readonly string[]).includes(f)) {
      throw new DomainError("VALIDATION_FAILED", "unknown screening flag");
    }
  }
  const r = await asWeb(pool, input.authSessionId, (c) =>
    one<{ id?: string; refused?: string }>(c, "SELECT core.contact_submit($1, $2, $3, $4, $5::text[]) AS r", [
      input.id,
      input.topic,
      input.message,
      input.replyEmailSealed,
      [...input.flags],
    ]),
  );
  // the signed-out flood cap answers (so its alert commits) rather than raising (migration 0153)
  if (r.refused === "RATE_LIMITED") {
    throw new DomainError("RATE_LIMITED", "Too many messages right now. Try again later.");
  }
  if (typeof r.id !== "string") throw new Error("contact_submit returned no id");
  return { id: r.id };
}

export function adminContactMessages(
  pool: Pool,
  input: Session & { status: ContactStatus | "ALL"; page: number },
): Promise<ContactMessagePage> {
  if (!Number.isInteger(input.page) || input.page < 1) {
    throw new DomainError("VALIDATION_FAILED", "page is a whole number from 1");
  }
  return asWeb(pool, input.authSessionId, (c) =>
    one<ContactMessagePage>(c, "SELECT core.admin_contact_messages($1, $2) AS r", [input.status, input.page]),
  );
}

export function adminContactMessage(
  pool: Pool,
  input: Session & { id: string },
): Promise<ContactMessageDetail> {
  if (!isUuid(input.id)) throw new DomainError("NOT_FOUND", "no such message");
  return asWeb(pool, input.authSessionId, (c) =>
    one<ContactMessageDetail>(c, "SELECT core.admin_contact_message($1) AS r", [input.id]),
  );
}

/** Marks a message handled (CONFLICT once it is). */
export function markContactMessageHandled(
  pool: Pool,
  input: Session & { id: string },
): Promise<ContactMessageDetail> {
  if (!isUuid(input.id)) throw new DomainError("NOT_FOUND", "no such message");
  return asWeb(pool, input.authSessionId, (c) =>
    one<ContactMessageDetail>(c, "SELECT core.admin_contact_mark_handled($1) AS r", [input.id]),
  );
}

/**
 * The sealed reply address of a signed-out sender's message, for the web server to open with
 * FIELD_KEY. Needs a recent sign-in (REAUTH_REQUIRED); the database audits every call.
 */
export function revealContactEmailSealed(pool: Pool, input: Session & { id: string }): Promise<Buffer> {
  if (!isUuid(input.id)) throw new DomainError("NOT_FOUND", "no such message");
  return asWeb(pool, input.authSessionId, async (c) => {
    const { rows } = await c.query<{ r: Buffer | null }>("SELECT core.admin_contact_reveal_email($1) AS r", [
      input.id,
    ]);
    const r = rows[0]?.r ?? null;
    if (r === null) throw new DomainError("NOT_FOUND", "this message has no reply address");
    return r;
  });
}

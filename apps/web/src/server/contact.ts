import "./server-only";
import { CONTACT_RULES, CONTACT_TOPICS } from "@delulu/core";
import type { ContactMessageDetail, ContactMessagePage, ContactMessageSummary } from "@delulu/db/runtime";
import { z } from "zod";
import type { FieldBinding } from "./crypto";

/**
 * The "Contact us" form and the Messages console (decision #27): request shapes, the binding of the
 * sealed reply address, and response views that copy named fields only. No view carries an address:
 * the only route that returns one is the audited reveal.
 */

export const contactBody = z.strictObject({
  topic: z.enum(CONTACT_TOPICS),
  message: z.string().max(CONTACT_RULES.bodyMaxChars * 4),
  /** Signed out only: where a reply may go. Sealed with FIELD_KEY before it reaches the database; never logged. */
  replyEmail: z.email().max(CONTACT_RULES.emailMaxChars).nullable().optional(),
  /** The Turnstile token (when the deployment asks for a challenge). */
  challenge: z.string().max(4096).optional(),
});

export const messagesQuery = z.strictObject({
  status: z.enum(["OPEN", "HANDLED", "ALL"]).optional(),
  page: z
    .string()
    .regex(/^[1-9][0-9]{0,3}$/)
    .optional()
    .transform((v) => (v === undefined ? 1 : Number(v))),
});

/** What a reply address's ciphertext is bound to: the message it belongs to. */
export const contactEmailBinding = (messageId: string): FieldBinding => ({
  table: "contact_message",
  userId: messageId,
});

function summaryFields(m: Omit<ContactMessageSummary, "excerpt">) {
  return {
    id: m.id,
    topic: m.topic,
    status: m.status,
    flags: [...m.flags],
    signedIn: m.signedIn,
    hasReplyEmail: m.hasReplyEmail,
    createdAt: m.createdAt,
    handledAt: m.handledAt,
  };
}

export function contactPageView(p: ContactMessagePage) {
  return {
    items: p.items.map((m) => ({ ...summaryFields(m), excerpt: m.excerpt })),
    page: p.page,
    pageSize: p.pageSize,
    total: p.total,
    totalPages: p.totalPages,
    openCount: p.openCount,
  };
}

export function contactDetailView(m: ContactMessageDetail) {
  return { ...summaryFields(m), body: m.body, username: m.username };
}

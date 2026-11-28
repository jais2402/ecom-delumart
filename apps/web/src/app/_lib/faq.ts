import { Children, isValidElement, type ReactNode } from "react";

/** One question of the help centre. `text` is the answer as plain words (for search and the FAQPage data). */
export interface FaqQuestion {
  id: string;
  question: string;
  text: string;
  answer: ReactNode;
}

/** A topic of the help centre; its `id` is the anchor, such as /help#delivery. */
export interface FaqTopic<Q extends { id: string; question: string; text: string } = FaqQuestion> {
  id: string;
  title: string;
  items: readonly Q[];
}

const INLINE = new Set(["a", "strong", "em", "b", "i", "span", "code", "abbr", "small"]);

/**
 * The words an element tree shows, in order. Text runs are joined as written; a block (a paragraph,
 * list item, definition or component) is set off by a space. A component's own `title` prop (an
 * Alert's heading) counts as shown text. Used so the FAQPage answers are exactly the words on the
 * page and search covers what is visible.
 */
export function plainText(node: ReactNode): string {
  let out = "";
  const walk = (n: ReactNode): void => {
    if (n === null || n === undefined || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      out += String(n);
      return;
    }
    if (Array.isArray(n)) {
      for (const child of Children.toArray(n)) walk(child);
      return;
    }
    if (isValidElement<{ title?: unknown; children?: ReactNode }>(n)) {
      const block = typeof n.type !== "string" || !INLINE.has(n.type);
      if (block) out += " ";
      if (typeof n.type !== "string" && typeof n.props.title === "string") out += `${n.props.title} `;
      walk(n.props.children);
      if (block) out += " ";
    }
  };
  walk(node);
  return out.replace(/\s+/g, " ").trim();
}

/** True when every word of the query appears in the question or answer, ignoring case. An empty query matches. */
export function matchesQuery(item: { question: string; text: string }, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = `${item.question} ${item.text}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** The topics with only the matching questions; a topic with none is left out. */
export function filterTopics<Q extends { id: string; question: string; text: string }>(
  topics: readonly FaqTopic<Q>[],
  query: string,
): FaqTopic<Q>[] {
  return topics
    .map((topic) => ({ ...topic, items: topic.items.filter((item) => matchesQuery(item, query)) }))
    .filter((topic) => topic.items.length > 0);
}

/**
 * The question an address anchor should open: the question itself when the anchor names one, the
 * first question of the topic when it names a topic (/help#delivery), otherwise nothing.
 */
export function questionForAnchor(
  topics: readonly FaqTopic<{ id: string; question: string; text: string }>[],
  anchor: string,
): string | null {
  const id = anchor.replace(/^#/, "");
  if (id === "") return null;
  for (const topic of topics) {
    if (topic.id === id) return topic.items[0]?.id ?? null;
    if (topic.items.some((item) => item.id === id)) return id;
  }
  return null;
}

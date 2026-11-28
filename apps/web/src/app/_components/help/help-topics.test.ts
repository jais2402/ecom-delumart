import { describe, expect, it } from "vitest";
import { questionForAnchor } from "../../_lib/faq";
import { faqJsonLd } from "../../_lib/seo";
import { helpTopics } from "./HelpArticle";

describe("the help centre as questions", () => {
  const topics = helpTopics();

  it("keeps the six topic anchors the site links to, in order", () => {
    expect(topics.map((t) => t.id)).toEqual([
      "how-it-works",
      "buying",
      "delivery",
      "selling",
      "reviews",
      "account",
    ]);
  });
  it("has unique anchors, and every question has a name and its answer as words", () => {
    const ids = topics.flatMap((t) => [t.id, ...t.items.map((i) => i.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of topics.flatMap((t) => t.items)) {
      expect(item.question.trim().endsWith("?")).toBe(true);
      expect(item.text.length).toBeGreaterThan(30);
    }
  });
  it("opens the first question for /help#delivery and the named one for a question anchor", () => {
    expect(questionForAnchor(topics, "#delivery")).toBe("delivery-how");
    expect(questionForAnchor(topics, "#buying-pin")).toBe("buying-pin");
  });
  it("keeps the wording, numbers from the app's own defaults included", () => {
    const text = topics.flatMap((t) => t.items.map((i) => i.text)).join("\n");
    expect(text).toContain("DeluluMart is a pretend store.");
    expect(text).toContain("Your Delulu Card number is shown, never typed.");
    expect(text).toContain("A price in your cart is a convenience, not a promise");
    expect(text).toMatch(/Standard delivery usually costs ₹[\d.,]+ per seller/);
    expect(text).toMatch(/A code has \d+ digits, lasts \d+ minutes/);
    expect(text).toContain('"Was" price');
  });
  it("makes FAQPage data from the visible questions and answers only", () => {
    const entries = topics.flatMap((t) => t.items.map((i) => ({ question: i.question, answer: i.text })));
    const data = faqJsonLd(entries);
    expect(data.mainEntity).toHaveLength(entries.length);
    expect(data.mainEntity.every((q) => q.acceptedAnswer.text.length > 0)).toBe(true);
    expect(JSON.stringify(data)).not.toContain("<");
  });
});

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { type FaqTopic, filterTopics, matchesQuery, plainText, questionForAnchor } from "./faq";

const topics: FaqTopic[] = [
  {
    id: "delivery",
    title: "Delivery and tracking",
    items: [
      {
        id: "delivery-how",
        question: "How does delivery work?",
        text: "Each seller ships on its own.",
        answer: null,
      },
      {
        id: "delivery-cost",
        question: "What does it cost?",
        text: "Standard usually costs a little.",
        answer: null,
      },
    ],
  },
  {
    id: "reviews",
    title: "Reviews",
    items: [{ id: "reviews-who", question: "Who can review?", text: "Only an owner.", answer: null }],
  },
];

describe("plainText", () => {
  it("reads the words of an element tree, with a space between blocks and none before punctuation", () => {
    const tree = createElement(
      "div",
      null,
      createElement("p", null, "Pay with ", createElement("a", { href: "/x" }, "Payments"), " now."),
      createElement("ul", null, createElement("li", null, "One"), createElement("li", null, 2)),
      createElement(() => null, { title: "Never type real payment details" }),
    );
    expect(plainText(tree)).toBe("Pay with Payments now. One 2 Never type real payment details");
  });
});

describe("FAQ search", () => {
  it("matches every word in the question or the answer, ignoring case", () => {
    expect(matchesQuery(topics[0]?.items[1] ?? { question: "", text: "" }, "STANDARD cost")).toBe(true);
    expect(matchesQuery(topics[0]?.items[1] ?? { question: "", text: "" }, "standard refund")).toBe(false);
    expect(matchesQuery(topics[0]?.items[0] ?? { question: "", text: "" }, "  ")).toBe(true);
  });
  it("keeps only matching questions and drops empty topics", () => {
    const found = filterTopics(topics, "owner");
    expect(found.map((t) => t.id)).toEqual(["reviews"]);
    expect(filterTopics(topics, "").flatMap((t) => t.items)).toHaveLength(3);
    expect(filterTopics(topics, "zzz")).toEqual([]);
  });
});

describe("FAQ anchors", () => {
  it("opens the first question of a topic and the question an anchor names", () => {
    expect(questionForAnchor(topics, "#delivery")).toBe("delivery-how");
    expect(questionForAnchor(topics, "#delivery-cost")).toBe("delivery-cost");
    expect(questionForAnchor(topics, "reviews")).toBe("reviews-who");
  });
  it("opens nothing for an empty or unknown anchor", () => {
    expect(questionForAnchor(topics, "")).toBeNull();
    expect(questionForAnchor(topics, "#")).toBeNull();
    expect(questionForAnchor(topics, "#nope")).toBeNull();
  });
});

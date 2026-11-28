"use client";

import { FaqItem, FormField, InfoSection, Input, PageContents } from "@delulu/ui";
import { useCallback, useEffect, useState } from "react";
import { type FaqTopic, filterTopics, questionForAnchor } from "../../_lib/faq";

/**
 * The help centre as accordions grouped by topic, with a "Search help" box that filters the
 * questions as you type (every word must appear in the question or its answer). Each topic keeps
 * its own anchor (/help#delivery opens its first question) and each question has one too
 * (/help#delivery-cost opens that question). Searching opens the matching questions. Everything
 * works from the text it is given: no requests, nothing stored.
 */
export function FaqBrowser({ topics }: { topics: readonly FaqTopic[] }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const openFromAddress = useCallback(() => {
    const hash = window.location.hash;
    const target = questionForAnchor(topics, hash);
    if (target === null) return;
    // an address that names a question shows it even when a search had hidden it
    setQuery("");
    setOpen((current) => new Set(current).add(target));
    // the browser scrolled before the answer opened; scroll again to where the anchor now is
    requestAnimationFrame(() => document.getElementById(hash.slice(1))?.scrollIntoView());
  }, [topics]);

  useEffect(() => {
    openFromAddress();
    window.addEventListener("hashchange", openFromAddress);
    return () => window.removeEventListener("hashchange", openFromAddress);
  }, [openFromAddress]);

  const shown = filterTopics(topics, query);
  const count = shown.reduce((total, topic) => total + topic.items.length, 0);
  const searching = query.trim() !== "";

  function search(next: string) {
    setQuery(next);
    if (next.trim() !== "") {
      setOpen(new Set(filterTopics(topics, next).flatMap((topic) => topic.items.map((item) => item.id))));
    }
  }

  function toggle(id: string, value: boolean) {
    setOpen((current) => {
      const next = new Set(current);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-4 md:gap-6">
      <section
        className="flex flex-col gap-1 rounded-lg bg-surface p-4 md:p-6"
        aria-label="Search the help centre"
      >
        <FormField label="Search help" hint="Type a word, such as delivery, PIN or coupon.">
          {(control) => (
            <Input
              {...control}
              type="search"
              value={query}
              autoComplete="off"
              onChange={(event) => search(event.target.value)}
              className="max-w-reading"
            />
          )}
        </FormField>
        <p role="status" className="min-h-6 text-sm text-fg-muted">
          {searching
            ? count === 0
              ? "No questions match."
              : `${count} ${count === 1 ? "question matches" : "questions match"}.`
            : ""}
        </p>
      </section>

      <PageContents items={shown.map((topic) => ({ label: topic.title, href: `#${topic.id}` }))} />

      {shown.map((topic) => (
        <InfoSection key={topic.id} id={topic.id} title={topic.title}>
          <div className="flex flex-col">
            {topic.items.map((item) => (
              <FaqItem
                key={item.id}
                id={item.id}
                question={item.question}
                open={open.has(item.id)}
                onOpenChange={(value) => toggle(item.id, value)}
              >
                {item.answer}
              </FaqItem>
            ))}
          </div>
        </InfoSection>
      ))}

      {shown.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg bg-surface p-4 md:p-6">
          <p>Nothing in the help centre matches &quot;{query.trim()}&quot;. Try fewer or different words.</p>
          <button
            type="button"
            onClick={() => setQuery("")}
            className="inline-flex min-h-touch items-center rounded-md text-action underline"
          >
            Clear search
          </button>
        </div>
      ) : null}
    </div>
  );
}

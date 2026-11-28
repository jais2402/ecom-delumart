"use client";

import { announcementText } from "@delulu/core";
import { Alert } from "@delulu/ui";
import Link from "next/link";
import { useEffect, useState } from "react";
import { type AnnouncementItem, formatWhen } from "../_lib/admin-actions";
import { loadAnnouncements, loadStoreNews, type StoreNewsItem } from "../_lib/announcements";

/**
 * In-app announcements (PRD R7; decision #27): the Super Admin's store news (free text with an
 * optional link to a page of this site), then the automatic notices of a fee that changed for new
 * orders. Public data from GET /api/v1/announcements (no reason, no person, no time of the news).
 * Shows nothing when there is nothing to announce or the request fails.
 */
export function AnnouncementBanner() {
  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [news, setNews] = useState<StoreNewsItem | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([loadAnnouncements(), loadStoreNews()]).then(([nextItems, nextNews]) => {
      if (!live) return;
      setItems(nextItems);
      setNews(nextNews);
    });
    return () => {
      live = false;
    };
  }, []);
  if (items.length === 0 && news === null) return null;
  return (
    <Alert tone="info" title="Store news" className="mb-4">
      {news === null ? null : (
        <p className="break-words">
          {news.text}
          {news.link === null ? null : (
            <>
              {" "}
              <Link
                href={news.link}
                className="font-medium text-action underline underline-offset-2 hover:text-action-hover"
              >
                Find out more
              </Link>
            </>
          )}
        </p>
      )}
      {items.length === 0 ? null : (
        <>
          <ul aria-label="Changes for new orders" className={`list-disc pl-5${news === null ? "" : " mt-2"}`}>
            {items.map((item) => (
              <li key={item.id} className="break-words">
                {announcementText(item.key, item.value)}{" "}
                <span className="text-fg-muted">From {formatWhen(item.effectiveFrom)}.</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-fg-muted">
            Orders you have already placed keep the price they were placed at.
          </p>
        </>
      )}
    </Alert>
  );
}

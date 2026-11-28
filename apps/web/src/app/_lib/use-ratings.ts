"use client";

import { REVIEW_RULES } from "@delulu/core";
import { useEffect, useState } from "react";
import { api } from "./api";
import type { RatingsById } from "./ratings";

interface SummariesResponse {
  items: { productId: string; count: number; averageTenths: number }[];
}

/**
 * Public review summaries for the products of a rail the browser assembles itself (recently
 * viewed, saved, deals): ONE request per REVIEW_RULES.summaryMax ids to the public, cacheable
 * review-summaries route, never one per product. Products with no public reviews are left out, and
 * a failed read leaves the rail without ratings (they are an extra, never a reason to hide cards).
 */
export function useRatings(productIds: readonly string[]): RatingsById {
  const [ratings, setRatings] = useState<RatingsById>({});
  const key = [...new Set(productIds)].sort().join(",");
  useEffect(() => {
    if (key === "") {
      setRatings({});
      return;
    }
    let cancelled = false;
    const ids = key.split(",");
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += REVIEW_RULES.summaryMax) {
      chunks.push(ids.slice(i, i + REVIEW_RULES.summaryMax));
    }
    Promise.all(
      chunks.map((chunk) => api<SummariesResponse>(`/api/v1/review-summaries?productIds=${chunk.join(",")}`)),
    )
      .then((pages) => {
        if (cancelled) return;
        const next: Record<string, { count: number; averageTenths: number }> = {};
        for (const page of pages) {
          for (const item of page.items) {
            if (item.count > 0)
              next[item.productId] = { count: item.count, averageTenths: item.averageTenths };
          }
        }
        setRatings(next);
      })
      .catch(() => {
        // ratings are an extra; the cards still show
      });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return ratings;
}

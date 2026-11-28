"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import type { ProductReviewsResponse } from "./reviews";

/**
 * The first page of a product's public reviews (newest first) from the public, cacheable route.
 * The rating line and the Reviews card both read it; one request is shared between them. Nothing
 * private is involved. `null` while loading or when the read fails, so callers draw nothing then.
 */
const inflight = new Map<string, Promise<ProductReviewsResponse>>();

export function useProductReviews(productId: string): ProductReviewsResponse | null {
  const [data, setData] = useState<ProductReviewsResponse | null>(null);
  useEffect(() => {
    let cancelled = false;
    let request = inflight.get(productId);
    if (!request) {
      request = api<ProductReviewsResponse>(`/api/v1/products/${productId}/reviews?page=1`);
      inflight.set(productId, request);
      // a later visit reads again; only the two readers of this page share the request
      const forget = () => setTimeout(() => inflight.delete(productId), 1000);
      request.then(forget, forget);
    }
    request
      .then((response) => {
        if (!cancelled) setData(response);
      })
      .catch(() => {
        // the summary is an extra; the reviews section below reports its own errors
      });
    return () => {
      cancelled = true;
    };
  }, [productId]);
  return data;
}

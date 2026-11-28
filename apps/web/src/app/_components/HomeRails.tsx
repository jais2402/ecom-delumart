"use client";

import { ProductRail } from "@delulu/ui";
import { useMemo } from "react";
import { deriveHandPicked, type HandPickedTab } from "../_lib/home-rails";
import type { RatingsById } from "../_lib/ratings";
import { usePublicCatalog } from "../_lib/use-public-catalog";
import { HandPicked } from "./HandPicked";
import { RecentlyViewedRail } from "./RecentlyViewed";
import { SavedForLaterRail } from "./SavedForLater";

/**
 * The home page's product sections after the promises: "Hand-picked for you" with its tabs, then
 * the two personal rails, each drawn only when it has something: "Saved for later" (signed in) and
 * "Recently viewed" (this browser only). The server derives the tabs from the catalogue it already
 * read; if the page was built without products, the browser reads the public catalogue instead and
 * derives the same tabs (see usePublicCatalog).
 */
export function HomeRails({
  tabs: initialTabs,
  ratings = {},
}: {
  tabs: readonly HandPickedTab[];
  ratings?: RatingsById;
}) {
  const seeded = initialTabs.length > 0;
  // when seeded, hand the hook something non-empty so it does not fetch
  const { products, loading } = usePublicCatalog(seeded ? (initialTabs[0]?.products ?? []) : []);
  const tabs = useMemo(
    () => (seeded ? initialTabs : deriveHandPicked(products)),
    [seeded, initialTabs, products],
  );

  if (loading) return <ProductRail title="Hand-picked for you" items={[]} loading />;
  if (tabs.length === 0) {
    return (
      <ProductRail
        title="Hand-picked for you"
        items={[]}
        emptyText="The shelves are being restocked. Check back soon."
      />
    );
  }
  return (
    <>
      <HandPicked tabs={tabs} ratings={ratings} />
      <SavedForLaterRail />
      <RecentlyViewedRail />
    </>
  );
}

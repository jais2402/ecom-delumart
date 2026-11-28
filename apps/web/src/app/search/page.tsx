import type { Metadata } from "next";
import { Suspense } from "react";
import { ShopShell } from "../_components/ShopShell";
import { loadCatalog, loadRatings } from "../_lib/catalog-server";
import { SearchResults } from "./SearchResults";

/** Search results are not indexed (they are endless and thin); the canonical is the bare search page. */
export const metadata: Metadata = {
  title: "Search",
  robots: { index: false, follow: true },
  alternates: { canonical: "/search" },
};

/** Public: the query is read in the browser, so the HTML is the same for everyone. */
export default async function SearchPage() {
  const products = await loadCatalog();
  // one batched read of the public review summaries for every product the results could show
  const ratings = await loadRatings(products.map((product) => product.id));
  return (
    <ShopShell>
      <Suspense fallback={null}>
        <SearchResults products={products} ratings={ratings} />
      </Suspense>
    </ShopShell>
  );
}

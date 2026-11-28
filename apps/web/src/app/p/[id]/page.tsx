import { formatInrCompact } from "@delulu/core";
import {
  Breadcrumbs,
  DisclosurePanel,
  Heading,
  PackageIcon,
  ProductGallery,
  RoundIconRow,
  SparklesIcon,
  StockBadge,
  StoreIcon,
  TagIcon,
  Text,
  TruckIcon,
  ZapIcon,
} from "@delulu/ui";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { siteOrigin } from "@/server/site-origin";
import { BuyPanel } from "../../_components/BuyPanel";
import { JsonLd } from "../../_components/JsonLd";
import { ProductRatingLine } from "../../_components/ProductRatingLine";
import { ProductReviewsCard } from "../../_components/ProductReviewsCard";
import { RecentlyViewedRail, RecentlyViewedRecorder } from "../../_components/RecentlyViewed";
import { RelatedRail } from "../../_components/RelatedRail";
import { RecoveryScreen } from "../../_components/recovery/RecoveryScreen";
import { ProductReviews } from "../../_components/reviews/ProductReviews";
import { SaveToggle } from "../../_components/SaveToggle";
import { ShopShell } from "../../_components/ShopShell";
import { ProductSafetyActions } from "../../_components/safety/ProductSafetyActions";
import { TrackEvent } from "../../_components/TrackEvent";
import { categoryName, stockStateOf, storeNameOf } from "../../_lib/catalog";
import { loadCatalog, loadProduct, loadProductPage, loadRatings } from "../../_lib/catalog-server";
import { motifOfCategory } from "../../_lib/category-style";
import { parsePaise } from "../../_lib/money";
import { PRODUCT_PAGE_CONFIG } from "../../_lib/product-page-config";
import { photoSrcOf } from "../../_lib/product-photos";
import {
  breadcrumbJsonLd,
  metaDescription,
  productImageUrl,
  productJsonLd,
  socialTags,
} from "../../_lib/seo";
import { arrivalPhrase } from "../../_lib/speeds";

/** Public. Ownership and balance are added in the browser by BuyPanel. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const product = await loadProduct(id);
  if (!product) return { title: "Product" };
  const description = metaDescription(product.hook ?? product.description);
  const origin = siteOrigin();
  return {
    title: product.name,
    description,
    alternates: { canonical: `/p/${product.id}` },
    ...socialTags({
      title: product.name,
      description,
      path: `/p/${product.id}`,
      image: origin ? productImageUrl(origin, product) : undefined,
    }),
  };
}

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const page = await loadProductPage(id);
  if (!page) notFound();
  if (page.status === "UNAVAILABLE") {
    return (
      <RecoveryScreen
        title="No longer available"
        message="This product is not on sale any more. Anyone who already bought it keeps it. Search for something similar, or pick a department."
      />
    );
  }
  const product = page.product;
  // the same department's other products, from the public catalogue read the category page also uses
  const related = (await loadCatalog(product.category))
    .filter((other) => other.id !== product.id && other.available)
    .slice(0, PRODUCT_PAGE_CONFIG.relatedCount);
  // one batched read of the public summaries: this product's (for the structured data) and the related rail's
  const ratings = await loadRatings([product.id, ...related.map((other) => other.id)]);
  const origin = siteOrigin();
  const stock = stockStateOf(product);
  const shop = storeNameOf(product);
  const saving =
    product.referencePricePaise && parsePaise(product.referencePricePaise) > parsePaise(product.pricePaise)
      ? parsePaise(product.referencePricePaise) - parsePaise(product.pricePaise)
      : null;

  return (
    <ShopShell>
      {origin ? (
        <>
          <JsonLd
            data={productJsonLd({
              origin,
              product,
              shopName: shop,
              categoryName: categoryName(product.category),
              rating: ratings[product.id],
            })}
          />
          <JsonLd
            data={breadcrumbJsonLd(origin, [
              { name: "Home", path: "/" },
              { name: categoryName(product.category), path: `/c/${product.category}` },
              { name: product.name },
            ])}
          />
        </>
      ) : null}
      <TrackEvent name="product_view" props={{ productId: product.id }} />
      <RecentlyViewedRecorder productId={product.id} />
      <Breadcrumbs
        items={[
          { label: "Home", href: "/" },
          { label: categoryName(product.category), href: `/c/${product.category}` },
          { label: product.name },
        ]}
      />
      {/* room under the content for the fixed price bar on phones */}
      <div className="mt-6 flex flex-col gap-4 pb-32 md:gap-6 md:pb-0">
        <ProductGallery
          imageSrc={photoSrcOf(product)}
          hue={product.templateId}
          seed={product.name}
          motif={motifOfCategory(product.category)}
          alt={product.altText}
          badge={categoryName(product.category)}
        />
        <div className="grid items-start gap-4 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] md:gap-6">
          <div className="flex min-w-0 flex-col gap-4 md:gap-6">
            <section
              aria-label="About this product"
              className="flex flex-col gap-4 rounded-lg bg-surface p-4 md:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <Heading level={1} size="lg" className="text-2xl font-bold break-words md:text-4xl">
                  {product.name}
                </Heading>
                <SaveToggle productId={product.id} name={product.name} round />
              </div>
              <ProductRatingLine productId={product.id} />
              {product.hook ? <Text muted>{product.hook}</Text> : null}
              <ul className="flex flex-col gap-3 border-t border-border pt-4">
                <li>
                  <RoundIconRow
                    icon={StoreIcon}
                    title="Sold by"
                    text={
                      product.storeHandle ? (
                        <a
                          className="inline-flex min-h-touch items-center text-action underline"
                          href={`/store/${product.storeHandle}`}
                        >
                          {shop}
                        </a>
                      ) : (
                        shop
                      )
                    }
                  />
                </li>
                <li>
                  <RoundIconRow icon={PackageIcon} title="Availability" text={<StockBadge {...stock} />} />
                </li>
                <li>
                  <RoundIconRow
                    icon={TruckIcon}
                    title="Delivery options"
                    text={
                      product.zap ? "Standard or Zap, chosen at checkout" : "Standard, chosen at checkout"
                    }
                  />
                </li>
                {product.edition ? (
                  <li>
                    <RoundIconRow
                      icon={SparklesIcon}
                      title="Exclusive edition"
                      text={`${product.edition.issued} of ${product.edition.supply} issued. The supply is fixed and will never grow.`}
                    />
                  </li>
                ) : null}
              </ul>
            </section>
            <DisclosurePanel title="Description">
              <Text muted>{product.description}</Text>
            </DisclosurePanel>
            <DisclosurePanel title="Delivery">
              <ul aria-label="Delivery and availability" className="flex flex-col gap-4">
                <li>
                  <RoundIconRow
                    icon={TruckIcon}
                    title="Standard delivery"
                    text={`Arrives in ${arrivalPhrase("STANDARD")}.`}
                    status="Always available"
                  />
                </li>
                <li>
                  {product.zap ? (
                    <RoundIconRow
                      icon={ZapIcon}
                      title="Zap delivery"
                      text={`Arrives in ${arrivalPhrase("ZAP")}.`}
                      status="Available for this product"
                    />
                  ) : (
                    <RoundIconRow
                      icon={ZapIcon}
                      title="Delivery speed"
                      text="You choose the delivery speed at checkout."
                    />
                  )}
                </li>
                {saving !== null ? (
                  <li>
                    <RoundIconRow
                      icon={TagIcon}
                      title="On sale"
                      text={`You save ${formatInrCompact(saving)} on the usual price.`}
                    />
                  </li>
                ) : null}
              </ul>
            </DisclosurePanel>
          </div>
          <div className="flex min-w-0 flex-col gap-4 md:gap-6">
            <BuyPanel product={product} />
            <ProductReviewsCard productId={product.id} />
            <ProductSafetyActions
              productId={product.id}
              productName={product.name}
              companyId={product.sellerKey && product.sellerKey !== "SEED" ? product.sellerKey : null}
              shopName={shop}
            />
          </div>
        </div>
        {/* Ratings and reviews (decisions.md #14): self-contained, below the description */}
        <ProductReviews productId={product.id} />
        <RelatedRail products={related} ratings={ratings} seeAllHref={`/c/${product.category}`} />
        <RecentlyViewedRail excludeId={product.id} />
      </div>
    </ShopShell>
  );
}

import { formatInrCompact, STARTING_GRANT_PAISE } from "@delulu/core";
import {
  BrandStory,
  CategoryIconRow,
  CreatorBand,
  Heading,
  HeroCarousel,
  HomeLayout,
  HowItWorks,
  LockIcon,
  PackageIcon,
  PromiseMarquee,
  PromoBento,
  ShieldCheckIcon,
  ShopLogoRow,
  TruckIcon,
} from "@delulu/ui";
import type { Metadata } from "next";
import { siteOrigin } from "@/server/site-origin";
import { CATEGORIES } from "../data/seed-catalog";
import { HomeRails } from "./_components/HomeRails";
import { HotPicks } from "./_components/HotPicks";
import { JsonLd } from "./_components/JsonLd";
import { ShopShell } from "./_components/ShopShell";
import { categoryName, storeNameOf } from "./_lib/catalog";
import { loadCatalog, loadRatings } from "./_lib/catalog-server";
import { CATEGORY_LINKS, motifOfCategory } from "./_lib/category-style";
import { HOME_CONFIG } from "./_lib/home-config";
import {
  deriveHandPicked,
  deriveHotPicks,
  pickHeroProducts,
  representativeOf,
  topShops,
} from "./_lib/home-rails";
import { photoSrcOf } from "./_lib/product-photos";
import { siteJsonLd, socialTags } from "./_lib/seo";
import { arrivalPhrase } from "./_lib/speeds";

const TITLE = "Buy things that don't exist";
const DESCRIPTION =
  "Start with ₹100 crore of fictional money. Browse DeluluMart Originals and independent creator shops.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  ...socialTags({ title: TITLE, description: DESCRIPTION, path: "/" }),
};

/** Hue of the generated art when a category has no product to stand for it. */
const FALLBACK_HUE = 265;

const TRUST = [
  { icon: TruckIcon, title: "Delivery in minutes", text: `Zap arrives in ${arrivalPhrase("ZAP")}.` },
  { icon: PackageIcon, title: "Independent shops", text: "Creators sell beside DeluluMart Originals." },
  { icon: LockIcon, title: "Secure checkout", text: "Every payment is confirmed with your PIN." },
  { icon: ShieldCheckIcon, title: "Private by design", text: "Sellers never see your delivery address." },
] as const;

const GRANT = formatInrCompact(STARTING_GRANT_PAISE);

const STEPS = [
  { title: "Create your account", text: `Sign up and a ${GRANT} welcome balance is added to your wallet.` },
  {
    title: "Choose and pay",
    text: "Add products to your cart and pay with your card or bank balance, confirmed with your PIN.",
  },
  { title: "Track your delivery", text: "Pick Standard, Express or Zap and follow your order to the door." },
] as const;

/** Panel colours the product slides take in turn after the welcome slide. */
const SLIDE_TONES = ["warm", "soft", "brand"] as const;

/** Public page; it never contains anything about a signed-in person (rendered per request for the CSP nonce). */
export default async function HomePage() {
  const catalog = await loadCatalog();
  const heroProducts = pickHeroProducts(catalog);
  const hotPicks = deriveHotPicks(catalog);
  const handPicked = deriveHandPicked(catalog);
  // one batched read of the public review summaries for every product the rails show
  const ratings = await loadRatings([
    ...hotPicks.map((product) => product.id),
    ...handPicked.flatMap((tab) => tab.products.map((product) => product.id)),
  ]);

  // a category is pictured by a product that has a photo when it has one, else by its first product
  const withPhotos = catalog.filter((product) => photoSrcOf(product) !== undefined);
  const thumbs = CATEGORY_LINKS.map((category) => {
    const stand = representativeOf(withPhotos, category.slug) ?? representativeOf(catalog, category.slug);
    return {
      ...category,
      hue: stand?.templateId ?? FALLBACK_HUE,
      seed: stand?.name ?? category.slug,
      imageSrc: stand ? photoSrcOf(stand) : undefined,
      count: catalog.filter((product) => product.available && product.category === category.slug).length,
    };
  });

  // figures counted from the catalogue response this page already has; none when it is empty
  const shopCount = new Set(catalog.map(storeNameOf)).size;
  const stats =
    catalog.length === 0
      ? []
      : [
          { label: "Products", value: String(catalog.length) },
          { label: "Categories", value: String(new Set(catalog.map((product) => product.category)).size) },
          { label: shopCount === 1 ? "Shop" : "Shops", value: String(shopCount) },
        ];

  // the promo bento: a deals tile, the busiest department and Zap delivery, each linking to a real page
  const busiest = [...thumbs].sort((a, b) => b.count - a.count)[0];
  const dealStand = hotPicks[0] ?? heroProducts[0];
  const busiestBlurb = CATEGORIES.find((category) => category.slug === busiest?.slug)?.blurb ?? "";
  const zapStand = catalog.find((product) => product.available && product.zap) ?? heroProducts[0];

  const origin = siteOrigin();
  return (
    <ShopShell>
      {origin ? <JsonLd data={siteJsonLd(origin, DESCRIPTION)} /> : null}
      <HomeLayout
        hero={
          <div>
            <Heading level={1} className="sr-only">
              Buy things that don't exist
            </Heading>
            <HeroCarousel
              label="Featured"
              autoplayMs={HOME_CONFIG.hero.autoplayMs}
              slides={[
                {
                  id: "welcome",
                  href: "/sign-in",
                  eyebrow: "New accounts",
                  headline: `${GRANT} welcome balance for every new account`,
                  text: "Create an account and start shopping straight away.",
                  ctaLabel: "Create an account",
                  tone: "brand",
                  hue: thumbs[0]?.hue ?? FALLBACK_HUE,
                  motif: thumbs[0]?.motif ?? "magic",
                  imageSrc: thumbs[0]?.imageSrc,
                },
                ...heroProducts.map((product, index) => ({
                  id: product.id,
                  href: `/p/${product.id}`,
                  eyebrow: categoryName(product.category),
                  headline: product.name,
                  ...(product.hook ? { text: product.hook } : {}),
                  ctaLabel: "Shop now",
                  tone: SLIDE_TONES[index % SLIDE_TONES.length] ?? ("brand" as const),
                  hue: product.templateId,
                  motif: motifOfCategory(product.category),
                  imageSrc: photoSrcOf(product),
                  imageAlt: product.altText,
                })),
              ]}
            />
          </div>
        }
        categories={
          <CategoryIconRow
            id="categories"
            className="scroll-mt-32"
            categories={thumbs.map(({ slug, name, href, motif, count }) => ({
              slug,
              name,
              href,
              motif,
              count,
            }))}
          />
        }
        hot={<HotPicks products={hotPicks} ratings={ratings} />}
        promos={
          <PromoBento
            tall={{
              badge: "Deals",
              title: "Prices below the usual",
              text: "Every reduced price in one place, with the usual price beside it.",
              cta: { label: "See all deals", href: "/deals" },
              tone: "pink",
              art: {
                hue: dealStand?.templateId ?? FALLBACK_HUE,
                seed: dealStand?.name ?? "deals",
                motif: dealStand ? motifOfCategory(dealStand.category) : "luxury",
                imageSrc: dealStand ? photoSrcOf(dealStand) : undefined,
              },
            }}
            side={[
              {
                badge: "Department",
                title: busiest ? busiest.name : "Shop by department",
                text: busiestBlurb || "Browse the whole range by department.",
                cta: { label: "Shop the department", href: busiest ? busiest.href : "/#categories" },
                tone: "blue",
                art: {
                  hue: busiest?.hue ?? FALLBACK_HUE,
                  seed: busiest?.seed ?? "department",
                  motif: busiest?.motif ?? "magic",
                  imageSrc: busiest?.imageSrc,
                },
              },
              {
                badge: "Zap",
                title: "Delivery in minutes with Zap",
                text: `Choose Zap at checkout on eligible products and get your order in ${arrivalPhrase("ZAP")}.`,
                cta: { label: "How delivery works", href: "/help#delivery" },
                tone: "amber",
                art: {
                  hue: zapStand?.templateId ?? FALLBACK_HUE,
                  seed: zapStand?.name ?? "zap",
                  motif: zapStand ? motifOfCategory(zapStand.category) : "tech",
                  imageSrc: zapStand ? photoSrcOf(zapStand) : undefined,
                },
              },
            ]}
          />
        }
        promises={
          <div className="flex flex-col gap-4">
            <PromiseMarquee items={TRUST} label="Good to know" />
            <ShopLogoRow
              shops={topShops(catalog).map((shop) => ({
                name: shop.name,
                href: shop.handle ? `/store/${shop.handle}` : undefined,
              }))}
            />
          </div>
        }
        story={
          <BrandStory
            title="Shop the whole range in one place."
            text="DeluluMart brings DeluluMart Originals and independent creator shops into one catalogue. Browse by category, choose Standard, Express or Zap delivery at checkout and confirm every payment with your PIN. Sellers never see your delivery address."
            stats={stats}
          />
        }
        steps={<HowItWorks title="How shopping works." lead="Three steps." steps={STEPS} />}
        creator={
          <CreatorBand
            title="Got something to sell?"
            text="Open a shop on DeluluMart, list your products and start earning."
            cta={{ label: "Start selling", href: "/sell" }}
          />
        }
      >
        <HomeRails tabs={handPicked} ratings={ratings} />
      </HomeLayout>
    </ShopShell>
  );
}

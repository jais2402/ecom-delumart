import { Truck, Zap } from "lucide-react";
import { type ComponentPropsWithRef, type ReactNode, useId } from "react";
import { Heading, type HeadingLevel } from "../../atoms/Heading";
import { Icon } from "../../atoms/Icon";
import { Price } from "../../atoms/Price";
import type { ProductArtMotif } from "../../atoms/ProductArt";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";
import type { StockState } from "../../molecules/StockBadge";

export type ProductCardProps = Omit<ComponentPropsWithRef<"article">, "children"> & {
  href: string;
  name: string;
  /** An optional one-line note in small grey under the name (a seller's tagline in previews, a status). Shop cards leave it out. */
  hook?: string;
  hue: number;
  /** Seed for the generated art; defaults to the name. */
  artSeed?: string;
  /** Which object the generated art draws; normally from the product's category. */
  motif?: ProductArtMotif;
  /** A photo from our own origin. When absent the generated art is drawn. */
  imageSrc?: string | undefined;
  /** Description of the imagined product photo. */
  imageAlt?: string;
  pricePaise: bigint;
  /** The usual price, shown struck through with "Was" text for screen readers. Never invented; the sale sticker and sale-coloured price appear only when it is above the current price. */
  referencePricePaise?: bigint;
  storeName: string;
  stock?: StockState;
  zapEligible?: boolean;
  /** Semantic level of the product name; pick the level below the surrounding heading. */
  headingLevel?: HeadingLevel;
  /**
   * The controls under the price: normally the "Add to cart" pill. They sit above the card's
   * stretched link, so each stays clickable and keyboard reachable.
   */
  actions?: ReactNode;
  /** The save heart, drawn in a corner of the picture (top-right), above the stretched link. */
  save?: ReactNode;
  /**
   * The delivery line with a truck icon. `standardArrival` is the configured arrival time for
   * standard delivery; `zapReady`, given only for Zap-eligible products, replaces it. Nothing is
   * drawn without this prop.
   */
  delivery?: { standardArrival: string; zapReady?: string };
  /** The rating line under the name (a `CardRating`). Nothing is drawn when absent: a product with no public reviews has none. */
  rating?: ReactNode;
  /** "card" (default): the picture above the text. "row": a small picture beside the text, for list views. */
  layout?: "card" | "row";
};

/** The words of the tag on the picture: a state the data has, or nothing. Zap eligibility is the fallback when no delivery line says it. */
function tagOf(stock: StockState | undefined, zapEligible: boolean): ReactNode {
  if (stock?.state === "sold-out") return "Sold out";
  if (stock?.state === "low") return `Only ${stock.count} left`;
  if (stock?.state === "edition") return `Edition #${stock.number} of ${stock.of}`;
  if (zapEligible) {
    return (
      <>
        <Icon icon={Zap} size={12} />
        Zap
      </>
    );
  }
  return null;
}

/**
 * A flat product card: the picture on a soft backdrop with a small tag at its top-left (a real
 * state only: sold out, low stock, an edition number, or Zap), a "Sale" tag at its bottom-left
 * only for a real reference price, and the save heart at its top-right; then the store in small
 * grey, the name over two lines, the bold price (with the struck-through "Was" price and the
 * percentage saved when on sale) and the "Add to cart" pill. The whole card is one link named
 * after the product.
 */
export function ProductCard({
  href,
  name,
  hook,
  hue,
  artSeed,
  motif,
  imageSrc,
  imageAlt,
  pricePaise,
  referencePricePaise,
  storeName,
  stock,
  zapEligible = false,
  headingLevel = 3,
  actions,
  save,
  delivery,
  rating,
  layout = "card",
  className,
  ...props
}: ProductCardProps) {
  const row = layout === "row";
  const uid = useId();
  const nameId = `${uid}-name`;
  const priceId = `${uid}-price`;
  const sellerId = `${uid}-seller`;
  const tag = tagOf(stock, zapEligible && !delivery);
  const saving =
    referencePricePaise !== undefined && referencePricePaise > pricePaise
      ? referencePricePaise - pricePaise
      : undefined;
  const reduced = saving !== undefined;
  // a whole-number percentage for display only; bigint division, so no float touches money
  const percentOff =
    saving !== undefined && referencePricePaise !== undefined
      ? Number((saving * 100n) / referencePricePaise)
      : 0;
  return (
    <article
      className={cn(
        "group relative flex h-full gap-2 rounded-lg focus-within:outline focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-focus",
        row ? "flex-row items-start gap-4" : "flex-col",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-lg bg-surface-raised",
          row && "w-24 shrink-0 sm:w-40",
        )}
      >
        <ProductPicture
          imageSrc={imageSrc}
          hue={hue}
          seed={artSeed ?? name}
          alt={imageAlt ?? ""}
          motif={motif}
          className="rounded-lg transition-opacity duration-fast group-hover:opacity-90"
        />
        {tag ? (
          <p className="pointer-events-none absolute top-2 left-2 inline-flex items-center gap-1 rounded-sm bg-accent-soft px-2 py-1 font-body text-xs font-bold text-accent">
            {tag}
          </p>
        ) : null}
        {saving !== undefined ? (
          <p
            data-testid="sale-tag"
            className="pointer-events-none absolute bottom-2 left-2 rounded-sm bg-accent px-2 py-1 font-body text-xs font-bold text-fg-on-accent"
          >
            Sale
          </p>
        ) : null}
        {save ? <div className="absolute top-2 right-2 z-10">{save}</div> : null}
      </div>
      <div className={cn("flex min-w-0 flex-col gap-2", row ? "flex-1 gap-1" : "contents")}>
        <p id={sellerId} className="truncate text-sm text-fg-muted">
          <span className="sr-only">Sold by </span>
          {storeName}
        </p>
        <Heading
          level={headingLevel}
          size="sm"
          id={nameId}
          className="-mt-1 line-clamp-2 min-h-12 text-base font-normal tracking-normal"
        >
          <a
            href={href}
            aria-labelledby={nameId}
            aria-describedby={`${priceId} ${sellerId}`}
            className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
          >
            {name}
          </a>
        </Heading>
        {hook ? <p className="line-clamp-1 text-sm text-fg-muted">{hook}</p> : null}
        {rating ? <div className="text-sm">{rating}</div> : null}
        <p id={priceId} className="flex flex-wrap items-baseline gap-x-2">
          <Price
            amountPaise={pricePaise}
            className={cn("text-xl font-bold", reduced ? "text-accent" : "text-fg")}
          />
          {reduced && referencePricePaise !== undefined ? (
            <>
              <span className="text-fg-muted">
                <span className="sr-only">Was </span>
                <Price
                  amountPaise={referencePricePaise}
                  className="text-sm font-normal text-fg-muted line-through"
                />
              </span>
              {percentOff > 0 ? (
                <span className="text-sm font-bold text-accent">
                  {percentOff}% <span className="font-normal">off</span>
                </span>
              ) : null}
            </>
          ) : null}
        </p>
        {actions ? (
          <div className="relative z-10 flex items-center gap-2 [&>*]:min-w-0 [&>*]:flex-1">{actions}</div>
        ) : null}
        {delivery ? (
          <div className="flex items-start gap-2 text-sm text-fg">
            <Icon icon={Truck} size={18} className="mt-0.5 shrink-0" />
            {delivery.zapReady ? (
              <p className="font-bold">{delivery.zapReady}</p>
            ) : (
              <p>
                Standard delivery
                <span className="block font-bold">{delivery.standardArrival}</span>
              </p>
            )}
          </div>
        ) : null}
      </div>
    </article>
  );
}

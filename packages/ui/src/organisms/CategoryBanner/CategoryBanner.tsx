import type { ComponentPropsWithRef } from "react";
import { Heading } from "../../atoms/Heading";
import type { ProductArtMotif } from "../../atoms/ProductArt";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";

export type CategoryBannerProps = Omit<ComponentPropsWithRef<"header">, "children"> & {
  name: string;
  blurb: string;
  /** How many products the page lists. */
  count: number;
  hue: number;
  seed: string;
  motif: ProductArtMotif;
  /** A representative product photo from our own origin; generated art when absent. */
  imageSrc?: string | undefined;
};

/** The top of a category page: the name as the page's h1, a line, the product count, and the category's own picture. */
export function CategoryBanner({
  name,
  blurb,
  count,
  hue,
  seed,
  motif,
  imageSrc,
  className,
  ...props
}: CategoryBannerProps) {
  return (
    <header
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-4 overflow-hidden rounded-xl bg-action-soft p-5 md:grid-cols-[minmax(0,1fr)_11rem] md:gap-8 md:p-8",
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-col items-start gap-2">
        <Heading level={1} size="xl">
          {name}
        </Heading>
        <p className="max-w-reading font-body text-base text-fg-muted">{blurb}</p>
        <p className="rounded-pill bg-surface px-3 py-1 font-body text-sm font-semibold text-fg">
          {count} {count === 1 ? "product" : "products"}
        </p>
      </div>
      <ProductPicture
        imageSrc={imageSrc}
        alt=""
        hue={hue}
        seed={seed}
        motif={motif}
        eager
        className="rounded-xl"
      />
    </header>
  );
}

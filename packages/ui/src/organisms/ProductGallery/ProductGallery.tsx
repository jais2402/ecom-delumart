import type { ComponentPropsWithRef, ReactNode } from "react";
import { ProductArt, type ProductArtMotif } from "../../atoms/ProductArt";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";

export type ProductGalleryProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  /** The product's real photo (our own origin). When absent the generated art is drawn. */
  imageSrc?: string | undefined;
  /** Description of the main picture. */
  alt: string;
  hue: number;
  seed: string;
  motif?: ProductArtMotif | undefined;
  /** More real photos of the same product, if it has them. Used before any crop. */
  extraImages?: readonly string[];
  /** The small pill on the main picture, e.g. the category name. */
  badge?: ReactNode;
};

/** How the smaller tiles are cut from the one picture: zoom and where the zoom is anchored. */
const CROPS = [
  { zoom: "scale-[1.9]", origin: "origin-top-left" },
  { zoom: "scale-[1.9]", origin: "origin-bottom-right" },
  { zoom: "scale-[1.6]", origin: "origin-center" },
] as const;

const TILE_AREAS = ["md:col-span-1", "md:col-span-1", "md:col-span-2"] as const;

/**
 * A bento photo gallery: one large picture on the left with a small pill on it and three smaller
 * tiles on the right (two small, one wide). From one picture the extra tiles are close-ups of the
 * same picture (or, for generated art, variants of the same object), never another product. Below
 * 768px it is the large picture with a row of the three smaller tiles. Only the large picture is
 * named; the close-ups are decorative.
 */
export function ProductGallery({
  imageSrc,
  alt,
  hue,
  seed,
  motif,
  extraImages = [],
  badge,
  className,
  ...props
}: ProductGalleryProps) {
  const tiles = CROPS.map((crop, index) => {
    const own = extraImages[index];
    return { crop, own };
  });
  return (
    <div
      className={cn(
        "grid grid-cols-3 gap-2 md:grid-cols-4 md:grid-rows-[minmax(0,1fr)_minmax(0,1fr)] md:gap-3",
        className,
      )}
      {...props}
    >
      <div className="relative col-span-3 overflow-hidden rounded-xl bg-surface-raised md:col-span-2 md:row-span-2">
        <ProductPicture
          imageSrc={imageSrc}
          hue={hue}
          seed={seed}
          motif={motif}
          alt={alt}
          eager
          className="rounded-none md:h-full"
        />
        {badge ? (
          <p className="pointer-events-none absolute top-3 left-3 rounded-pill bg-surface px-3 py-1 font-body text-xs font-bold text-fg shadow-raised">
            {badge}
          </p>
        ) : null}
      </div>
      {tiles.map(({ crop, own }, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: three fixed positions in a fixed layout
          key={index}
          className={cn(
            "relative aspect-square overflow-hidden rounded-lg bg-surface-raised md:aspect-auto md:min-h-0 md:rounded-xl",
            TILE_AREAS[index],
          )}
        >
          {own ? (
            <ProductPicture
              imageSrc={own}
              hue={hue}
              seed={seed}
              alt=""
              className="absolute inset-0 size-full rounded-none"
            />
          ) : imageSrc ? (
            <div className={cn("absolute inset-0", crop.zoom, crop.origin)}>
              <ProductPicture
                imageSrc={imageSrc}
                hue={hue}
                seed={seed}
                alt=""
                className="size-full rounded-none"
              />
            </div>
          ) : (
            <ProductArt
              hue={hue + (index + 1) * 12}
              seed={`${seed}:view-${index + 1}`}
              motif={motif}
              alt=""
              className="absolute inset-0 size-full rounded-none"
            />
          )}
        </div>
      ))}
    </div>
  );
}

import type { ComponentPropsWithRef } from "react";
import { CategoryGlyph } from "../../atoms/CategoryGlyph";
import type { ProductArtMotif } from "../../atoms/ProductArt";
import { cn } from "../../lib/cn";

export type CategoryIconTileProps = Omit<ComponentPropsWithRef<"a">, "children"> & {
  name: string;
  motif: ProductArtMotif;
  /** How many products the category really has. Left out of the tile when unknown. */
  count?: number | undefined;
};

/** An outlined round icon with the category's name and its real item count beneath, as one link. */
export function CategoryIconTile({ name, motif, count, className, ...props }: CategoryIconTileProps) {
  return (
    <a
      className={cn(
        "group flex min-h-touch flex-col items-center gap-2 rounded-lg px-1 py-1 text-center font-body text-fg",
        className,
      )}
      {...props}
    >
      <span className="inline-flex size-16 items-center justify-center rounded-pill border border-border-strong text-fg transition-colors duration-fast group-hover:bg-action-soft md:size-20">
        <CategoryGlyph motif={motif} size={28} strokeWidth={1.5} />
      </span>
      <span className="text-sm font-bold">{name}</span>{" "}
      {count === undefined ? null : (
        <span className="-mt-1.5 text-xs text-fg-muted">
          {count} {count === 1 ? "item" : "items"}
        </span>
      )}
    </a>
  );
}

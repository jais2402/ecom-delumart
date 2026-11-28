import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";
import { BentoTile, type BentoTileProps } from "../../molecules/BentoTile";

export type PromoBentoProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  /** The tall tile on the left. */
  tall: Omit<BentoTileProps, "shape">;
  /** The two tiles stacked beside it. */
  side: readonly [Omit<BentoTileProps, "shape">, Omit<BentoTileProps, "shape">];
};

/** A promo bento: one tall tile and two wide tiles stacked beside it (one column on phones). */
export function PromoBento({ tall, side, className, ...props }: PromoBentoProps) {
  return (
    <div className={cn("grid gap-4 md:grid-cols-2 md:gap-6", className)} {...props}>
      <BentoTile {...tall} shape="tall" className="md:row-span-2" />
      {side.map((tile) => (
        <BentoTile key={tile.title} {...tile} shape="wide" />
      ))}
    </div>
  );
}

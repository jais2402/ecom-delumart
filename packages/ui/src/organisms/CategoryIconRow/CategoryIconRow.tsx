import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";
import { CategoryIconTile, type CategoryIconTileProps } from "../../molecules/CategoryIconTile";
import { ScrollRow } from "../../molecules/ScrollRow";

export type CategoryIconItem = CategoryIconTileProps & { slug: string };

export type CategoryIconRowProps = Omit<ComponentPropsWithRef<"nav">, "children"> & {
  categories: readonly CategoryIconItem[];
  /** Names the navigation. */
  label?: string;
};

/** A row of outlined category icons with names and real item counts, scrolling sideways when it does not fit. */
export function CategoryIconRow({
  categories,
  label = "Shop by category",
  className,
  ...props
}: CategoryIconRowProps) {
  return (
    <nav aria-label={label} className={cn("rounded-lg bg-surface p-4 md:p-5", className)} {...props}>
      <ScrollRow label={label} arrowClassName="top-1/3" listClassName="gap-2 md:justify-between md:gap-4">
        {categories.map(({ slug, ...tile }) => (
          <li key={slug} className="w-28 shrink-0 snap-start md:flex-1 md:basis-0">
            <CategoryIconTile {...tile} />
          </li>
        ))}
      </ScrollRow>
    </nav>
  );
}

import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";

export type ShopLogoItem = {
  name: string;
  /** The shop's page. Platform stock has none, so its name is plain text. */
  href?: string | undefined;
};

export type ShopLogoRowProps = Omit<ComponentPropsWithRef<"nav">, "children"> & {
  shops: readonly ShopLogoItem[];
  /** Names the list. */
  label?: string;
};

const wordmark =
  "inline-flex min-h-touch items-center justify-center rounded-lg px-4 font-display text-lg font-bold tracking-tight text-fg-muted";

/**
 * A row of shop names set like a logo row: bold wordmarks in muted ink, each a link to the shop's
 * page where it has one. Names only; no logos are invented.
 */
export function ShopLogoRow({ shops, label = "Shops on DeluluMart", className, ...props }: ShopLogoRowProps) {
  if (shops.length === 0) return null;
  return (
    <nav aria-label={label} className={cn("rounded-lg bg-surface px-4 py-3 md:px-5", className)} {...props}>
      <ul className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 md:justify-between">
        {shops.map((shop) => (
          <li key={shop.name}>
            {shop.href ? (
              <a href={shop.href} className={cn(wordmark, "transition-colors duration-fast hover:text-fg")}>
                {shop.name}
              </a>
            ) : (
              <span className={wordmark}>{shop.name}</span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "../../lib/cn";

export type HomeLayoutProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  /** The wide hero carousel. */
  hero: ReactNode;
  /** The row of category icons. */
  categories: ReactNode;
  /** A first product rail straight after the categories ("Today's hot picks"). Optional. */
  hot?: ReactNode;
  /** The promo bento. */
  promos: ReactNode;
  /** The promise strip and the shop-name row. */
  promises: ReactNode;
  /** The product sections after the promises, in order ("Hand-picked for you", then the personal rails). */
  children: ReactNode;
  /** The brand story panel. */
  story: ReactNode;
  steps: ReactNode;
  creator: ReactNode;
};

/** The storefront home page's vertical rhythm. Slots only; no content of its own. */
export function HomeLayout({
  hero,
  categories,
  hot,
  promos,
  promises,
  children,
  story,
  steps,
  creator,
  className,
  ...props
}: HomeLayoutProps) {
  return (
    <div className={cn("flex flex-col gap-6 md:gap-8", className)} {...props}>
      {hero}
      {categories}
      {hot}
      {promos}
      {promises}
      {children}
      {story}
      {steps}
      {creator}
    </div>
  );
}

import type { ReactNode } from "react";
import { ShopLayout, type ShopLayoutProps } from "../ShopLayout";

export type CheckoutLayoutProps = ShopLayoutProps & {
  /** The page title, e.g. the h1. */
  heading: ReactNode;
  /** The order summary; sticky beside the sections from 1024px, under them on smaller screens. */
  summary: ReactNode;
};

/**
 * One scrolling page: the title, then the section cards on the left and the order summary on the right
 * (sticky from 1024px). Below 1024px the summary follows the sections.
 */
export function CheckoutLayout({ heading, summary, children, ...props }: CheckoutLayoutProps) {
  return (
    <ShopLayout {...props}>
      <div className="flex flex-col gap-4 md:gap-6">
        {heading}
        <div className="grid items-start gap-4 md:gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="flex min-w-0 flex-col gap-4 md:gap-6">{children}</div>
          <aside aria-label="Your order" className="min-w-0 lg:sticky lg:top-24">
            {summary}
          </aside>
        </div>
      </div>
    </ShopLayout>
  );
}

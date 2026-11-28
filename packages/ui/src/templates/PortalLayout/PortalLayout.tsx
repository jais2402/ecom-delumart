import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

export type PortalLayoutProps = {
  /** Sidebar navigation slot, usually a PortalNav. */
  nav: ReactNode;
  /** Optional top bar content, such as the signed-in name. Sits on the band: use band text colours. */
  topBar?: ReactNode;
  children: ReactNode;
  className?: string;
};

const PRODUCT_LABEL = "Partner Portal";

/**
 * The seller centre frame: a band on top, then the grey page ground with a white navigation panel
 * on the left from 768px (a row above the content on phones) and the page beside it.
 */
export function PortalLayout({ nav, topBar, children, className }: PortalLayoutProps) {
  return (
    <div className={cn("flex min-h-screen flex-col bg-bg font-body text-fg", className)}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-touch focus:items-center focus:rounded-pill focus:bg-action focus:px-4 focus:text-fg-on-action"
      >
        Skip to content
      </a>
      <header className="bg-band text-fg-on-band">
        <div className="mx-auto flex w-full max-w-content flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
          <p className="font-display text-lg font-bold">
            DeluluMart <span className="font-normal text-fg-on-band-muted">{PRODUCT_LABEL}</span>
          </p>
          {topBar ? <div className="ml-auto flex flex-wrap items-center gap-2">{topBar}</div> : null}
        </div>
      </header>
      <div className="mx-auto grid w-full max-w-content flex-1 content-start gap-4 p-4 md:grid-cols-[15rem_minmax(0,1fr)] md:items-start md:gap-6">
        <aside
          aria-label={`${PRODUCT_LABEL} sections`}
          className="min-w-0 md:sticky md:top-4 md:rounded-lg md:bg-surface md:p-3"
        >
          {nav}
        </aside>
        <main id="main-content" tabIndex={-1} className="min-w-0 outline-none">
          {children}
        </main>
      </div>
    </div>
  );
}

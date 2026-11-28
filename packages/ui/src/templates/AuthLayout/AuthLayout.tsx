import type { ComponentPropsWithRef, ReactNode } from "react";
import { LogoMark } from "../../atoms/LogoMark";
import { cn } from "../../lib/cn";

export type AuthLayoutLink = { name: string; href: string };

export type AuthLayoutProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  children: ReactNode;
  /** The right-hand panel, drawn from 1024px up only (on phones it is left out; the page keeps its notices in the main column). */
  aside?: ReactNode;
  /** Persistent notice above the main column's content, e.g. the fictional-money line. */
  banner?: ReactNode;
  homeHref?: string;
  /** The small link at the top right. */
  storeLink?: AuthLayoutLink;
  /** The footer row: Help, Delivery, Payments, Terms. */
  footerLinks: readonly AuthLayoutLink[];
};

/**
 * The sign-in page frame: two columns from 1024px. On the left the logo and a store link over a
 * thin rule, a centred column for the page's content, and a footer row of links; on the right a
 * rounded light-grey panel (the `aside`). Below 1024px there is one column.
 */
export function AuthLayout({
  children,
  aside,
  banner,
  homeHref = "/",
  storeLink = { name: "Go to the store", href: "/" },
  footerLinks,
  className,
  ...props
}: AuthLayoutProps) {
  return (
    <div className={cn("min-h-screen bg-surface text-fg lg:flex lg:gap-6 lg:p-4", className)} {...props}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:inline-flex focus:min-h-touch focus:items-center focus:rounded-md focus:bg-action focus:px-4 focus:text-fg-on-action"
      >
        Skip to content
      </a>
      <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:min-h-[calc(100vh-2rem)]">
        <header className="flex items-center justify-between gap-4 border-b border-border px-4 py-2 lg:px-6">
          <a
            href={homeHref}
            className="inline-flex min-h-touch items-center gap-2 rounded-md font-display text-2xl font-bold text-fg focus-visible:outline-focus"
          >
            <LogoMark />
            DeluluMart
          </a>
          <a
            href={storeLink.href}
            className="inline-flex min-h-touch items-center rounded-md px-2 font-body text-sm text-action underline underline-offset-2 hover:text-action-hover"
          >
            {storeLink.name}
          </a>
        </header>
        <main
          id="main-content"
          tabIndex={-1}
          className="flex flex-1 flex-col items-center justify-center px-4 py-8 outline-none lg:px-6 lg:py-12"
        >
          <div className="flex w-full max-w-md min-w-0 flex-col gap-6">
            {banner}
            {children}
          </div>
        </main>
        <footer className="border-t border-border px-4 py-3 lg:px-6">
          <nav aria-label="Help and policies">
            <ul className="flex flex-wrap items-center gap-x-2 gap-y-1 font-body text-sm">
              {footerLinks.map((link) => (
                <li key={link.href + link.name}>
                  <a
                    href={link.href}
                    className="inline-flex min-h-touch items-center rounded-md px-2 text-fg-muted underline-offset-2 hover:text-fg hover:underline"
                  >
                    {link.name}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </footer>
      </div>
      {aside ? (
        <aside className="hidden w-[min(32rem,42%)] shrink-0 flex-col justify-center rounded-xl bg-surface-raised p-10 lg:flex">
          {aside}
        </aside>
      ) : null}
    </div>
  );
}

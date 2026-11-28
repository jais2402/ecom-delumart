import type { LucideIcon } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type PortalNavItem = { label: string; href: string; icon?: LucideIcon };
export type PortalNavGroup = {
  /** Group heading, shown from 768px. A group without one is a plain list. */
  label?: string;
  items: readonly PortalNavItem[];
};

export type PortalNavProps = Omit<ComponentPropsWithRef<"nav">, "children"> & {
  /** Accessible name of the navigation. */
  label: string;
  groups: readonly PortalNavGroup[];
  /** href of the current page. */
  currentHref?: string;
};

/**
 * Seller-centre navigation: grouped links with headings in a vertical list from 768px, and one row
 * of pills that scrolls sideways on phones. Groups with no items are left out.
 */
export function PortalNav({ label, groups, currentHref, className, ...props }: PortalNavProps) {
  const shown = groups.filter((g) => g.items.length > 0);
  return (
    <nav aria-label={label} className={cn("font-body", className)} {...props}>
      <div className="flex snap-x gap-2 overflow-x-auto p-1 md:snap-none md:flex-col md:gap-4 md:overflow-visible md:p-0">
        {shown.map((group, g) => {
          const headingId = group.label ? `portal-nav-${g}` : undefined;
          return (
            <div key={group.label ?? `group-${g}`} className="contents md:flex md:flex-col md:gap-1">
              {group.label ? (
                <p
                  id={headingId}
                  className="hidden px-3 text-xs font-bold uppercase tracking-wide text-fg-muted md:block"
                >
                  {group.label}
                </p>
              ) : null}
              <ul
                {...(headingId ? { "aria-labelledby": headingId } : {})}
                className="contents md:flex md:flex-col md:gap-0.5"
              >
                {group.items.map((item) => {
                  const current = item.href === currentHref;
                  return (
                    <li key={item.href} className="shrink-0 snap-start md:shrink">
                      <a
                        href={item.href}
                        aria-current={current ? "page" : undefined}
                        className={cn(
                          "flex min-h-touch items-center gap-2 whitespace-nowrap rounded-pill border px-4 text-base text-fg hover:bg-action-soft md:rounded-md md:border-0 md:px-3",
                          current
                            ? "border-action bg-action-soft font-bold text-action md:bg-action-soft"
                            : "border-border bg-surface md:bg-transparent",
                        )}
                      >
                        {item.icon ? <Icon icon={item.icon} size={18} /> : null}
                        {item.label}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </nav>
  );
}

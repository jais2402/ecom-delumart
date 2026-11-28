import { cn, VisuallyHidden } from "@delulu/ui";
import Link from "next/link";

export interface SubCategoryLink {
  slug: string;
  name: string;
  count: number;
}

/**
 * The department's sub-categories as links (decision #27): "All" and one per sub-category with its
 * published-product count; the current one is marked with aria-current. Each link is a server
 * request (?sub=), so filtering happens in the database. The row scrolls sideways on narrow screens.
 */
export function SubCategoryNav({
  category,
  current,
  total,
  subCategories,
}: {
  category: string;
  current: string | null;
  total: number;
  subCategories: readonly SubCategoryLink[];
}) {
  const links = [
    { key: "all", href: `/c/${category}`, label: "All", count: total, active: current === null },
    ...subCategories.map((s) => ({
      key: s.slug,
      href: `/c/${category}?sub=${encodeURIComponent(s.slug)}`,
      label: s.name,
      count: s.count,
      active: current === s.slug,
    })),
  ];
  return (
    <nav aria-label="Sub-categories" className="relative mb-4">
      <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {links.map((l) => (
          <li key={l.key} className="relative shrink-0">
            <Link
              href={l.href}
              aria-current={l.active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-touch items-center gap-2 rounded-pill border px-4 font-body text-sm transition-colors duration-fast",
                l.active
                  ? "border-action bg-action-soft font-semibold text-action"
                  : "border-border-strong bg-surface text-fg hover:bg-action-soft",
              )}
            >
              {l.label}
              <span className="text-fg-muted">
                {l.count}
                <VisuallyHidden>{l.count === 1 ? " product" : " products"}</VisuallyHidden>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

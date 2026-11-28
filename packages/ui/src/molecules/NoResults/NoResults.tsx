import type { ComponentPropsWithRef } from "react";
import { Heading, type HeadingLevel } from "../../atoms/Heading";
import { Text } from "../../atoms/Text";
import { cn } from "../../lib/cn";

export type NoResultsLink = { label: string; href: string };

export type NoResultsProps = Omit<ComponentPropsWithRef<"section">, "children" | "title"> & {
  /** What was searched for; it is shown back in the heading. */
  query: string;
  /** The closest product names, as links to searches for them. */
  alternatives?: readonly NoResultsLink[];
  /** Department links, so there is always somewhere to go next. */
  departments?: readonly NoResultsLink[];
  headingLevel?: HeadingLevel;
};

const chip =
  "inline-flex min-h-touch items-center rounded-pill border border-border bg-surface px-4 font-body text-sm font-medium text-fg hover:bg-action-soft";

/**
 * The empty state of a search: "No products found for 'text'", then up to a few "Did you mean"
 * names and the department links.
 */
export function NoResults({
  query,
  alternatives = [],
  departments = [],
  headingLevel = 2,
  className,
  ...props
}: NoResultsProps) {
  return (
    <section
      aria-label="No products found"
      className={cn("flex flex-col gap-4 rounded-lg border border-border bg-surface p-4 md:p-6", className)}
      {...props}
    >
      <Heading level={headingLevel} size="sm">
        {`No products found for “${query}”`}
      </Heading>
      {alternatives.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Text size="sm" muted>
            Did you mean
          </Text>
          <ul className="flex flex-wrap gap-2">
            {alternatives.map((link) => (
              <li key={link.href}>
                <a href={link.href} className={chip}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Text size="sm" muted>
          Try a shorter word, like “jar” or “moon”.
        </Text>
      )}
      {departments.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Text size="sm" muted>
            Or browse a department
          </Text>
          <ul className="flex flex-wrap gap-2">
            {departments.map((link) => (
              <li key={link.href}>
                <a href={link.href} className={chip}>
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

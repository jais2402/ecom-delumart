import type { ComponentPropsWithRef, ReactNode } from "react";
import { Heading, type HeadingLevel } from "../../atoms/Heading";
import { cn } from "../../lib/cn";

export type PanelProps = Omit<ComponentPropsWithRef<"section">, "title"> & {
  /** The panel's heading; it also names the region. Omit for an unnamed panel (give `aria-label`). */
  title?: ReactNode;
  /** Semantic level of the title. */
  headingLevel?: HeadingLevel;
  /** One muted line under the title. */
  description?: ReactNode;
  /** Controls at the right of the title row, such as a "View all" link. */
  actions?: ReactNode;
  /** Remove the inner padding, for a table or list that runs edge to edge. */
  flush?: boolean;
};

/** A white panel with a small radius on the grey page ground: the unit of the seller centre's layout. */
export function Panel({
  title,
  headingLevel = 2,
  description,
  actions,
  flush = false,
  id,
  className,
  children,
  ...props
}: PanelProps) {
  const headingId = id && title ? `${id}-title` : undefined;
  return (
    <section
      id={id}
      {...(headingId ? { "aria-labelledby": headingId } : {})}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg bg-surface font-body",
        !flush && "p-4 md:p-5",
        className,
      )}
      {...props}
    >
      {title || actions ? (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-2",
            flush && "px-4 pt-4 md:px-5 md:pt-5",
          )}
        >
          <div className="flex min-w-0 flex-col gap-1">
            {title ? (
              <Heading level={headingLevel} size="sm" id={headingId} className="break-words">
                {title}
              </Heading>
            ) : null}
            {description ? <p className="text-sm text-fg-muted">{description}</p> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

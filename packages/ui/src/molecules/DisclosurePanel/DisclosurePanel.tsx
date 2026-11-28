"use client";

import { ChevronDown } from "lucide-react";
import { type ComponentPropsWithRef, type ReactNode, useId, useState } from "react";
import { Heading, type HeadingLevel } from "../../atoms/Heading";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type DisclosurePanelProps = Omit<ComponentPropsWithRef<"section">, "title" | "children"> & {
  title: string;
  /** Short text beside the chevron, e.g. a count. */
  hint?: string;
  defaultOpen?: boolean;
  headingLevel?: HeadingLevel;
  children: ReactNode;
};

/** A white panel whose heading is a toggle (`aria-expanded`) that opens and closes its body, at every width. */
export function DisclosurePanel({
  title,
  hint,
  defaultOpen = true,
  headingLevel = 2,
  className,
  children,
  ...props
}: DisclosurePanelProps) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  return (
    <section className={cn("rounded-lg bg-surface p-4 md:p-5", className)} {...props}>
      <Heading level={headingLevel} size="md" className="text-xl">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-touch w-full items-center justify-between gap-3 rounded-md text-left"
        >
          <span>{title}</span>
          <span className="flex items-center gap-2 text-sm font-normal text-fg-muted">
            {hint}
            <Icon
              icon={ChevronDown}
              size={20}
              className={cn(
                "transition-transform duration-fast motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </span>
        </button>
      </Heading>
      <div id={bodyId} hidden={!open} className="mt-3">
        {children}
      </div>
    </section>
  );
}

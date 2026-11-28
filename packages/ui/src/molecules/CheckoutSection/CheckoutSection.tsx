import type { LucideIcon } from "lucide-react";
import { type ComponentPropsWithRef, type ReactNode, useId } from "react";
import { Heading } from "../../atoms/Heading";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type CheckoutSectionProps = Omit<ComponentPropsWithRef<"section">, "title"> & {
  /** The section's heading; it also names the region. */
  title: string;
  /** Drawn in the round badge beside the title (decorative). */
  icon: LucideIcon;
  /** Ref for the heading, which takes focus when validation sends the player here. */
  headingRef?: ComponentPropsWithRef<"h2">["ref"];
  /** Controls at the right of the title row, e.g. a "Manage addresses" link. */
  actions?: ReactNode;
};

/** One white rounded card of the single-page checkout: a round icon badge, a title, then its content. */
export function CheckoutSection({
  title,
  icon,
  headingRef,
  actions,
  className,
  children,
  ...props
}: CheckoutSectionProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={cn("flex min-w-0 flex-col gap-4 rounded-lg bg-surface p-4 font-body md:p-6", className)}
      {...props}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-pill bg-action-soft text-action">
            <Icon icon={icon} size={20} />
          </span>
          <Heading
            level={2}
            size="sm"
            id={headingId}
            tabIndex={-1}
            ref={headingRef}
            className="break-words rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            {title}
          </Heading>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

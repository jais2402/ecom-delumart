import type { LucideIcon } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type RoundIconRowProps = Omit<ComponentPropsWithRef<"div">, "title" | "children"> & {
  icon: LucideIcon;
  title: string;
  /** One muted line under the title. */
  text?: ReactNode;
  /** A short status at the right (words, never colour alone). */
  status?: string;
};

/** A round outlined icon, a bold title with a muted line, and an optional status: the row of a Delivery block. */
export function RoundIconRow({ icon, title, text, status, className, ...props }: RoundIconRowProps) {
  return (
    <div className={cn("flex items-center gap-3 font-body", className)} {...props}>
      <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-pill border border-border-strong text-fg">
        <Icon icon={icon} size={20} strokeWidth={1.75} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-bold text-fg">{title}</span>
        {text ? <span className="text-sm text-fg-muted">{text}</span> : null}
      </div>
      {status ? <span className="shrink-0 text-sm font-bold text-fg">{status}</span> : null}
    </div>
  );
}

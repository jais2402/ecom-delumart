import type { LucideIcon } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";
import { Stat } from "../../molecules/Stat";

export type StatGridItem = {
  label: string;
  value: ReactNode;
  change?: ReactNode;
  asOf?: ReactNode;
  /** A decorative glyph in a soft round badge at the top right of the tile. */
  icon?: LucideIcon;
};

export type StatGridProps = Omit<ComponentPropsWithRef<"ul">, "children"> & {
  stats: readonly StatGridItem[];
};

export function StatGrid({ stats, className, ...props }: StatGridProps) {
  return (
    <ul className={cn("grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 lg:grid-cols-4", className)} {...props}>
      {stats.map((stat) => (
        <li key={stat.label} className="relative min-w-0 rounded-lg border border-border bg-surface p-4">
          {stat.icon ? (
            <span className="absolute top-4 right-4 flex size-8 items-center justify-center rounded-pill bg-action-soft text-action">
              <Icon icon={stat.icon} size={16} />
            </span>
          ) : null}
          <Stat
            {...(stat.icon ? { className: "pr-10" } : {})}
            label={stat.label}
            value={stat.value}
            {...(stat.change ? { change: stat.change } : {})}
            {...(stat.asOf ? { asOf: stat.asOf } : {})}
          />
        </li>
      ))}
    </ul>
  );
}

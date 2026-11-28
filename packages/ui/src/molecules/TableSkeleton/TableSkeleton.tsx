import type { ComponentPropsWithRef } from "react";
import { Skeleton } from "../../atoms/Skeleton";
import { cn } from "../../lib/cn";

export type TableSkeletonProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  /** Announced once, politely, while the table loads. */
  label: string;
  rows?: number;
  columns?: number;
};

/** A table-shaped placeholder that reserves the layout while rows load. */
export function TableSkeleton({ label, rows = 5, columns = 5, className, ...props }: TableSkeletonProps) {
  return (
    <div
      aria-busy="true"
      className={cn("overflow-hidden rounded-lg border border-border bg-surface", className)}
      {...props}
    >
      <p role="status" className="sr-only">
        {label}
      </p>
      <div className="flex gap-4 border-b border-border-strong bg-surface-raised px-3 py-3">
        {Array.from({ length: columns }, (_, c) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
          <Skeleton key={c} className="h-3 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
        <div key={r} className="flex gap-4 border-b border-border px-3 py-4 last:border-b-0">
          {Array.from({ length: columns }, (_, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
            <Skeleton key={c} className="h-4 flex-1" />
          ))}
        </div>
      ))}
    </div>
  );
}

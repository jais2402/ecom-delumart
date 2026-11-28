import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "../../lib/cn";

export type MediaRowProps = Omit<ComponentPropsWithRef<"li">, "title"> & {
  /** A thumbnail or glyph, drawn at the start. */
  media?: ReactNode;
  /** The row's main text, usually a link. */
  title: ReactNode;
  /** A muted line under the title, such as a status chip and a time. */
  meta?: ReactNode;
  /** Controls at the end of the row. */
  trailing?: ReactNode;
};

/** One row of a list inside a panel: a thumbnail, a title with a meta line, and a trailing action. */
export function MediaRow({ media, title, meta, trailing, className, ...props }: MediaRowProps) {
  return (
    <li
      className={cn("flex min-w-0 items-center gap-3 border-b border-border py-3 last:border-b-0", className)}
      {...props}
    >
      {media ? <div className="shrink-0">{media}</div> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1 font-body text-base text-fg">
        <div className="min-w-0 break-words font-medium">{title}</div>
        {meta ? <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">{meta}</div> : null}
      </div>
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </li>
  );
}

import type { LucideIcon } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type PromiseMarqueeItem = { icon: LucideIcon; title: string; text: string };

export type PromiseMarqueeProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  items: readonly PromiseMarqueeItem[];
  /** Accessible name of the list. */
  label?: string;
};

function Line({ items }: { items: readonly PromiseMarqueeItem[] }) {
  return items.map((item) => (
    <li key={item.title} className="flex shrink-0 items-center gap-2 px-5 font-body text-sm">
      <Icon icon={item.icon} size={18} strokeWidth={1.75} />
      <span className="font-bold">{item.title}</span>
      <span className="text-fg-on-band-muted">{item.text}</span>
    </li>
  ));
}

/**
 * A thin strip of promises that drifts sideways. The list is read once by screen readers (the
 * repeated copy that makes the loop seamless is hidden from them); the drift pauses while the
 * pointer is over it and stops under reduced motion, where the strip stands still and wraps.
 */
export function PromiseMarquee({ items, label = "Good to know", className, ...props }: PromiseMarqueeProps) {
  return (
    <div
      className={cn("group overflow-hidden rounded-lg bg-band py-2 text-fg-on-band", className)}
      {...props}
    >
      <div className="flex w-max motion-reduce:w-full motion-safe:animate-marquee motion-safe:group-hover:[animation-play-state:paused]">
        <ul
          aria-label={label}
          className="flex shrink-0 items-center motion-reduce:flex-wrap motion-reduce:justify-center"
        >
          <Line items={items} />
        </ul>
        <ul aria-hidden="true" className="flex shrink-0 items-center motion-reduce:hidden">
          <Line items={items} />
        </ul>
      </div>
    </div>
  );
}

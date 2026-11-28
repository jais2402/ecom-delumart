import { Trash2 } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { Icon } from "../../atoms/Icon";
import { IconButton } from "../../atoms/IconButton";
import { Price } from "../../atoms/Price";
import { cn } from "../../lib/cn";

export type QuickCartChipProps = Omit<ComponentPropsWithRef<"li">, "children"> & {
  name: string;
  /** Shown as "2 × Name" when above 1. */
  quantity?: number;
  /** The server's price for the line, in paise. */
  linePricePaise: bigint;
  /** Where the name links to. */
  href?: string;
  onRemove: () => void;
};

/** One cart line as a small outlined chip: name (truncated), price, then a divider and a remove button. */
export function QuickCartChip({
  name,
  quantity = 1,
  linePricePaise,
  href,
  onRemove,
  className,
  ...props
}: QuickCartChipProps) {
  const text = quantity > 1 ? `${quantity} × ${name}` : name;
  const label = (
    <span className="block max-w-[10rem] truncate text-sm font-medium text-fg lg:max-w-[14rem]">{text}</span>
  );
  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-2 rounded-pill border border-border-strong bg-surface pl-3 text-fg",
        className,
      )}
      {...props}
    >
      {href ? (
        <a
          href={href}
          title={name}
          className="inline-flex min-h-touch min-w-0 items-center rounded-sm hover:underline"
        >
          {label}
        </a>
      ) : (
        <span title={name} className="min-w-0">
          {label}
        </span>
      )}
      <Price amountPaise={linePricePaise} className="shrink-0 text-sm" />
      <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border-strong" />
      <IconButton
        aria-label={`Remove ${name} from cart`}
        onClick={onRemove}
        className="shrink-0 rounded-pill"
      >
        <Icon icon={Trash2} size={16} />
      </IconButton>
    </li>
  );
}

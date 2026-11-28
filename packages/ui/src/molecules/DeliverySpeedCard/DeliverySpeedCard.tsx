import type { ComponentPropsWithRef } from "react";
import { Price } from "../../atoms/Price";
import { cn } from "../../lib/cn";

export type DeliverySpeedCardProps = Omit<ComponentPropsWithRef<"input">, "type" | "children"> & {
  speedName: string;
  /** e.g. "Arrives in about 24 hours". */
  arrival: string;
  /** Fee in paise from the server's quote; 0n or undefined shows "Free". */
  feePaise?: bigint;
  /** Why the fee is nothing, e.g. "With Delulu Plus"; shown beside "Free". */
  freeReason?: string;
};

/** A large selectable delivery card for a row of two or three; the chosen one has a dark border. */
export function DeliverySpeedCard({
  speedName,
  arrival,
  feePaise,
  freeReason,
  className,
  ...props
}: DeliverySpeedCardProps) {
  return (
    <label
      className={cn(
        "relative flex min-h-touch min-w-0 cursor-pointer flex-col gap-1 rounded-lg border border-border bg-surface p-4 font-body has-[:checked]:border-fg has-[:checked]:ring-1 has-[:checked]:ring-fg has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50",
        className,
      )}
    >
      <span className="flex items-center gap-2">
        <input type="radio" className="size-5 shrink-0 accent-action" {...props} />
        <span className="font-bold text-fg">{speedName}</span>
      </span>
      <span className="text-sm text-fg-muted">{arrival}</span>
      {feePaise && feePaise > 0n ? (
        <Price amountPaise={feePaise} display="exact" />
      ) : (
        <span className="font-semibold text-success">
          Free
          {freeReason ? <span className="font-normal text-fg-muted"> · {freeReason}</span> : null}
        </span>
      )}
    </label>
  );
}

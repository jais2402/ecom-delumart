import type { LucideIcon } from "lucide-react";
import { type ComponentPropsWithRef, type ReactNode, useId } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type PaymentMethodCardProps = Omit<ComponentPropsWithRef<"input">, "type" | "children"> & {
  methodName: string;
  description?: string;
  icon: LucideIcon;
  /** When set, the card is disabled and this reason is shown. */
  disabledReason?: string;
  /** The method's own step (PIN panel, approval, bank code); drawn under the card while it is chosen. */
  children?: ReactNode;
};

/** A full-width radio card for one payment method, with its step opening inline underneath. */
export function PaymentMethodCard({
  methodName,
  description,
  icon,
  disabledReason,
  className,
  children,
  checked,
  ...props
}: PaymentMethodCardProps) {
  const reasonId = useId();
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col rounded-lg border border-border bg-surface font-body has-[>label>:checked]:border-fg has-[>label>:checked]:ring-1 has-[>label>:checked]:ring-fg has-[>label>:focus-visible]:outline has-[>label>:focus-visible]:outline-2 has-[>label>:focus-visible]:outline-offset-2 has-[>label>:focus-visible]:outline-focus",
        className,
      )}
    >
      <label className="flex min-h-touch cursor-pointer items-start gap-3 p-4 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60">
        <input
          type="radio"
          className="mt-0.5 size-5 shrink-0 accent-action"
          checked={checked}
          disabled={Boolean(disabledReason) || props.disabled}
          aria-describedby={disabledReason ? reasonId : undefined}
          {...props}
        />
        <span className="flex size-9 shrink-0 items-center justify-center rounded-pill bg-surface-raised text-fg">
          <Icon icon={icon} size={18} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="font-medium text-fg">{methodName}</span>
          {description ? <span className="text-sm text-fg-muted">{description}</span> : null}
          {disabledReason ? (
            <span id={reasonId} className="text-sm font-medium text-danger">
              {disabledReason}
            </span>
          ) : null}
        </span>
      </label>
      {checked && children ? <div className="border-t border-border p-4">{children}</div> : null}
    </div>
  );
}

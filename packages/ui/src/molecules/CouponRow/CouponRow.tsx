"use client";

import { type ComponentPropsWithRef, useId, useState } from "react";
import { cn } from "../../lib/cn";
import { CouponInput } from "../CouponInput";

export type CouponRowProps = Omit<ComponentPropsWithRef<"div">, "children"> & {
  onApply: (code: string) => void;
  onRemove?: () => void;
  appliedCode?: string;
  error?: string;
  loading?: boolean;
};

/** "Coupon code: Add" in the order summary; Add opens the usual coupon field. An applied code shows at once. */
export function CouponRow({
  onApply,
  onRemove,
  appliedCode,
  error,
  loading,
  className,
  ...props
}: CouponRowProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const showField = Boolean(appliedCode) || open || Boolean(error);
  return (
    <div className={cn("flex flex-col gap-2 font-body", className)} {...props}>
      {appliedCode ? null : (
        <div className="flex items-center justify-between gap-3">
          <span className="text-fg-muted">Coupon code</span>
          <button
            type="button"
            aria-expanded={showField}
            aria-controls={bodyId}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex min-h-touch items-center rounded-sm px-2 font-semibold text-action underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          >
            Add
          </button>
        </div>
      )}
      <div id={bodyId} hidden={!showField}>
        <CouponInput
          onApply={onApply}
          {...(onRemove ? { onRemove } : {})}
          {...(appliedCode ? { appliedCode } : {})}
          {...(error ? { error } : {})}
          {...(loading === undefined ? {} : { loading })}
        />
      </div>
    </div>
  );
}

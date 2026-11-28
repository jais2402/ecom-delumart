import { LayoutGrid, List } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type ViewMode = "grid" | "list";

export type ViewToggleProps = Omit<ComponentPropsWithRef<"div">, "children" | "onChange"> & {
  /** The pressed view. */
  value: ViewMode;
  onChange: (value: ViewMode) => void;
  /** Accessible name of the group. */
  label?: string;
};

const OPTIONS = [
  { key: "grid", name: "Grid view", icon: LayoutGrid },
  { key: "list", name: "List view", icon: List },
] as const;

/** Two toggle buttons (aria-pressed) that switch a result list between a grid of cards and rows. Each is a 44px button reachable by Tab. */
export function ViewToggle({
  value,
  onChange,
  label = "Result layout",
  className,
  ...props
}: ViewToggleProps) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields; this is a labelled group of toggle buttons
    <div role="group" aria-label={label} className={cn("inline-flex gap-1", className)} {...props}>
      {OPTIONS.map((option) => {
        const pressed = option.key === value;
        return (
          <button
            key={option.key}
            type="button"
            aria-pressed={pressed}
            aria-label={option.name}
            onClick={() => onChange(option.key)}
            className={cn(
              "inline-flex min-h-touch min-w-touch items-center justify-center rounded-md border transition-colors duration-fast",
              pressed
                ? "border-action bg-action-soft text-action"
                : "border-border-strong bg-surface text-fg hover:bg-action-soft",
            )}
          >
            <Icon icon={option.icon} size={20} />
          </button>
        );
      })}
    </div>
  );
}

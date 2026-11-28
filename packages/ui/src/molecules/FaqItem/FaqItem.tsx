import { ChevronDown } from "lucide-react";
import { type ComponentPropsWithRef, type ReactNode, useId } from "react";
import { Heading, type HeadingLevel } from "../../atoms/Heading";
import { Icon } from "../../atoms/Icon";
import { cn } from "../../lib/cn";

export type FaqItemProps = Omit<ComponentPropsWithRef<"div">, "children" | "title"> & {
  /** The item's own anchor, so a link such as `/help#delivery-cost` can open it. Required. */
  id: string;
  question: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  headingLevel?: HeadingLevel;
  children: ReactNode;
};

/**
 * One question of an FAQ list: the question is a heading whose button (`aria-expanded`, 44px) opens
 * and closes the answer. Controlled, so the page can open it from an address anchor or a search.
 */
export function FaqItem({
  id,
  question,
  open,
  onOpenChange,
  headingLevel = 3,
  className,
  children,
  ...props
}: FaqItemProps) {
  const bodyId = useId();
  return (
    <div id={id} className={cn("scroll-mt-32 border-t border-border first:border-t-0", className)} {...props}>
      <Heading level={headingLevel} size="sm" className="!mt-0 text-base font-bold tracking-normal">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onOpenChange(!open)}
          className="flex min-h-touch w-full items-center justify-between gap-3 rounded-md py-2 text-left"
        >
          <span>{question}</span>
          <Icon
            icon={ChevronDown}
            size={20}
            className={cn(
              "shrink-0 transition-transform duration-fast motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      </Heading>
      <div id={bodyId} hidden={!open} className="flex flex-col gap-3 pb-3">
        {children}
      </div>
    </div>
  );
}

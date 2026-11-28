import type { ComponentPropsWithRef } from "react";
import { Button } from "../../atoms/Button";
import { Heading, type HeadingLevel } from "../../atoms/Heading";
import type { ProductArtMotif } from "../../atoms/ProductArt";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";

export type BentoTileProps = Omit<ComponentPropsWithRef<"article">, "title" | "children"> & {
  /** A small pill at the top: what kind of tile it is ("Deals", "Zap"). */
  badge: string;
  title: string;
  text: string;
  cta: { label: string; href: string };
  /** A soft pastel from the tokens. */
  tone: "pink" | "blue" | "green" | "amber";
  /** The picture. Decorative. */
  art: { hue: number; seed: string; motif: ProductArtMotif; imageSrc?: string | undefined };
  /** A tall tile stacks its picture under the text; a wide one puts it beside. */
  shape?: "tall" | "wide";
  headingLevel?: HeadingLevel;
};

const TONES = {
  pink: "bg-accent-soft",
  blue: "bg-action-soft",
  green: "bg-success-soft",
  amber: "bg-warning-soft",
} as const;

/** One tile of the promo bento: a soft pastel, a small badge, a title, a line and a pill button. */
export function BentoTile({
  badge,
  title,
  text,
  cta,
  tone,
  art,
  shape = "wide",
  headingLevel = 3,
  className,
  ...props
}: BentoTileProps) {
  const tall = shape === "tall";
  return (
    <article
      className={cn(
        "relative flex min-w-0 gap-4 overflow-hidden rounded-xl p-5 text-fg md:p-6",
        tall ? "flex-col" : "flex-row items-center",
        TONES[tone],
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <p className="rounded-pill bg-surface px-3 py-1 font-body text-xs font-bold text-fg">{badge}</p>
        <Heading level={headingLevel} size="md" className="text-2xl text-current">
          {title}
        </Heading>
        <p className="font-body text-sm text-fg-muted">{text}</p>
        <Button asChild className="mt-1 bg-ink text-fg-on-ink hover:bg-ink/90">
          <a href={cta.href}>
            {cta.label}
            <span className="sr-only">: {title}</span>
          </a>
        </Button>
      </div>
      <div className={cn("shrink-0", tall ? "mt-auto w-full" : "w-28 md:w-36")}>
        <ProductPicture
          imageSrc={art.imageSrc}
          alt=""
          hue={art.hue}
          seed={art.seed}
          motif={art.motif}
          className="rounded-lg"
        />
      </div>
    </article>
  );
}

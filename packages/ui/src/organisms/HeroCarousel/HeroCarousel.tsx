"use client";

import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { type ComponentPropsWithRef, useEffect, useState } from "react";
import { Button } from "../../atoms/Button";
import { Heading } from "../../atoms/Heading";
import { Icon } from "../../atoms/Icon";
import type { ProductArtMotif } from "../../atoms/ProductArt";
import { ProductPicture } from "../../atoms/ProductPicture";
import { cn } from "../../lib/cn";
import { PillDots } from "../../molecules/PillDots";

export type HeroSlide = {
  id: string;
  href: string;
  /** A small line above the headline. */
  eyebrow: string;
  headline: string;
  /** One line under the headline. */
  text?: string;
  /** Text of the pill button; its name becomes "<label>: <headline>". */
  ctaLabel: string;
  /** The panel colour: "brand" is the band indigo, "warm" amber, "soft" the soft blue. */
  tone?: "brand" | "warm" | "soft";
  hue: number;
  motif: ProductArtMotif;
  /** A photo from our own origin; generated art is drawn when absent. */
  imageSrc?: string | undefined;
  imageAlt?: string;
};

export type HeroCarouselProps = Omit<ComponentPropsWithRef<"section">, "children"> & {
  slides: readonly HeroSlide[];
  /** Accessible name of the carousel. */
  label?: string;
  /** Milliseconds between slides. Without it nothing moves by itself. */
  autoplayMs?: number;
};

const TONES = {
  brand: {
    panel: "bg-band text-fg-on-band",
    muted: "text-fg-on-band-muted",
    cta: "bg-cta text-fg-on-cta hover:bg-cta-hover focus-visible:outline-fg-on-band",
  },
  warm: {
    panel: "bg-cta text-fg-on-cta",
    muted: "text-fg-on-cta",
    cta: "bg-ink text-fg-on-ink hover:bg-ink/90 focus-visible:outline-fg-on-cta",
  },
  soft: {
    panel: "bg-action-soft text-fg",
    muted: "text-fg-muted",
    cta: "bg-ink text-fg-on-ink hover:bg-ink/90",
  },
} as const;

const notchButton =
  "inline-flex min-h-touch min-w-touch items-center justify-center rounded-pill text-fg transition-colors duration-fast hover:bg-surface-raised";

/**
 * A wide hero in a rounded colour panel: headline, line and a pill button on the left, the product
 * on the right, and previous, next, pause and pill dots in a notch at the bottom. One slide shows
 * at a time (the others are hidden from everyone). It advances by itself only when `autoplayMs` is
 * given, never under reduced motion, never while the pointer or keyboard focus is inside it, and
 * never after the pause button is pressed. Changes are announced politely only when it is not
 * moving by itself.
 */
export function HeroCarousel({
  slides,
  label = "Featured",
  autoplayMs,
  className,
  ...props
}: HeroCarouselProps) {
  const [current, setCurrent] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  const [inside, setInside] = useState(false);
  const [reduced, setReduced] = useState(true);
  const count = slides.length;

  useEffect(() => {
    setReduced(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true);
  }, []);

  const moving = autoplayMs !== undefined && count > 1 && !reduced && !userPaused && !inside;
  useEffect(() => {
    if (!moving || autoplayMs === undefined) return;
    const timer = setInterval(() => setCurrent((index) => (index + 1) % count), autoplayMs);
    return () => clearInterval(timer);
  }, [moving, autoplayMs, count]);

  if (count === 0) return null;
  const go = (index: number) => setCurrent(((index % count) + count) % count);
  const canPause = autoplayMs !== undefined && count > 1 && !reduced;

  return (
    <section
      aria-roledescription="carousel"
      aria-label={label}
      onMouseEnter={() => setInside(true)}
      onMouseLeave={() => setInside(false)}
      onFocus={() => setInside(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setInside(false);
      }}
      className={cn("relative min-w-0 pb-7", className)}
      {...props}
    >
      <div aria-live={moving ? "off" : "polite"}>
        {slides.map((slide, index) => {
          const tone = TONES[slide.tone ?? "brand"];
          return (
            // biome-ignore lint/a11y/useSemanticElements: the carousel pattern names each slide a group with a slide role description
            <div
              key={slide.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${index + 1} of ${count}`}
              hidden={index !== current}
              className={cn(
                "grid min-h-80 grid-cols-1 items-center gap-6 overflow-hidden rounded-xl p-6 pb-12 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:gap-10 md:p-10 md:pb-14",
                tone.panel,
              )}
            >
              <div className="flex min-w-0 flex-col items-start gap-3">
                <p className="font-body text-sm font-semibold">{slide.eyebrow}</p>
                <Heading
                  level={2}
                  size="lg"
                  className="line-clamp-3 text-3xl leading-tight break-words text-current md:text-4xl"
                >
                  {slide.headline}
                </Heading>
                {slide.text ? (
                  <p className={cn("max-w-reading font-body text-base", tone.muted)}>{slide.text}</p>
                ) : null}
                <Button asChild size="lg" className={cn("mt-2", tone.cta)}>
                  <a href={slide.href}>
                    {slide.ctaLabel}
                    <span className="sr-only">: {slide.headline}</span>
                  </a>
                </Button>
              </div>
              <div className="mx-auto w-full max-w-xs md:max-w-sm">
                <ProductPicture
                  imageSrc={slide.imageSrc}
                  alt={slide.imageAlt ?? ""}
                  hue={slide.hue}
                  seed={slide.headline}
                  motif={slide.motif}
                  eager={index === 0}
                  className="rounded-xl"
                />
              </div>
            </div>
          );
        })}
      </div>
      {count > 1 ? (
        <div className="absolute bottom-0 left-1/2 flex max-w-full -translate-x-1/2 items-center rounded-t-xl bg-bg px-2 pt-1">
          <button
            type="button"
            aria-label={`Previous slide in ${label}`}
            onClick={() => go(current - 1)}
            className={notchButton}
          >
            <Icon icon={ChevronLeft} />
          </button>
          {/* each dot is a full touch target, so on narrow phones only the arrows and pause show */}
          <PillDots
            count={count}
            current={current}
            onSelect={go}
            label={`Choose a slide in ${label}`}
            className="max-sm:hidden"
          />
          {canPause ? (
            <button
              type="button"
              aria-label={userPaused ? `Play ${label}` : `Pause ${label}`}
              onClick={() => setUserPaused((value) => !value)}
              className={notchButton}
            >
              <Icon icon={userPaused ? Play : Pause} size={18} />
            </button>
          ) : null}
          <button
            type="button"
            aria-label={`Next slide in ${label}`}
            onClick={() => go(current + 1)}
            className={notchButton}
          >
            <Icon icon={ChevronRight} />
          </button>
        </div>
      ) : null}
    </section>
  );
}

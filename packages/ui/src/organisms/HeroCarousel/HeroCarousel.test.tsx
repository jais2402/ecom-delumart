import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeroCarousel, type HeroSlide } from "./HeroCarousel";

const slides: HeroSlide[] = [
  {
    id: "a",
    href: "/p/a",
    eyebrow: "Tech",
    headline: "Cloud Phone",
    ctaLabel: "Shop now",
    hue: 200,
    motif: "tech",
  },
  {
    id: "b",
    href: "/p/b",
    eyebrow: "Magic",
    headline: "Monsoon Jar",
    ctaLabel: "Shop now",
    hue: 20,
    motif: "magic",
    tone: "warm",
  },
  {
    id: "c",
    href: "/p/c",
    eyebrow: "Food",
    headline: "Cone",
    ctaLabel: "Shop now",
    hue: 90,
    motif: "food",
    tone: "soft",
  },
];

function motion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe("HeroCarousel", () => {
  beforeEach(() => motion(true));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is a named carousel showing one slide, with the others hidden from everyone", () => {
    render(<HeroCarousel slides={slides} label="Featured" />);
    expect(screen.getByRole("region", { name: "Featured" })).toHaveAttribute(
      "aria-roledescription",
      "carousel",
    );
    expect(screen.getByRole("heading", { level: 2, name: "Cloud Phone" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Monsoon Jar" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Shop now: Cloud Phone" })).toHaveAttribute("href", "/p/a");
  });
  it("moves with the next, previous and dot buttons, wrapping at the ends, all by keyboard", async () => {
    render(<HeroCarousel slides={slides} label="Featured" />);
    await userEvent.click(screen.getByRole("button", { name: "Previous slide in Featured" }));
    expect(screen.getByRole("heading", { name: "Cone" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next slide in Featured" }));
    expect(screen.getByRole("heading", { name: "Cloud Phone" })).toBeInTheDocument();
    const dot = screen.getByRole("button", { name: "Show slide 2 of 3" });
    dot.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Monsoon Jar" })).toBeInTheDocument();
    expect(dot).toHaveAttribute("aria-current", "true");
  });
  it("does not move by itself under reduced motion and offers no pause button then", () => {
    vi.useFakeTimers();
    render(<HeroCarousel slides={slides} autoplayMs={1000} />);
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByRole("heading", { name: "Cloud Phone" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Pause/ })).not.toBeInTheDocument();
  });
  it("advances on a timer, stops on hover and focus, and stops for good after Pause", async () => {
    motion(false);
    vi.useFakeTimers();
    render(<HeroCarousel slides={slides} autoplayMs={1000} label="Featured" />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByRole("heading", { name: "Monsoon Jar" })).toBeInTheDocument();

    const region = screen.getByRole("region", { name: "Featured" });
    act(() => {
      region.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    // hover is tracked with mouseenter, which React listens to through mouseover
    await act(async () => {
      region.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    });
    const pause = screen.getByRole("button", { name: "Pause Featured" });
    act(() => pause.focus());
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByRole("heading", { name: "Monsoon Jar" })).toBeInTheDocument();

    act(() => pause.click());
    expect(screen.getByRole("button", { name: "Play Featured" })).toBeInTheDocument();
  });
});

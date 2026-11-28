import { render, screen } from "@testing-library/react";
import { Lock, Truck } from "lucide-react";
import { describe, expect, it } from "vitest";
import { PromiseMarquee } from "./PromiseMarquee";

const items = [
  { icon: Truck, title: "Delivery in minutes", text: "Zap arrives fast." },
  { icon: Lock, title: "Secure checkout", text: "Confirmed with your PIN." },
] as const;

describe("PromiseMarquee", () => {
  it("is one named list that is read once, with the looped copy hidden from screen readers", () => {
    const { container } = render(<PromiseMarquee items={items} label="Good to know" />);
    expect(screen.getByRole("list", { name: "Good to know" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(container.querySelectorAll('ul[aria-hidden="true"]')).toHaveLength(1);
  });
  it("drifts only when motion is allowed and pauses on hover", () => {
    const { container } = render(<PromiseMarquee items={items} />);
    const track = container.querySelector(".w-max");
    expect(track?.className).toContain("motion-safe:animate-marquee");
    expect(track?.className).toContain("animation-play-state:paused");
  });
  it("contains no interactive element, so nothing can take focus inside the moving strip", () => {
    render(<PromiseMarquee items={items} />);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

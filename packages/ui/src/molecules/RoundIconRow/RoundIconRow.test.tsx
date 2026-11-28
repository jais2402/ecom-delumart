import { render, screen } from "@testing-library/react";
import { Truck } from "lucide-react";
import { describe, expect, it } from "vitest";
import { RoundIconRow } from "./RoundIconRow";

describe("RoundIconRow", () => {
  it("renders the title, the line and the status as text", () => {
    render(
      <RoundIconRow
        icon={Truck}
        title="Standard delivery"
        text="Arrives in 3 days"
        status="Always available"
      />,
    );
    expect(screen.getByText("Standard delivery")).toBeInTheDocument();
    expect(screen.getByText("Arrives in 3 days")).toBeInTheDocument();
    expect(screen.getByText("Always available")).toBeInTheDocument();
  });
  it("keeps the icon decorative so the row reads as its words only", () => {
    const { container } = render(<RoundIconRow icon={Truck} title="Standard delivery" />);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
  it("merges a className", () => {
    const { container } = render(<RoundIconRow icon={Truck} title="x" className="py-2" />);
    expect(container.firstElementChild).toHaveClass("py-2");
  });
});

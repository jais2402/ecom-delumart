import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DeliverySpeedCard } from "./DeliverySpeedCard";

describe("DeliverySpeedCard", () => {
  it("is a radio named by speed, arrival and fee", () => {
    render(
      <DeliverySpeedCard
        name="d"
        value="x"
        speedName="Express"
        arrival="Arrives in about 2 hours"
        feePaise={4_900n}
      />,
    );
    const radio = screen.getByRole("radio", { name: /Express/ });
    expect(radio).toHaveAccessibleName(/Arrives in about 2 hours/);
    expect(radio).toHaveAccessibleName(/fictional rupees/);
  });
  it("selects on click and moves with the arrow keys", async () => {
    render(
      <>
        <DeliverySpeedCard name="d" value="a" speedName="Standard" arrival="Soon" />
        <DeliverySpeedCard name="d" value="b" speedName="Zap" arrival="Sooner" />
      </>,
    );
    await userEvent.click(screen.getByText("Zap"));
    expect(screen.getByRole("radio", { name: /Zap/ })).toBeChecked();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: /Standard/ })).toBeChecked();
  });
  it("shows Free with its reason when there is no fee", () => {
    render(
      <DeliverySpeedCard
        name="d"
        value="a"
        speedName="Standard"
        arrival="Soon"
        freeReason="With Delulu Plus"
      />,
    );
    expect(screen.getByRole("radio", { name: /Free/ })).toHaveAccessibleName(/With Delulu Plus/);
  });
});

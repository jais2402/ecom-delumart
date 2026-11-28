import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { CardIcon } from "../../atoms/Icon";
import { PaymentMethodCard } from "./PaymentMethodCard";

function Pair() {
  const [m, setM] = useState("a");
  return (
    <>
      <PaymentMethodCard
        name="m"
        value="a"
        checked={m === "a"}
        onChange={() => setM("a")}
        methodName="Delulu Card"
        description="Enter your game PIN"
        icon={CardIcon}
      >
        <p>PIN panel</p>
      </PaymentMethodCard>
      <PaymentMethodCard
        name="m"
        value="b"
        checked={m === "b"}
        onChange={() => setM("b")}
        methodName="Bank balance"
        icon={CardIcon}
      >
        <p>Balance panel</p>
      </PaymentMethodCard>
    </>
  );
}

describe("PaymentMethodCard", () => {
  it("is a radio named by method and description", () => {
    render(<Pair />);
    expect(screen.getByRole("radio", { name: /Delulu Card/ })).toHaveAccessibleName(/Enter your game PIN/);
  });
  it("opens its step inline only while chosen", async () => {
    render(<Pair />);
    expect(screen.getByText("PIN panel")).toBeInTheDocument();
    expect(screen.queryByText("Balance panel")).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: /Bank balance/ }));
    expect(screen.getByText("Balance panel")).toBeInTheDocument();
    expect(screen.queryByText("PIN panel")).toBeNull();
  });
  it("disables with a stated reason", () => {
    render(
      <PaymentMethodCard
        name="m"
        value="a"
        checked={false}
        onChange={() => {}}
        methodName="Net banking"
        icon={CardIcon}
        disabledReason="Down for maintenance"
      />,
    );
    const radio = screen.getByRole("radio", { name: /Net banking/ });
    expect(radio).toBeDisabled();
    expect(radio).toHaveAccessibleDescription("Down for maintenance");
  });
});

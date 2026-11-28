import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { CheckoutLayout } from "./CheckoutLayout";

function setup() {
  render(
    <CheckoutLayout
      header={<header>H</header>}
      footer={<footer>F</footer>}
      heading={<h1>Checkout</h1>}
      summary={
        <section aria-label="Order summary">
          <button type="button">Pay now</button>
        </section>
      }
    >
      <section aria-label="Payment">Methods</section>
    </CheckoutLayout>,
  );
}

describe("CheckoutLayout", () => {
  it("shows the title, the sections and the summary inside main, with no step bar", () => {
    setup();
    const main = screen.getByRole("main");
    expect(within(main).getByRole("heading", { level: 1, name: "Checkout" })).toBeInTheDocument();
    expect(within(main).getByRole("region", { name: "Payment" })).toBeInTheDocument();
    expect(within(main).getByRole("region", { name: "Order summary" })).toBeInTheDocument();
    expect(within(main).queryByRole("navigation", { name: /progress/i })).toBeNull();
  });
  it("labels the summary aside, sticky on desktop and stacked on small screens", () => {
    setup();
    const aside = screen.getByRole("complementary", { name: "Your order" });
    expect(aside).toHaveClass("lg:sticky");
    expect(aside.parentElement).toHaveClass("lg:grid-cols-[minmax(0,1fr)_24rem]");
    expect(aside.parentElement).not.toHaveClass("grid-cols-2");
  });
  it("keeps the summary's controls keyboard reachable", async () => {
    setup();
    await userEvent.tab(); // skip link
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "Pay now" })).toHaveFocus();
  });
});

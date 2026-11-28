import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CouponRow } from "./CouponRow";

describe("CouponRow", () => {
  it("opens the coupon field with Add and applies the code", async () => {
    const onApply = vi.fn();
    render(<CouponRow onApply={onApply} />);
    const add = screen.getByRole("button", { name: "Add" });
    expect(add).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("textbox", { name: "Coupon code" })).toBeNull();
    await userEvent.click(add);
    expect(add).toHaveAttribute("aria-expanded", "true");
    await userEvent.type(screen.getByRole("textbox", { name: "Coupon code" }), "DREAM10");
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledWith("DREAM10");
  });
  it("shows an applied coupon with a named remove button", async () => {
    const onRemove = vi.fn();
    render(<CouponRow onApply={() => {}} onRemove={onRemove} appliedCode="DREAM10" />);
    expect(screen.getByText("DREAM10")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove coupon DREAM10" }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
  it("keeps the field open to show an error", () => {
    render(<CouponRow onApply={() => {}} error="That code is not valid." />);
    expect(screen.getByRole("textbox", { name: "Coupon code" })).toHaveAccessibleDescription(
      "That code is not valid.",
    );
  });
});

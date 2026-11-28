import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { CodeBoxes } from "./CodeBoxes";

function Harness({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <CodeBoxes label="Sign-in code" value={value} onChange={setValue} />
      <output data-testid="value">{value}</output>
    </>
  );
}

const box = (n: number) => screen.getByRole("textbox", { name: `Digit ${n} of 6` });

describe("CodeBoxes", () => {
  it("is one group named Sign-in code with six boxes named Digit N of 6, numeric on phones", () => {
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Sign-in code" });
    expect(group).toBeInTheDocument();
    expect(screen.getAllByRole("textbox")).toHaveLength(6);
    expect(box(1)).toHaveAttribute("inputmode", "numeric");
    expect(box(1)).toHaveAttribute("autocomplete", "one-time-code");
    expect(box(6)).toBeInTheDocument();
  });
  it("moves to the next box after each digit and ignores letters", async () => {
    render(<Harness />);
    await userEvent.click(box(1));
    await userEvent.keyboard("1a2");
    expect(screen.getByTestId("value")).toHaveTextContent("12");
    expect(box(3)).toHaveFocus();
  });
  it("fills all boxes when a 6-digit code is pasted", async () => {
    render(<Harness />);
    await userEvent.click(box(1));
    await userEvent.paste("123 456");
    expect(screen.getByTestId("value")).toHaveTextContent("123456");
    expect(box(6)).toHaveFocus();
  });
  it("moves back on Backspace in an empty box, clearing the one before", async () => {
    render(<Harness initial="12" />);
    await userEvent.click(box(3));
    await userEvent.keyboard("{Backspace}");
    expect(screen.getByTestId("value")).toHaveTextContent("1");
    expect(box(2)).toHaveFocus();
  });
  it("moves between boxes with the arrow keys", async () => {
    render(<Harness />);
    await userEvent.click(box(2));
    await userEvent.keyboard("{ArrowRight}");
    expect(box(3)).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(box(1)).toHaveFocus();
  });
});

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ShopLogoRow } from "./ShopLogoRow";

const shops = [{ name: "DeluluMart Originals" }, { name: "Cloud Nine Emporium", href: "/store/cloud-nine" }];

describe("ShopLogoRow", () => {
  it("is a named navigation listing every shop", () => {
    render(<ShopLogoRow shops={shops} />);
    expect(screen.getByRole("navigation", { name: "Shops on DeluluMart" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
  it("links only the shops that have a page, reachable by keyboard", async () => {
    render(<ShopLogoRow shops={shops} />);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    await userEvent.tab();
    expect(screen.getByRole("link", { name: "Cloud Nine Emporium" })).toHaveFocus();
    expect(screen.getByRole("link", { name: "Cloud Nine Emporium" })).toHaveAttribute(
      "href",
      "/store/cloud-nine",
    );
  });
  it("draws nothing without shops", () => {
    const { container } = render(<ShopLogoRow shops={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProductGallery } from "./ProductGallery";

describe("ProductGallery", () => {
  it("names only the large picture and shows the category pill on it", () => {
    render(
      <ProductGallery
        imageSrc="/products/jar.jpg"
        alt="A jar of storm clouds"
        hue={210}
        seed="jar"
        badge="Everyday Magic"
      />,
    );
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img", { name: "A jar of storm clouds" })).toHaveAttribute(
      "src",
      "/products/jar.jpg",
    );
    expect(screen.getByText("Everyday Magic")).toBeInTheDocument();
  });
  it("builds the three smaller tiles from the same photo, from our own origin only", () => {
    const { container } = render(
      <ProductGallery imageSrc="/products/jar.jpg" alt="Jar" hue={1} seed="jar" />,
    );
    const sources = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    expect(sources).toHaveLength(4);
    expect(new Set(sources)).toEqual(new Set(["/products/jar.jpg"]));
  });
  it("draws generated art variants when the product has no photo, and prefers real extra photos", () => {
    const { container, rerender } = render(<ProductGallery alt="Art" hue={30} seed="x" motif="tech" />);
    expect(container.querySelectorAll("svg")).toHaveLength(4);
    rerender(
      <ProductGallery
        imageSrc="/products/a.jpg"
        extraImages={["/products/b.jpg"]}
        alt="A"
        hue={30}
        seed="x"
      />,
    );
    const sources = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    expect(sources).toContain("/products/b.jpg");
  });
});

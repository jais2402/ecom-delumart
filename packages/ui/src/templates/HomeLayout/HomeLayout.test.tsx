import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HomeLayout } from "./HomeLayout";

describe("HomeLayout", () => {
  it("places the slots in order: hero, categories, hot picks, promos, promises, rails, story, steps, creator", () => {
    const { container } = render(
      <HomeLayout
        hero={<p>hero</p>}
        categories={<p>cats</p>}
        hot={<p>hot</p>}
        promos={<p>promos</p>}
        promises={<p>promises</p>}
        story={<p>story</p>}
        steps={<p>steps</p>}
        creator={<p>creator</p>}
      >
        <p>rails</p>
      </HomeLayout>,
    );
    expect(container.textContent).toBe("herocatshotpromospromisesrailsstorystepscreator");
    expect(screen.getByText("rails")).toBeInTheDocument();
  });
  it("leaves the hot slot out when none is given", () => {
    const { container } = render(
      <HomeLayout
        hero={<p>hero</p>}
        categories={<p>cats</p>}
        promos={<p>promos</p>}
        promises={<p>promises</p>}
        story={null}
        steps={null}
        creator={null}
      >
        <p>rails</p>
      </HomeLayout>,
    );
    expect(container.textContent).toBe("herocatspromospromisesrails");
  });
  it("merges the class name", () => {
    const { container } = render(
      <HomeLayout
        className="x-test"
        hero={null}
        promises={null}
        categories={null}
        promos={null}
        story={null}
        steps={null}
        creator={null}
      >
        {null}
      </HomeLayout>,
    );
    expect(container.firstElementChild).toHaveClass("x-test");
  });
});

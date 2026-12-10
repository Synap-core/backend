// @vitest-environment jsdom
/**
 * The "All projects" menu in the space page's header: it names the filter
 * ("All projects" or the project), a loading list is a disabled button, a
 * FAILED list is a sentence with Retry (never an empty menu), and a space with
 * no project has no menu to draw.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { en } from "../scope-home/copy";
import { ProjectFilterMenu } from "./project-filter-menu";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement | null = null;
const mount = (node: ReactNode) => {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root!.render(node));
  return box;
};
afterEach(() => {
  act(() => root?.unmount());
  box?.remove();
  root = null;
});

const projects = [
  { id: "p-1", name: "Launch" },
  { id: "p-2", name: "Brand refresh" },
];

describe("ProjectFilterMenu", () => {
  it("reads All projects with no filter, the project's name with one", () => {
    const all = mount(
      <ProjectFilterMenu
        read={{ state: "ready", projects }}
        selected={null}
        onSelect={() => {}}
      />
    );
    expect(all.querySelector("button")?.textContent).toContain(
      en["home.filter.all"]
    );
    act(() => root!.unmount());
    const one = mount(
      <ProjectFilterMenu
        read={{ state: "ready", projects }}
        selected={projects[1]}
        onSelect={() => {}}
      />
    );
    expect(one.querySelector("button")?.textContent).toContain("Brand refresh");
  });

  it("a failed list is an error with Retry, never an empty menu", () => {
    const retry = vi.fn();
    const out = mount(
      <ProjectFilterMenu
        read={{ state: "failed", retry }}
        selected={null}
        onSelect={() => {}}
      />
    );
    expect(out.textContent).toContain(en["home.filter.failed"]);
    expect(out.textContent).not.toContain(en["home.filter.all"]);
    const button = [...out.querySelectorAll("button")].find(
      (b) => b.textContent === en["home.filter.retry"]
    );
    expect(button).toBeDefined();
    act(() =>
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("a list still loading is a disabled button", () => {
    const out = mount(
      <ProjectFilterMenu
        read={{ state: "loading" }}
        selected={null}
        onSelect={() => {}}
      />
    );
    expect(out.querySelector("button")?.hasAttribute("disabled")).toBe(true);
  });

  it("a space with no project has no menu", () => {
    const out = mount(
      <ProjectFilterMenu
        read={{ state: "ready", projects: [] }}
        selected={null}
        onSelect={() => {}}
      />
    );
    expect(out.querySelector("button")).toBeNull();
  });
});

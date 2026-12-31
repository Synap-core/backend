// @vitest-environment jsdom
/**
 * The "For one project" menu in the space page's header: each project opens
 * the space as it sees it, a loading list is a disabled button, a
 * FAILED list is a sentence with Try again (never an empty menu), and a space with
 * no project has no menu to draw.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { en } from "../scope-home/copy";
import { ByProjectMenu } from "./by-project-menu";

const h = vi.hoisted(() => ({ pushed: [] as string[] }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: (href: string) => void h.pushed.push(href) }),
}));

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

describe("ByProjectMenu", () => {
  it("opens the space as the chosen project sees it", async () => {
    const out = mount(
      <ByProjectMenu spaceId="s-1" read={{ state: "ready", projects }} />
    );
    act(() => out.querySelector("button")!.click());
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2)
    );
    const second = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ][1]!;
    expect(second.textContent).toBe("Brand refresh");
    act(() => second.click());
    await vi.waitFor(() =>
      expect(h.pushed).toEqual(["/projects/p-2/spaces/s-1"])
    );
  });

  it("a failed list is an error with Try again, never an empty menu", () => {
    const retry = vi.fn();
    const out = mount(
      <ByProjectMenu spaceId="s-1" read={{ state: "failed", retry }} />
    );
    expect(out.textContent).toContain(en["home.filter.failed"]);
    expect(out.textContent).not.toContain(en["home.filter.open"]);
    const button = [...out.querySelectorAll("button")].find(
      (b) => b.textContent === "Try again"
    );
    expect(button).toBeDefined();
    act(() =>
      button!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("a list still loading is a disabled button", () => {
    const out = mount(
      <ByProjectMenu spaceId="s-1" read={{ state: "loading" }} />
    );
    expect(out.querySelector("button")?.hasAttribute("disabled")).toBe(true);
  });

  it("a space with no project has no menu", () => {
    const out = mount(
      <ByProjectMenu spaceId="s-1" read={{ state: "ready", projects: [] }} />
    );
    expect(out.querySelector("button")).toBeNull();
  });
});

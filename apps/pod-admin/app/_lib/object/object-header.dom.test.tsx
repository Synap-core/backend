// @vitest-environment jsdom
/**
 * Review 0d30741a: object pages were titled by their kind alone ("Entity",
 * "Job"), in the tab and the route announcer (WCAG 2.4.2). The header sets
 * the tab's title to the object's name once it is read.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));

import { ObjectHeader } from "./object-header";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount(title: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ObjectHeader kind="entity" title={title} />));
}

describe("the object page's tab title", () => {
  it("is the object's name, never its kind", () => {
    document.title = "Entity";
    mount("Ship the onboarding");
    expect(document.title).toBe("Ship the onboarding");
  });

  it("a name it has not read yet leaves the title as it is", () => {
    document.title = "Entity";
    mount("  ");
    expect(document.title).toBe("Entity");
  });
});

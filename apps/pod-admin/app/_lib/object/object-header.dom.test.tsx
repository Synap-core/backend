// @vitest-environment jsdom
/**
 * Review 0d30741a: object pages were titled by their kind alone ("Entity",
 * "Session"), in the tab and the route announcer (WCAG 2.4.2). The header sets
 * the tab's title to the object's name once it is read.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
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

describe("the object page's trail of parents", () => {
  it("is phone-only: one Back link naming the nearest parent, no desktop trail", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <ObjectHeader
          kind="entity"
          title="Map"
          breadcrumb={[
            { label: "Projects", href: "/projects" },
            { label: "Synap", href: "/projects/p1" },
            { label: "Map" },
          ]}
        />
      )
    );
    const nav = host.querySelector('nav[aria-label="Breadcrumb"]');
    // Hidden from md up: the top bar's lens names the project and space.
    expect(nav?.className).toContain("md:hidden");
    const links = Array.from(nav?.querySelectorAll("a") ?? []);
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/projects/p1");
    expect(links[0].textContent).toBe("Synap");
    expect(nav?.textContent).not.toContain("/");
  });
});

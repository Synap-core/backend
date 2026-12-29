// @vitest-environment jsdom
/**
 * A sub-project's page names its parent in the lens: a breadcrumb door to the
 * parent's page, before the project's own name. A project with no visible
 * parent draws none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  PROJECT: "d4b84ad8-6fbe-4c09-9cee-5715be1637d9",
  PARENT: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  parent: null as null | { id: string; name: string; status: string },
}));

vi.mock("../../../lib/trpc", () => {
  const read = () => ({
    data: {
      project: { id: h.PROJECT, name: "Launch", colorSlot: null, icon: null },
      parent: h.parent,
      children: [],
    },
    isLoading: false,
    isError: false,
    refetch: async () => {},
  });
  const idle = {
    data: undefined,
    isLoading: false,
    isError: false,
    refetch: async () => {},
  };
  const door = (path = ""): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key: string) => {
        if (key === "useQuery")
          return () => (path === ".projects.get" ? read() : idle);
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutate: () => {},
            mutateAsync: async () => ({}),
          });
        if (key === "useUtils") return () => door();
        return door(`${path}.${key}`);
      },
    });
  return { trpc: door() };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/home",
  useSearchParams: () => new URLSearchParams(`scope=project:${h.PROJECT}`),
}));

import { LensHeader } from "./lens-header";

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  h.parent = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the lens of a sub-project", () => {
  it("names its parent as a door before its own name", async () => {
    h.parent = { id: h.PARENT, name: "Programme", status: "active" };
    await act(async () => root.render(<LensHeader />));
    const door = host.querySelector<HTMLAnchorElement>("[data-lens-parent]");
    expect(door?.textContent).toBe("Programme");
    expect(door?.getAttribute("href")).toContain(h.PARENT);
    const own = host.querySelector("[data-lens-place='project']")!;
    expect(
      door!.compareDocumentPosition(own) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("draws no breadcrumb for a project with no visible parent", async () => {
    await act(async () => root.render(<LensHeader />));
    expect(host.querySelector("[data-lens-parent]")).toBeNull();
    expect(host.querySelector("[data-lens-place='project']")).not.toBeNull();
  });
});

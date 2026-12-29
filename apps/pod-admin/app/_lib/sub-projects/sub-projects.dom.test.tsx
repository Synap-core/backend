// @vitest-environment jsdom
/**
 * A project's Sub-projects section: rows that are doors (capped, "Show all"),
 * ONE quiet invitation when there are none, which creates with this parent
 * and lands on the new project, and a failed read that says so with Retry
 * instead of passing for "none".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PARENT = "11111111-1111-4111-8111-111111111111";
const NEW = "99999999-9999-4999-8999-999999999999";

const h = vi.hoisted(() => ({
  read: {} as {
    data?: { children: { id: string; name: string; status: string }[] };
    isLoading?: boolean;
    isError?: boolean;
  },
  refetched: 0,
  created: [] as unknown[],
  outcome: { status: "created", projectId: "" } as Record<string, unknown>,
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
}));
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ projects: { get: { invalidate: async () => {} } } }),
    projects: {
      get: {
        useQuery: () => ({
          isLoading: false,
          isError: false,
          ...h.read,
          refetch: async () => {
            h.refetched += 1;
          },
        }),
      },
      create: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.created.push(input);
            return h.outcome;
          },
        }),
      },
    },
  },
}));

import { en } from "./copy";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { SUB_PROJECT_CAP, SubProjects } from "./sub-projects";

const kids = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `0000000${i}-0000-4000-8000-000000000000`,
    name: `Kid ${i}`,
    status: "active",
  }));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  h.read = { data: { children: [] } };
  h.refetched = 0;
  h.created = [];
  h.outcome = { status: "created", projectId: NEW };
  h.push.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = () =>
  act(async () => root.render(<SubProjects projectId={PARENT} />));
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);

describe("the Sub-projects section", () => {
  it("lists each sub-project as a door to its own page", async () => {
    h.read = { data: { children: kids(2) } };
    await render();
    const doors = [
      ...host.querySelectorAll<HTMLAnchorElement>("a[data-sub-project]"),
    ];
    expect(doors.map((a) => a.textContent)).toEqual(["Kid 0", "Kid 1"]);
    expect(doors[0]!.getAttribute("href")).toBe(
      "/projects/00000000-0000-4000-8000-000000000000"
    );
    expect(host.querySelector("h2")?.textContent).toBe(
      resolveObjectNounPlural("sub_project", "en")
    );
    expect(button(en["sub.showAll"].replace("{n}", "2"))).toBeUndefined();
  });

  it("caps the list and opens the rest with Show all", async () => {
    h.read = { data: { children: kids(SUB_PROJECT_CAP + 2) } };
    await render();
    expect(host.querySelectorAll("a[data-sub-project]").length).toBe(
      SUB_PROJECT_CAP
    );
    await act(async () =>
      button(
        en["sub.showAll"].replace("{n}", String(SUB_PROJECT_CAP + 2))
      )!.click()
    );
    expect(host.querySelectorAll("a[data-sub-project]").length).toBe(
      SUB_PROJECT_CAP + 2
    );
  });

  it("with none, shows ONE quiet invitation that creates with this parent and lands on it", async () => {
    await render();
    expect(host.querySelector("h2")).toBeNull();
    expect(host.querySelectorAll("button").length).toBe(1);
    await act(async () => button("Add a sub-project")!.click());
    const input = host.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!;
      set.call(input, "  Launch  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    );
    expect(h.created).toEqual([{ name: "Launch", parentProjectId: PARENT }]);
    expect(h.push).toHaveBeenCalledWith(`/projects/${NEW}`);
  });

  it("says a create waits for review, and does not navigate", async () => {
    h.outcome = { status: "proposed", projectId: "" };
    await render();
    await act(async () => button("Add a sub-project")!.click());
    const input = host.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(input, "X");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    );
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      en["sub.proposed"]
    );
    expect(h.push).not.toHaveBeenCalled();
  });

  it("a failed read is an error with Retry, never an empty section", async () => {
    h.read = { data: undefined, isError: true };
    await render();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "couldn’t be loaded"
    );
    expect(button("Add a sub-project")).toBeUndefined();
    const retry = [...host.querySelectorAll("button")].find(
      (b) => b.textContent
    );
    await act(async () => retry!.click());
    expect(h.refetched).toBe(1);
  });
});

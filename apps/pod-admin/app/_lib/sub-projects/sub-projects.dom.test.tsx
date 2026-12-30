// @vitest-environment jsdom
/**
 * A project's Sub-projects section: rows that are doors (capped, "Show all")
 * with their status as a mark, ONE quiet invitation when there are none,
 * which creates with this parent and lands on the new project, and a failed
 * read that says so with Retry instead of passing for "none". A reader the
 * pod would refuse (`mayEdit` false) is offered nothing to press; a name the
 * pod refuses as taken is said under the field with the name kept; a name
 * that already was a sub-project here opens it and says so.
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
    data?: {
      children: { id: string; name: string; status: string }[];
      mayEdit?: boolean;
    };
    isLoading?: boolean;
    isError?: boolean;
  },
  refetched: 0,
  created: [] as unknown[],
  outcome: { status: "created", projectId: "" } as Record<string, unknown>,
  refusal: null as unknown,
  push: vi.fn(),
  toasts: [] as string[],
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: (t: { title: string }) => h.toasts.push(t.title),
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
            if (h.refusal) throw h.refusal;
            return h.outcome;
          },
        }),
      },
    },
  },
}));

import { en } from "./copy";
import {
  resolveObjectNounPlural,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { SUB_PROJECT_CAP, SubProjects } from "./sub-projects";
import { PROJECT_NAME_TAKEN as NAME_TAKEN } from "../person-error";

const kids = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `0000000${i}-0000-4000-8000-000000000000`,
    name: `Kid ${i}`,
    status: "active",
  }));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  h.read = { data: { children: [], mayEdit: true } };
  h.refusal = null;
  h.toasts = [];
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
const showAll = (n: number) =>
  en["sub.showAll"]
    .replace("{n}", String(n))
    .replace(
      "{nouns}",
      resolveObjectNounPlural("sub_project", "en").toLowerCase()
    );
const typeName = async (value: string) => {
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submit = () =>
  act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  );

describe("the Sub-projects section", () => {
  it("lists each sub-project as a door to its own page", async () => {
    h.read = { data: { children: kids(2), mayEdit: true } };
    await render();
    const doors = [
      ...host.querySelectorAll<HTMLAnchorElement>("a[data-sub-project]"),
    ];
    expect(doors.map((a) => a.querySelector(".truncate")?.textContent)).toEqual(
      ["Kid 0", "Kid 1"]
    );
    expect(doors[0]!.getAttribute("href")).toBe(
      "/projects/00000000-0000-4000-8000-000000000000"
    );
    expect(host.querySelector("h2")?.textContent).toBe(
      resolveObjectNounPlural("sub_project", "en")
    );
    expect(button(showAll(2))).toBeUndefined();
  });

  it("caps the list and opens the rest with Show all", async () => {
    h.read = { data: { children: kids(SUB_PROJECT_CAP + 2), mayEdit: true } };
    await render();
    expect(host.querySelectorAll("a[data-sub-project]").length).toBe(
      SUB_PROJECT_CAP
    );
    await act(async () => button(showAll(SUB_PROJECT_CAP + 2))!.click());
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

  it("says a create waits for review, with a door to the request, and does not navigate", async () => {
    h.outcome = { status: "proposed", projectId: "", proposalId: "prop-1" };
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
    const status = host.querySelector('[role="status"]')!;
    expect(status.textContent).toContain(en["sub.proposed"]);
    expect(status.querySelector("a")?.getAttribute("href")).toBe(
      "/proposal/prop-1"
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
  it("each row carries its status as a mark", async () => {
    h.read = {
      data: {
        children: [
          { id: "a", name: "Live", status: "active" },
          { id: "b", name: "Done", status: "completed" },
        ],
        mayEdit: true,
      },
    };
    await render();
    const marks = [...host.querySelectorAll("[data-sub-project-status]")].map(
      (m) => m.textContent
    );
    expect(marks).toEqual([
      resolveStatusLabel("active", "en"),
      resolveStatusLabel("completed", "en"),
    ]);
  });

  it("a reader the pod would refuse is offered nothing to press: rows stay, no Add", async () => {
    h.read = { data: { children: kids(2), mayEdit: false } };
    await render();
    expect(host.querySelectorAll("a[data-sub-project]").length).toBe(2);
    expect(button("Add a sub-project")).toBeUndefined();
    expect(host.querySelectorAll("button").length).toBe(0);
  });

  it("a read that does not say mayEdit (the apps' sample world) is a NO: no Add", async () => {
    h.read = { data: { children: kids(1) } };
    await render();
    expect(host.querySelectorAll("a[data-sub-project]").length).toBe(1);
    expect(button("Add a sub-project")).toBeUndefined();
  });

  it("with none and no right to add, the section is left out", async () => {
    h.read = { data: { children: [], mayEdit: false } };
    await render();
    expect(host.querySelector('[data-testid="sub-projects"]')).toBeNull();
  });

  it("a taken name is said under the field, the name kept, nothing opened", async () => {
    h.refusal = Object.assign(new Error("You already have a project …"), {
      data: { code: "CONFLICT", reasonCode: NAME_TAKEN },
    });
    await render();
    await act(async () => button("Add a sub-project")!.click());
    await typeName("Website");
    await submit();
    expect(host.querySelector("input")!.value).toBe("Website");
    expect(host.textContent).toContain(
      en["sub.nameTaken"].replace("{name}", "Website")
    );
    // Not the dead end "Try again".
    expect(host.textContent).not.toContain("Try again");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("any other refusal is said in words, the form kept", async () => {
    h.refusal = new Error("boom");
    await render();
    await act(async () => button("Add a sub-project")!.click());
    await typeName("X");
    await submit();
    expect(host.querySelector('[role="alert"]')).toBeTruthy();
    expect(host.querySelector("form")).toBeTruthy();
  });

  it("a name that already was a sub-project here opens it and says so", async () => {
    h.outcome = {
      status: "deduped",
      existing: true,
      projectId: NEW,
      reusedProjectId: NEW,
      name: "Launch",
    };
    await render();
    await act(async () => button("Add a sub-project")!.click());
    await typeName("launch");
    await submit();
    expect(h.toasts).toEqual([
      en["sub.deduped"]
        .replace("{name}", "Launch")
        .replace("{noun}", "sub-project"),
    ]);
    expect(h.push).toHaveBeenCalledWith(`/projects/${NEW}`);
  });

  it("Escape closes the form", async () => {
    await render();
    await act(async () => button("Add a sub-project")!.click());
    const input = host.querySelector("input")!;
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )
    );
    expect(host.querySelector("form")).toBeNull();
    expect(button("Add a sub-project")).toBeTruthy();
  });

  it("while it loads, one skeleton row holds the section's place", async () => {
    h.read = { data: undefined, isLoading: true };
    await render();
    expect(
      host.querySelector('[data-testid="sub-projects"] [aria-busy="true"]')
    ).toBeTruthy();
  });
});

// @vitest-environment jsdom
/**
 * A custom role's page, "Also update the N agents that hold it" (founder
 * decision D2): the pod's reads and both writes are stubs; each write is
 * recorded. Rows: the box shows only while an agent holds the role exactly
 * (a customised one does not count), it is on by default, a changed level
 * that gives more waits for Save under its warning, then calls
 * `grantRoles.reapply` with what the role gave BEFORE; unchecked, it saves
 * at once and only the role. Not covered: the look, the toasts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  sent: [] as Array<{ path: string; input: unknown }>,
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.answers.get(path),
            isLoading: false,
            isError: false,
            isSuccess: true,
            error: null,
            refetch: () => undefined,
          });
        if (key === "useMutation")
          return (opts?: { onSuccess?: () => void }) => ({
            isPending: false,
            mutate: (input: unknown, o?: { onSuccess?: () => void }) => {
              h.sent.push({ path, input });
              opts?.onSuccess?.();
              o?.onSuccess?.();
            },
          });
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate") return () => Promise.resolve();
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("../../../_lib/presence/use-sensitive-actions", () => ({
  useUpdateRole: (defaults?: {
    onSuccess?: (result: unknown, input: unknown) => void;
  }) => ({
    isPending: false,
    // The real door: a call's own handlers replace the page's.
    mutate: (
      input: unknown,
      handlers?: { onSuccess?: (result: unknown, input: unknown) => void }
    ) => {
      h.sent.push({ path: "grantRoles.update", input });
      (handlers?.onSuccess ?? defaults?.onSuccess)?.(undefined, input);
    },
  }),
  useReapplyRole: () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      h.sent.push({ path: "grantRoles.reapply", input });
      return { updated: 2, proposed: 0, failed: [] };
    },
  }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "c0000000-0000-4000-8000-000000000001" }),
  usePathname: () => "/permissions/roles/c0000000-0000-4000-8000-000000000001",
  useRouter: () => ({ push() {}, replace() {} }),
}));

import RolePage from "../roles/[id]/page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const ROLE = "c0000000-0000-4000-8000-000000000001";
const BEFORE = ["entity.read"];
const holder = (id: string, state: string) => ({
  kind: "agent",
  id,
  name: id,
  onBehalfOf: "u",
  keyIds: [],
  match: "lineage",
  state,
});

function answer(states: string[]) {
  h.answers.set("grantRoles.list", [
    {
      id: ROLE,
      name: "Sales helper",
      description: "",
      stored: true,
      scope: "pod",
      createdBy: null,
      grant: { permissions: BEFORE },
    },
  ]);
  h.answers.set("grantRoles.holders", {
    canManage: true,
    scope: "pod",
    roles: [
      {
        roleId: ROLE,
        stored: true,
        match: "lineage",
        holders: states.map((s, i) => holder(`a${i}`, s)),
      },
    ],
  });
}

let root: Root | null = null;
function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<RolePage />);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.answers.clear();
  h.sent.length = 0;
});

const box = () =>
  [...document.querySelectorAll("label")]
    .find((l) => l.textContent?.startsWith("Also update"))
    ?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;

/** Choose a level the role does not give yet, on its first area. */
async function changeALevel() {
  const radio = [
    ...document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  ].find((r) => !r.checked && r.value !== "none");
  expect(radio).toBeTruthy();
  await act(async () => radio!.click());
}

const press = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
};

describe("a role edit can reach the agents that hold it", () => {
  it("offers it, on, for the agents that hold it exactly, and reapplies with what the role gave before", async () => {
    answer(["holds", "holds", "customised"]);
    mount();
    expect(document.body.textContent).toContain(
      "Also update the 2 agents that hold it"
    );
    expect(box()?.checked).toBe(true);
    await changeALevel();
    expect(document.body.textContent).toContain(
      "The 2 agents that hold it will be able to do more."
    );
    expect(h.sent).toEqual([]);
    await press("Save");
    expect(document.body.textContent).toContain("Saved");
    expect(h.sent.map((s) => s.path)).toEqual([
      "grantRoles.update",
      "grantRoles.reapply",
    ]);
    expect(h.sent[1]!.input).toEqual({
      id: ROLE,
      previous: { permissions: BEFORE },
    });
  });

  it("unchecked, only the role is saved", async () => {
    answer(["holds"]);
    mount();
    act(() => box()!.click());
    expect(box()?.checked).toBe(false);
    await changeALevel();
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.update"]);
  });

  it("no box when no agent holds it exactly", () => {
    answer(["customised", "narrowed"]);
    mount();
    expect(box()).toBeNull();
  });
});

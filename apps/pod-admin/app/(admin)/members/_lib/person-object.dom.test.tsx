// @vitest-environment jsdom
/**
 * A person's page (lane T5) in a real DOM, tRPC stubbed: a viewer who is not
 * a pod admin is shown no admin act on it (no ⋯ menu, no seat change or
 * removal, no invite, no pod-role change), and a pod owner is shown them all
 * (the control); and the people stacks on Permissions and Roles are doors to
 * the page. Not covered: the look, the menu's opening, the pod's own gates.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  search: "",
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.answers.get(path),
            isLoading: false,
            isSuccess: h.answers.has(path),
            isError: false,
            error: null,
            refetch: () => undefined,
          });
        if (key === "useMutation")
          return () => ({ mutate() {}, isPending: false });
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate") return () => Promise.resolve();
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("../../../_lib/presence/use-sensitive-actions", () => {
  const door = () => () => ({
    isPending: false,
    mutateAsync: async () => ({}),
  });
  return {
    useSetKeyGrants: door(),
    useSetAgentPosture: door(),
    useChangeAccess: door(),
  };
});
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: unknown;
    href: string;
  }) => (
    <a {...rest} href={href}>
      {children as never}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/members/u1",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: unknown }) => (
    <div>{children as never}</div>
  );
  return {
    ...real,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu: Pass,
    DropdownItem: Pass,
  };
});

import { personAccessHref, personHref } from "../../../../lib/console-nav";
import { HolderStack } from "../../../_lib/access/holder-stack";
import { consoleFrame } from "../../../_lib/object/views/object-frame";
import { ConsoleRoleProvider } from "../../components/side-nav-role";
import { PersonObject } from "./person-object";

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

const ID = "22222222-2222-4222-8222-222222222222";

let root: Root | null = null;
function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.answers.clear();
  h.search = "";
});

const body = () => document.body.textContent ?? "";
const labelled = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`);

function open(admin: boolean, tab = "") {
  h.search = tab;
  h.answers.set("workspaces.listPodMembers", [
    {
      id: ID,
      name: "Léa Martin",
      email: "lea@example.com",
      avatarUrl: null,
      primaryRole: "editor",
      workspaceCount: 1,
      workspaces: [
        { id: "w1", name: "Brand", role: "editor", joinedAt: "2026-12-01" },
      ],
    },
  ]);
  h.answers.set("access.list", {
    holders: [
      { id: ID, name: "Léa Martin", role: { source: "pod", role: "member" } },
    ],
  });
  h.answers.set("workspaces.ownerChange", { isOwner: true, pending: null });
  h.answers.set("users.me", { id: "viewer" });
  h.answers.set("agentUsers.list", []);
  h.answers.set("access.forHolder", {
    holder: { kind: "member", id: ID, name: "Léa Martin" },
    state: "limited",
    sentence: "Can change records.",
    areas: [],
    where: { spaces: [] },
    ceiling: null,
    hosted: null,
    mayChange: false,
    changeDoor: "none",
  });
  mount(
    <ConsoleRoleProvider role={admin ? "admin" : "member"}>
      <PersonObject
        id={ID}
        frame={consoleFrame({ label: "People", href: "/members" })}
        viewerIsPodAdmin={admin}
        onRemoved={() => undefined}
      />
    </ConsoleRoleProvider>
  );
}

const MENU = ["Reset password", "Revoke all keys", "Remove from pod"];

describe("a person's page", () => {
  it("shows a viewer who is not a pod admin no admin act", () => {
    open(false);
    expect(body()).toContain("Léa Martin");
    expect(body()).toContain("Brand");
    for (const act of MENU) expect(body()).not.toContain(act);
    expect(body()).not.toContain("Add to spaces");
    expect(labelled("Remove from Brand")).toBeNull();
    expect(labelled("Role in Brand")).toBeNull();
  });

  it("shows a pod admin the seat acts and the More menu", () => {
    open(true);
    for (const act of MENU) expect(body()).toContain(act);
    expect(body()).toContain("Add to spaces");
    expect(labelled("Remove from Brand")).not.toBeNull();
  });

  it("opens May do from the pod-role chip, where the role is changed", () => {
    open(true);
    expect(labelled("Member: what they can do")?.getAttribute("href")).toBe(
      personAccessHref(ID)
    );
  });

  it("changes the pod role from May do, for the owner only an admin sees", () => {
    open(true, "tab=may");
    expect(body()).toContain("Make admin");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    open(false, "tab=may");
    expect(body()).not.toContain("Make admin");
  });
});

describe("the people stacks", () => {
  it("open each person's page", () => {
    mount(
      <HolderStack
        label="1 person"
        holders={[
          { id: ID, name: "Léa", kind: "person", href: personHref(ID) },
        ]}
      />
    );
    expect(labelled("Léa")?.getAttribute("href")).toBe(personHref(ID));
  });
});

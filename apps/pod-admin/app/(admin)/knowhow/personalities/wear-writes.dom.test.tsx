// @vitest-environment jsdom
/**
 * Who wears a personality is changed through the SAME mutations as the
 * agent's Knows tab (`personalities.setAgentDefault` / `addToAgent` /
 * `removeFromAgent`): a row's "Add" picker and an own agent's remove control.
 * Stubbed: the tRPC client, and HeroUI's dropdown (drawn open, as buttons).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  calls: [] as Array<[string, unknown]>,
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const React = await import("react");
  type Item = ReactElement<{ children?: ReactNode }>;
  const Act = React.createContext<(key: string) => void>(() => {});
  const asButton = (el: Item, act: (key: string) => void) => (
    <button key={el.key} data-item={el.key} onClick={() => act(String(el.key))}>
      {el.props.children}
    </button>
  );
  return {
    ...(await importOriginal<typeof import("@heroui/react")>()),
    Dropdown: ({ children }: { children: ReactNode }) => <>{children}</>,
    DropdownTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
    DropdownItem: () => null,
    // A menu from `items` (the Knows tab) or from sections (the picker).
    DropdownMenu: <T,>({
      items,
      onAction,
      children,
    }: {
      items?: T[];
      onAction: (key: string) => void;
      children: ((item: T) => Item) | ReactNode;
    }) =>
      items ? (
        <span>
          {items.map((item) =>
            asButton((children as (item: T) => Item)(item), onAction)
          )}
        </span>
      ) : (
        <Act.Provider value={onAction}>
          <span>{children as ReactNode}</span>
        </Act.Provider>
      ),
    DropdownSection: function Section({
      title,
      children,
    }: {
      title: string;
      children: ReactNode;
    }) {
      const act = React.useContext(Act);
      return (
        <span data-section={title}>
          {React.Children.map(children, (el) => asButton(el as Item, act))}
        </span>
      );
    },
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("../../../../lib/trpc", () => {
  const ok = (data: unknown) => ({
    data,
    error: null,
    isLoading: false,
    isError: false,
    refetch: async () => {},
  });
  const read = (data: unknown) => ({ useQuery: () => ok(data) });
  const write = (name: string) => ({
    useMutation: () => ({
      isPending: false,
      error: null,
      mutate: (input: unknown) => h.calls.push([name, input]),
      mutateAsync: async (input: unknown) => h.calls.push([name, input]),
    }),
  });
  const dev = {
    id: "p1",
    slug: "dev",
    name: "Dev",
    skills: [],
    scope: "pod",
    archived: false,
  };
  const cto = { ...dev, id: "p2", slug: "cto", name: "CTO" };
  const claude = (isDefault: boolean) => ({
    agentUserId: "claude",
    name: "Claude Code",
    isDefault,
  });
  return {
    trpc: {
      useUtils: () => ({}),
      useQueries: (make: (q: unknown) => unknown[]) =>
        make({
          personalities: {
            usedBy: ({ slug }: { slug: string }) =>
              ok({ agents: [claude(slug === "dev")] }),
          },
          skills: { list: () => ok({ skills: [] }) },
        }),
      users: { me: read({ id: "me" }) },
      workspaces: { listPodMembers: read([{ id: "lee", name: "Lee" }]) },
      agentUsers: {
        list: read([
          { id: "claude", name: "Claude Code", createdByUserId: "me" },
          { id: "muse", name: "Muse", createdByUserId: "lee" },
        ]),
        roster: read({ agents: [] }),
      },
      personalities: {
        list: read({ personalities: [dev, cto] }),
        forAgent: read({ defaultSlug: null, default: null, available: [] }),
        setAgentDefault: write("setAgentDefault"),
        addToAgent: write("addToAgent"),
        removeFromAgent: write("removeFromAgent"),
      },
    },
  };
});

import { AgentPersonalities } from "../../../_lib/object/views/agent-tabs";
import PersonalitiesPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  h.calls.length = 0;
});

function mount(node: ReactNode) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(node));
}

/** The items of the "Add" picker labelled `label`. */
function picker(label: string): HTMLElement[] {
  const trigger = host.querySelector(`button[aria-label="${label}"]`)!;
  return [
    ...trigger.parentElement!.querySelectorAll<HTMLElement>("[data-item]"),
  ];
}

/** Pick `item` ("<hold>|<agent>") in the "Add" picker labelled `label`. */
async function pick(label: string, item: string) {
  const button = picker(label).find((b) => b.dataset.item === item)!;
  await act(async () => button.click());
}

/** Press the control a screen reader names `label`. */
async function press(label: string) {
  const button = host.querySelector<HTMLElement>(
    `button[aria-label="${label}"]`
  )!;
  await act(async () => button.click());
}

describe("who wears a personality, changed on the list", () => {
  it("makes a default with the Knows tab's mutation", async () => {
    mount(<AgentPersonalities agentUserId="claude" mayChange />);
    const onTab = host.querySelector<HTMLElement>('[data-item="cto"]')!;
    await act(async () => onTab.click());
    const tab = [...h.calls];
    expect(tab).toEqual([
      ["setAgentDefault", { agentUserId: "claude", slug: "cto" }],
    ]);

    act(() => root!.unmount());
    host.remove();
    h.calls.length = 0;
    mount(<PersonalitiesPage />);
    await pick("Add an agent to CTO", "default|claude");
    expect(h.calls).toEqual(tab);
  });

  it("removes a 'can also be', and a default, with the pod's own writes", async () => {
    mount(<PersonalitiesPage />);
    await press("Remove Claude Code from CTO");
    await press("Remove Claude Code from Dev");
    expect(h.calls).toEqual([
      ["removeFromAgent", { agentUserId: "claude", slug: "cto" }],
      ["setAgentDefault", { agentUserId: "claude", slug: null }],
    ]);
  });

  it("keeps a default as 'can also be': no default, then added", async () => {
    mount(<PersonalitiesPage />);
    await pick("Add an agent to Dev", "also|claude");
    expect(h.calls).toEqual([
      ["setAgentDefault", { agentUserId: "claude", slug: null }],
      ["addToAgent", { agentUserId: "claude", slug: "dev" }],
    ]);
  });

  it("offers only the reader's own agents, as default or 'can also be'", () => {
    mount(<PersonalitiesPage />);
    expect(picker("Add an agent to Dev").map((b) => b.dataset.item)).toEqual([
      "default|claude",
      "also|claude",
    ]);
  });

  it("writes nothing when the agent already wears it that way", async () => {
    mount(<PersonalitiesPage />);
    await pick("Add an agent to Dev", "default|claude");
    expect(h.calls).toEqual([]);
  });
});

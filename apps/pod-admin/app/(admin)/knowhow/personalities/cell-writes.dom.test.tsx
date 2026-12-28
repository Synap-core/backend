// @vitest-environment jsdom
/**
 * A grid cell's menu writes through the SAME mutations as the agent's Knows
 * tab (`personalities.setAgentDefault` / `addToAgent` / `removeFromAgent`).
 * Stubbed: the tRPC client, and HeroUI's dropdown (drawn open, as buttons).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  calls: [] as Array<[string, unknown]>,
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Dropdown: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownItem: () => null,
  DropdownMenu: <T,>({
    items,
    onAction,
    children,
  }: {
    items: T[];
    onAction: (key: string) => void;
    children: (item: T) => ReactElement<{ children: ReactNode }>;
  }) => (
    <span>
      {items.map((item) => {
        const el = children(item);
        return (
          <button
            key={el.key}
            data-item={el.key}
            onClick={() => onAction(String(el.key))}
          >
            {el.props.children}
          </button>
        );
      })}
    </span>
  ),
}));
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
  return {
    trpc: {
      useUtils: () => ({}),
      useQueries: (make: (q: unknown) => unknown[]) =>
        make({
          personalities: {
            usedBy: ({ slug }: { slug: string }) =>
              ok({
                agents:
                  slug === "dev"
                    ? [{ agentUserId: "claude", isDefault: true }]
                    : [{ agentUserId: "claude", isDefault: false }],
              }),
          },
          skills: { list: () => ok({ skills: [] }) },
        }),
      users: { me: read({ id: "me" }) },
      workspaces: { listPodMembers: read([]) },
      agentUsers: {
        list: read([
          { id: "claude", name: "Claude Code", createdByUserId: "me" },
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

/** Pick `item` in the menu of the cell (or button) labelled `label`. */
async function pick(label: string, item: string) {
  const trigger = host.querySelector(`button[aria-label="${label}"]`)!;
  const button = trigger.parentElement!.querySelector<HTMLElement>(
    `[data-item="${item}"]`
  )!;
  await act(async () => button.click());
}

const DEFAULT = "Dev, Claude Code: Default";
const ALSO = "CTO, Claude Code: Can also be";

describe("a grid cell's menu", () => {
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
    await pick(ALSO, "default");
    expect(h.calls).toEqual(tab);
  });

  it("removes a 'can also be', and a default, with the pod's own writes", async () => {
    mount(<PersonalitiesPage />);
    await pick(ALSO, "none");
    await pick(DEFAULT, "none");
    expect(h.calls).toEqual([
      ["removeFromAgent", { agentUserId: "claude", slug: "cto" }],
      ["setAgentDefault", { agentUserId: "claude", slug: null }],
    ]);
  });

  it("keeps a default as 'can also be': no default, then added", async () => {
    mount(<PersonalitiesPage />);
    await pick(DEFAULT, "also");
    expect(h.calls).toEqual([
      ["setAgentDefault", { agentUserId: "claude", slug: null }],
      ["addToAgent", { agentUserId: "claude", slug: "dev" }],
    ]);
  });
});

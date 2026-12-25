// @vitest-environment jsdom
/**
 * An agent's access has ONE home, its page's May do (lane T6): every other
 * screen that used to set it is a door there. In a real DOM, tRPC and the
 * presence door stubbed. Each row fails if that screen edits again:
 *  - Your AI: one row (its role, a door to May do), no chooser;
 *  - the Permissions banner: the one tap stays, Customise is a link;
 *  - "Who can do what"'s Why drawer: an agent's and a computer's action is
 *    the door to their page, on the area, and so is a person's; a person's
 *    key keeps Change;
 *  - the Keys drawer: an agent's key is read-only, a person's is not;
 *  - an agent whose keys the viewer's list lacks changes by ROLE too.
 * Not covered: the look, the scroll to the asked area.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  sent: [] as Array<{ path: string; input: unknown }>,
}));

vi.mock("../../../lib/trpc", () => {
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
vi.mock("../presence/use-sensitive-actions", () => {
  const door = (path: string) => () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      h.sent.push({ path, input });
      return { status: "updated" };
    },
  });
  return {
    useSetKeyGrants: door("apiKeys.setGrants"),
    useSetAgentPosture: door("agentUsers.setPosture"),
    useChangeAccess: door("access.change"),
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
  usePathname: () => "/agents",
  useRouter: () => ({ push() {}, replace() {} }),
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  // HeroUI's ModalContent / DrawerContent take `(onClose) => node`.
  const Pass = ({ children }: { children?: unknown }) => (
    <div>
      {
        (typeof children === "function"
          ? (children as (close: () => void) => unknown)(() => undefined)
          : children) as never
      }
    </div>
  );
  const Open = ({
    isOpen,
    children,
  }: {
    isOpen?: boolean;
    children?: unknown;
  }) => (isOpen ? <div role="dialog">{children as never}</div> : null);
  return {
    ...real,
    Modal: Open,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
    Drawer: Open,
    DrawerContent: Pass,
    DrawerHeader: Pass,
    DrawerBody: Pass,
    DrawerFooter: Pass,
  };
});

import { ACCESS_AREAS } from "@synap-core/types/grants";
import {
  agentHref,
  computerHref,
  personAccessHref,
} from "../../../lib/console-nav";
import { AccessWhyDrawer } from "../../(admin)/access/_lib/access-why";
import { YourAiTab } from "../../(admin)/intelligence/_lib/your-ai-tab";
import { KeyDrawer } from "../../(admin)/keys/_lib/key-drawer";
import { SynapAiBanner } from "../../(admin)/permissions/_lib/synap-ai-banner";
import { AgentAccess } from "./agent-access";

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

const AGENT = "11111111-1111-4111-8111-111111111111";
const KEY = "e34d39dc-a912-4fec-86aa-d3b7affd1f7c";
const NORMAL_ID = "agent-read-propose";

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
  h.sent.length = 0;
});

const body = () => document.body.textContent ?? "";
const hrefs = () =>
  [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
const button = (label: RegExp) =>
  [...document.querySelectorAll("button")].find((b) =>
    label.test(b.textContent ?? "")
  );
async function press(el: Element | undefined) {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

function roles() {
  h.answers.set("grantRoles.list", []);
  h.answers.set("grantRoles.holders", {
    canManage: true,
    scope: "pod",
    roles: [
      {
        roleId: NORMAL_ID,
        stored: false,
        match: "lineage",
        holders: [{ kind: "agent", id: AGENT, name: "Codex", state: "holds" }],
      },
    ],
  });
}

function reading(kind: string, id: string, name: string) {
  h.answers.set("access.forHolder", {
    holder: { kind, id, name },
    state: "limited",
    sentence: "Can read notes.",
    areas: [],
    where: { spaces: [] },
    ceiling: null,
    hosted: null,
    mayChange: true,
    changeDoor: "editor",
  });
}

const synapAi = (connected: boolean) =>
  h.answers.set("synapAi.status", {
    connected,
    paused: false,
    keyId: KEY,
    agentUserId: AGENT,
    grants: connected
      ? [{ permissions: ["entity.*.read"], workspaceIds: null }]
      : [],
  });

const MAY = `${agentHref(AGENT)}?tab=may`;

describe("Your AI: one row, no chooser", () => {
  it("names its role and opens May do", () => {
    synapAi(true);
    roles();
    mount(<YourAiTab />);
    expect(body()).toContain("Synap AI may do:");
    expect(body()).toContain("Normal");
    expect(hrefs()).toContain(MAY);
    expect(button(/Choose what it may do/)).toBeUndefined();
  });

  it("not connected: the choice is a door to May do", () => {
    synapAi(false);
    roles();
    mount(<YourAiTab />);
    const door = [...document.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("Choose what it may do")
    );
    expect(door?.getAttribute("href")).toBe(MAY);
  });
});

describe("the Permissions banner", () => {
  it("keeps the one tap; Customise is a link to May do", () => {
    synapAi(false);
    mount(<SynapAiBanner />);
    expect(button(/Connect with Normal/)).toBeTruthy();
    const link = [...document.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("Customise")
    );
    expect(link?.getAttribute("href")).toBe(MAY);
  });
});

describe("the Why drawer", () => {
  const id = ACCESS_AREAS[0]!.id;
  const why = (kind: "agent" | "computer" | "key" | "member", name: string) => {
    reading(kind, AGENT, name);
    // A person's reading has no editor of its own.
    if (kind === "member")
      h.answers.set("access.forHolder", {
        ...(h.answers.get("access.forHolder") as object),
        mayChange: false,
        changeDoor: "none",
      });
    const cell = {
      area: id,
      level: "see",
      places: [],
      source: null,
      clippedBy: null,
      partial: false,
    };
    mount(
      <AccessWhyDrawer
        target={
          {
            row: {
              holder: { kind, id: AGENT, name, state: "limited" },
              cells: { [id]: cell },
            },
            area: id,
          } as never
        }
        spaceNames={{}}
        onClose={() => undefined}
      />
    );
  };

  it("an agent's action is the door to its page, on the area", () => {
    why("agent", "Codex");
    expect(body()).toContain("Change on Codex’s page");
    expect(hrefs()).toContain(`${MAY}&area=${id}`);
    expect(button(/^Change$/)).toBeUndefined();
  });

  it("a computer's action is the door to its page's Settings", () => {
    why("computer", "Mac");
    expect(hrefs()).toContain(`${computerHref(AGENT)}?tab=settings&area=${id}`);
    expect(button(/^Change$/)).toBeUndefined();
  });

  it("a person's action is the door to their page, on the area", () => {
    why("member", "Léa");
    expect(body()).toContain("Change on Léa’s page");
    expect(hrefs()).toContain(personAccessHref(AGENT, id));
    expect(button(/^Change$/)).toBeUndefined();
  });

  it("a person's key keeps Change here", () => {
    why("key", "My token");
    expect(button(/^Change$/)).toBeTruthy();
    expect(body()).not.toContain("Change on");
  });
});

describe("the Keys drawer", () => {
  const open = (kind: "agent" | "person", name: string) => {
    reading("key", KEY, "A key");
    h.answers.set("apiKeys.adminKeyDetail", {
      grants: [],
      usage: { retentionDays: 30, days: [], clients: [] },
      proposals: [],
      sessions: [],
    });
    mount(
      <KeyDrawer
        apiKey={{
          id: KEY,
          userId: AGENT,
          keyName: "A key",
          keyPrefix: "synap_user",
          isActive: true,
          holder: { kind, name },
        }}
        onClose={() => undefined}
      />
    );
  };

  it("an agent's key is read-only, with the door to its page", () => {
    open("agent", "Codex");
    expect(body()).toContain("Change on Codex’s page");
    expect(hrefs()).toContain(MAY);
    expect(button(/^Change$/)).toBeUndefined();
  });

  it("keeps the key prefix behind Details", async () => {
    open("person", "Ada");
    expect(body()).not.toContain("synap_user");
    await press(button(/Details/));
    expect(body()).toContain("synap_user");
  });

  it("a person's own key keeps Change", () => {
    open("person", "Ada");
    expect(button(/^Change$/)).toBeTruthy();
  });
});

describe("an agent whose keys the viewer's list lacks", () => {
  it("changes by role, through the role door, never by area here", async () => {
    reading("agent", AGENT, "Codex");
    roles();
    h.answers.set("apiKeys.list", []);
    h.answers.set("agentUsers.governance", { postures: { pod: null } });
    h.answers.set("workspaces.list", []);
    h.answers.set("governanceRules.podMode", { mode: "optimistic" });
    mount(<AgentAccess agentUserId={AGENT} />);
    await press(button(/^Change role$/));
    await press(
      document.querySelector('input[value="agent-read-suggest"]') ?? undefined
    );
    await press(button(/^Save$/));
    expect(h.sent[0]).toEqual({
      path: "access.change",
      input: {
        holder: { kind: "agent", id: AGENT },
        change: { kind: "role", presetId: "agent-read-suggest" },
      },
    });
  });
});

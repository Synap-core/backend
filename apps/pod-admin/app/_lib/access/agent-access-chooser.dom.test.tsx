// @vitest-environment jsdom
/**
 * The ONE access chooser in a real DOM (jsdom): what a person sees first and
 * what Save sends. tRPC and the presence door are stubs: each read answers
 * from a table, each write is recorded. Rows, each ruling out a wrong
 * outcome:
 *  - a first connect pre-selects Normal, offers no Full access, and Connect
 *    sends Normal BY ID and no posture (rules out "an AI is offered Full
 *    access" and "the client builds the grant");
 *  - a custom role with spaces locks Where ("Brand only") and is sent
 *    with no `where`; a customised agent reads "· customised";
 *  - the kind-by-kind grid never shows by default: only under Customise
 *    (rules out the founder's "click every box" dialog as the first screen);
 *  - "Asks first" is a setting, not a role in the list: setting it sends the
 *    posture and no role;
 *  - what always asks is listed, and Careful adds its line;
 *  - a failed read of its posture is the failure with Try again, never a guess.
 * Not covered: the look, the dialog variant's modal (same body).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  failed: new Set<string>(),
  sent: [] as Array<{ path: string; input: unknown }>,
  /** Writes the pod refuses, with the code it answers. */
  refused: new Map<string, string>(),
  invalidated: [] as string[],
  loading: new Set<string>(),
}));

vi.mock("../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.loading.has(path) ? undefined : h.answers.get(path),
            isLoading: h.loading.has(path),
            isError: h.failed.has(path),
            error: h.failed.has(path) ? new Error("down") : null,
            refetch: () => undefined,
          });
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate")
          return () => {
            h.invalidated.push(path);
            return Promise.resolve();
          };
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
vi.mock("../presence/use-sensitive-actions", () => {
  const door = (path: string) => () => ({
    isPending: false,
    mutateAsync: async (input: unknown) => {
      if (h.refused.has(path))
        throw Object.assign(new Error("refused"), {
          data: { code: h.refused.get(path) },
        });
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
    target,
    rel,
  }: {
    children: unknown;
    href: string;
    target?: string;
    rel?: string;
  }) => (
    <a href={href} target={target} rel={rel}>
      {children as never}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/a1",
  useRouter: () => ({ push() {}, replace() {} }),
}));
// The kind-by-kind grid: a marker with its own Close, so the test sees
// whether it is drawn and can hand back to the chooser.
vi.mock("../../(admin)/keys/_lib/key-permissions-modal", () => ({
  KeyPermissionsModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="key-grid">
      <button type="button" onClick={onClose}>
        Close grid
      </button>
    </div>
  ),
}));
// HeroUI 2.2's Modal draws its children only while open (the review's M1):
// the same here, so a draft kept inside the modal would be lost on close.
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: unknown }) => (
    <div>{children as never}</div>
  );
  return {
    ...real,
    Modal: ({
      isOpen,
      children,
      ...rest
    }: {
      isOpen?: boolean;
      children?: unknown;
      "data-testid"?: string;
    }) =>
      isOpen ? (
        <div role="dialog" data-testid={rest["data-testid"]}>
          {children as never}
        </div>
      ) : null,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
  };
});

import {
  aiDefaultCapabilities,
  normalizeGrantPermissions,
} from "@synap-core/types/grants";
import { AgentAccessChooser } from "./agent-access-chooser";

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

const KEY = "e34d39dc-a912-4fec-86aa-d3b7affd1f7c";
const AGENT = "11111111-1111-4111-8111-111111111111";
const NORMAL = normalizeGrantPermissions(aiDefaultCapabilities());
const NORMAL_ID = "agent-read-propose";
const SUGGEST_ID = "agent-read-suggest";
const BRAND_ROLE = "c0000000-0000-4000-8000-000000000001";

/** The one write of a role, as `access.change` takes it. */
const roleSent = (change: Record<string, unknown>) => ({
  path: "access.change",
  input: {
    holder: { kind: "agent", id: AGENT },
    change: { kind: "role", ...change },
  },
});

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
  h.failed.clear();
  h.sent.length = 0;
  h.refused.clear();
  h.invalidated.length = 0;
  h.loading.clear();
});

function answer(posture: string | null = null, mode = "optimistic") {
  h.answers.set("agentUsers.governance", { postures: { pod: posture } });
  h.answers.set("workspaces.list", [{ id: "w1", name: "Brand" }]);
  h.answers.set("governanceRules.podMode", { mode, canManage: true });
  holds(null);
  h.answers.set("grantRoles.list", [
    {
      id: BRAND_ROLE,
      name: "Brand editor",
      description: "",
      grant: { permissions: ["entity.*.update"], workspaceIds: ["w1"] },
      scope: "pod",
      createdBy: null,
    },
  ]);
}

/** What `grantRoles.holders` says the agent holds (null = no role). */
function holds(
  roleId: string | null,
  state: "holds" | "customised" | "narrowed" = "holds"
) {
  h.answers.set("grantRoles.holders", {
    canManage: true,
    scope: "pod",
    roles: roleId
      ? [
          {
            roleId,
            stored: false,
            match: "lineage",
            holders: [{ kind: "agent", id: AGENT, name: "Synap AI", state }],
          },
        ]
      : [],
  });
}

function chooser(grants: readonly { permissions: readonly string[] }[]) {
  return (
    <AgentAccessChooser
      variant="inline"
      keyId={KEY}
      agentUserId={AGENT}
      name="Synap AI"
      grants={grants}
    />
  );
}

const radios = () => [
  ...document.querySelectorAll<HTMLInputElement>(
    '[data-testid="chooser-presets"] input[type="radio"]'
  ),
];
const radio = (value: string) =>
  document.querySelector<HTMLInputElement>(`input[value="${value}"]`) ??
  undefined;
const button = (label: RegExp) =>
  [...document.querySelectorAll("button")].find((b) =>
    label.test(b.textContent ?? "")
  );
const body = () => document.body.textContent ?? "";

async function press(el: Element | undefined) {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

describe("a first connect", () => {
  it("pre-selects Normal, never offers Full access, and Connect sends Normal by id", async () => {
    answer();
    mount(chooser([]));
    const offered = radios().map((r) => r.value);
    expect(offered).toEqual([
      NORMAL_ID,
      SUGGEST_ID,
      "read-only-site",
      BRAND_ROLE,
    ]);
    expect(offered).not.toContain("full-access");
    expect(
      radios()
        .filter((r) => r.checked)
        .map((r) => r.value)
    ).toEqual([NORMAL_ID]);
    expect(body()).toContain("After saving: Normal, in all spaces.");
    await press(button(/^Connect$/));
    // Synap AI too: the one door that releases a held agent (#2226).
    expect(h.sent).toEqual([roleSent({ presetId: NORMAL_ID })]);
  });

  it("never draws the kind-by-kind grid until Customise, then offers it as a door", async () => {
    answer();
    mount(chooser([]));
    expect(document.querySelector('[data-testid="key-grid"]')).toBeNull();
    expect(body()).not.toContain("By kind");
    await press(button(/^Customise$/));
    expect(body()).toContain("By area…");
    await press(button(/^By kind…$/));
    expect(document.querySelector('[data-testid="key-grid"]')).not.toBeNull();
  });
});

describe("a connected AI", () => {
  it("reads its held role back; Asks first is a setting, and sends only the posture", async () => {
    answer();
    holds(NORMAL_ID);
    mount(chooser([{ permissions: NORMAL }]));
    expect(radio(NORMAL_ID)!.checked).toBe(true);
    // A setting of its own, never a role in the list.
    expect(radios().map((r) => r.value)).not.toContain("ask-first");
    const writes = document.querySelector('[data-testid="chooser-writes"]')!;
    expect(writes.textContent).toContain("How its writes land");
    expect(writes.textContent).toContain("Checks with you");
    expect(body()).toContain("Nothing changes yet.");
    expect(button(/^Save$/)).toBeUndefined();
    await press(radio("ask-first"));
    expect(body()).toContain("Every change it makes");
    await press(button(/^Save$/));
    expect(h.sent).toEqual([
      {
        path: "agentUsers.setPosture",
        input: { agentUserId: AGENT, posture: "ask-first" },
      },
    ]);
  });

  it("a custom role with spaces locks Where and is sent with no where", async () => {
    answer();
    holds(NORMAL_ID);
    mount(chooser([{ permissions: NORMAL }]));
    await press(radio(BRAND_ROLE));
    const locked = document.querySelector(
      '[data-testid="chooser-where-locked"]'
    )!;
    expect(locked.textContent).toContain("Brand only");
    expect(document.querySelector('[data-testid="chooser-where"]')).toBeNull();
    await press(button(/^Save$/));
    expect(h.sent).toEqual([roleSent({ roleId: BRAND_ROLE })]);
  });

  it("a customised agent reads its role · customised, with none on until one is picked", async () => {
    answer();
    holds(NORMAL_ID, "customised");
    mount(chooser([{ permissions: ["entity.*.read"] }]));
    expect(body()).toContain("Normal · customised");
    expect(radios().filter((r) => r.checked)).toEqual([]);
    expect(button(/^Save$/)).toBeUndefined();
    await press(radio(NORMAL_ID));
    await press(button(/^Save$/));
    expect(h.sent).toEqual([roleSent({ presetId: NORMAL_ID })]);
  });

  it("a failed read of the roles is the failure, never a guessed role", () => {
    answer();
    h.failed.add("grantRoles.holders");
    h.answers.delete("grantRoles.holders");
    mount(chooser([{ permissions: NORMAL }]));
    expect(radios()).toEqual([]);
    expect(body()).toContain("Couldn’t read what it may do now.");
  });

  it("always lists what asks you in every mode, and Careful adds its line", () => {
    answer(null, "careful");
    mount(chooser([{ permissions: NORMAL }]));
    const asks = document.querySelector('[data-testid="chooser-asks"]')!;
    for (const line of [
      "Connecting accounts and apps",
      "Sharing records and kinds",
      "Adding, removing or changing members",
      "Giving a tool one of your secrets, or taking it away",
      "your pod is Careful",
    ])
      expect(asks.textContent).toContain(line);
    // Keys are refused, never asked; deleting for good is not an ask yet.
    expect(asks.textContent).not.toMatch(/keys|Deleting for good/i);
    const door = asks.querySelector("a")!;
    expect(door.getAttribute("href")).toBe("/settings/pod");
    // A door that says so, in a new tab: the draft stays.
    expect(door.getAttribute("target")).toBe("_blank");
    expect(door.textContent).toContain("Change in Settings");
  });

  it("whoever may not change the pod's mode reads it, with no door they would be refused at", () => {
    answer(null, "careful");
    h.answers.set("governanceRules.podMode", {
      mode: "careful",
      canManage: false,
    });
    mount(chooser([{ permissions: NORMAL }]));
    const asks = document.querySelector('[data-testid="chooser-asks"]')!;
    expect(asks.querySelector("a")).toBeNull();
    expect(asks.textContent).toContain("Your pod’s mode: Careful");
  });

  it("a failed read of how its writes land is the failure with Try again, never a guessed preset", () => {
    answer();
    h.failed.add("agentUsers.governance");
    h.answers.delete("agentUsers.governance");
    mount(chooser([{ permissions: NORMAL }]));
    expect(radios()).toEqual([]);
    expect(body()).toContain("Couldn’t read what it may do now.");
  });
});

describe("any other AI (its page: one limit, its keys)", () => {
  const agentChooser = (
    grants: readonly { permissions: readonly string[] }[]
  ) => (
    <AgentAccessChooser
      variant="inline"
      agentUserId={AGENT}
      name="Codex"
      grants={grants}
    />
  );

  it("saves the role as the agent's one limit through access.change", async () => {
    answer();
    mount(agentChooser([]));
    expect(radio(NORMAL_ID)!.checked).toBe(true);
    await press(button(/^Connect$/));
    expect(h.sent).toEqual([roleSent({ presetId: NORMAL_ID })]);
  });

  it("Read & suggest sends its role and the ask-first posture, in that order", async () => {
    answer();
    holds(NORMAL_ID);
    mount(agentChooser([{ permissions: NORMAL }]));
    await press(radio(SUGGEST_ID));
    await press(button(/^Save$/));
    expect(h.sent.map((x) => x.path)).toEqual([
      "access.change",
      "agentUsers.setPosture",
    ]);
    expect(h.sent[0]).toEqual(roleSent({ presetId: SUGGEST_ID }));
    expect(h.sent[1]!.input).toEqual({
      agentUserId: AGENT,
      posture: "ask-first",
    });
  });

  it("offers no By kind… for an agent with no single key, only By area…", async () => {
    answer();
    mount(agentChooser([{ permissions: NORMAL }]));
    await press(button(/^Customise$/));
    expect(body()).toContain("By area…");
    expect(body()).not.toContain("By kind…");
  });
});

describe("the #2216 review fixes", () => {
  const dialog = (
    grants: readonly { permissions: readonly string[] }[],
    over: Record<string, unknown> = {}
  ) => (
    <AgentAccessChooser
      isOpen
      keyId={KEY}
      agentUserId={AGENT}
      name="Synap AI"
      grants={grants}
      {...over}
    />
  );

  it("M1: opening a Customise editor and coming back keeps the unsaved preset", async () => {
    answer();
    holds(NORMAL_ID);
    mount(dialog([{ permissions: NORMAL }]));
    await press(radio(SUGGEST_ID));
    await press(button(/^Customise$/));
    await press(button(/^By kind…$/));
    // The chooser's dialog is closed while the grid is open…
    expect(radios()).toEqual([]);
    await press(button(/^Close grid$/));
    // …and its draft comes back with it.
    expect(radio(SUGGEST_ID)!.checked).toBe(true);
    expect(body()).toContain("After saving: Read & suggest, in all spaces.");
  });

  it("M2: an editor's close refreshes what the callers read, and a new saved access restarts the draft", async () => {
    answer();
    holds(NORMAL_ID);
    const host = document.createElement("div");
    document.body.appendChild(host);
    act(() => {
      root = createRoot(host);
      root.render(dialog([{ permissions: NORMAL }]));
    });
    await press(radio(SUGGEST_ID));
    await press(button(/^Customise$/));
    await press(button(/^By kind…$/));
    await press(button(/^Close grid$/));
    expect(h.invalidated).toEqual(
      expect.arrayContaining(["utils.synapAi.status", "utils.apiKeys.list"])
    );
    // The editor saved something: the refreshed grants and role restart it.
    holds(NORMAL_ID, "customised");
    act(() => root!.render(dialog([{ permissions: ["entity.*.read"] }])));
    expect(radios().filter((r) => r.checked)).toEqual([]);
    expect(body()).toContain("Nothing changes yet.");
  });

  it("M3: By area… while its reading loads or fails is a dialog with a way back", async () => {
    answer();
    holds(NORMAL_ID);
    h.loading.add("access.forHolder");
    mount(dialog([{ permissions: NORMAL }]));
    await press(button(/^Customise$/));
    await press(button(/^By area…$/));
    const pending = document.querySelector(
      '[data-testid="chooser-areas-pending"]'
    );
    expect(pending).not.toBeNull();
    expect(pending!.querySelector('[role="status"]')).not.toBeNull();
    await press(button(/^Back$/));
    expect(
      document.querySelector('[data-testid="chooser-areas-pending"]')
    ).toBeNull();
    expect(radio(NORMAL_ID)!.checked).toBe(true);
  });

  it("S1: a refused save says ours and the pod's reason, never a bare Try again", async () => {
    answer();
    holds(NORMAL_ID);
    h.refused.set("access.change", "FORBIDDEN");
    mount(chooser([{ permissions: NORMAL }]));
    await press(radio(SUGGEST_ID));
    await press(button(/^Save$/));
    expect(body()).toContain(
      "Couldn’t change what Synap AI may do. Nothing was changed."
    );
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});

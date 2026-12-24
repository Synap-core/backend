// @vitest-environment jsdom
/**
 * The ONE access chooser in a real DOM (jsdom): what a person sees first and
 * what Save sends. tRPC and the presence door are stubs: each read answers
 * from a table, each write is recorded. Rows, each ruling out a wrong
 * outcome:
 *  - a first connect pre-selects Normal, offers no Full access, and Connect
 *    sends Normal's grant and no posture (rules out "an AI is offered Full
 *    access" and "the first listed is pre-selected");
 *  - the kind-by-kind grid never shows by default: only under Customise
 *    (rules out the founder's "click every box" dialog as the first screen);
 *  - picking Ask first on a Normal key sends the posture and no grant;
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
  h.answers.set("governanceRules.podMode", { mode });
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
  ...document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
];
const radio = (value: string) => radios().find((r) => r.value === value);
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
  it("pre-selects Normal, never offers Full access, and Connect sends Normal's grant through the agent door", async () => {
    answer();
    mount(chooser([]));
    const offered = radios().map((r) => r.value);
    expect(offered).toEqual(["normal", "ask-first", "read-suggest"]);
    expect(offered).not.toContain("full-access");
    expect(
      radios()
        .filter((r) => r.checked)
        .map((r) => r.value)
    ).toEqual(["normal"]);
    expect(body()).toContain("After saving: Normal, in all spaces.");
    await press(button(/^Connect$/));
    // Synap AI too: the one door that releases a held agent (#2226).
    expect(h.sent).toEqual([
      {
        path: "access.change",
        input: {
          holder: { kind: "agent", id: AGENT },
          change: { kind: "grants", grants: [{ permissions: [...NORMAL] }] },
        },
      },
    ]);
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
  it("reads its preset back, offers Save only once something changes, and Ask first sends only the posture", async () => {
    answer();
    mount(chooser([{ permissions: NORMAL }]));
    expect(radio("normal")!.checked).toBe(true);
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

  it("always lists what asks you in every mode, and Careful adds its line", () => {
    answer(null, "careful");
    mount(chooser([{ permissions: NORMAL }]));
    const asks = document.querySelector('[data-testid="chooser-asks"]')!;
    for (const line of [
      "Connecting accounts and apps",
      "Sharing records and kinds",
      "Adding, removing or changing members",
      "your pod is Careful",
    ])
      expect(asks.textContent).toContain(line);
    // Keys are refused, never asked; deleting for good is not an ask yet.
    expect(asks.textContent).not.toMatch(/keys|Deleting for good/i);
    const door = asks.querySelector("a")!;
    expect(door.getAttribute("href")).toBe("/settings/review");
    // A door that says so, in a new tab: the draft stays.
    expect(door.getAttribute("target")).toBe("_blank");
    expect(door.textContent).toContain("Change in Settings");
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

  it("saves the preset as the agent's one limit through access.change, never one key's setGrants", async () => {
    answer();
    mount(agentChooser([]));
    expect(radio("normal")!.checked).toBe(true);
    await press(button(/^Connect$/));
    expect(h.sent).toEqual([
      {
        path: "access.change",
        input: {
          holder: { kind: "agent", id: AGENT },
          change: { kind: "grants", grants: [{ permissions: [...NORMAL] }] },
        },
      },
    ]);
  });

  it("Read & suggest sends its grant and the ask-first posture, in that order", async () => {
    answer();
    mount(agentChooser([{ permissions: NORMAL }]));
    await press(radio("read-suggest"));
    await press(button(/^Save$/));
    expect(h.sent.map((x) => x.path)).toEqual([
      "access.change",
      "agentUsers.setPosture",
    ]);
    expect(h.sent[1]!.input).toEqual({
      agentUserId: AGENT,
      posture: "ask-first",
    });
  });

  it("an older pod that refuses an agent's grants falls back to its area editor and sends nothing else", async () => {
    answer();
    h.refused.set("access.change", "BAD_REQUEST");
    mount(agentChooser([{ permissions: NORMAL }]));
    await press(radio("read-suggest"));
    await press(button(/^Save$/));
    expect(h.sent).toEqual([]);
    expect(body()).toContain(
      "This pod can’t set an AI’s access by preset yet. Set it by area instead."
    );
    // Its area editor opened (its own dialog while the reading loads).
    expect(
      document.querySelector('[data-testid="chooser-areas-pending"]')
    ).not.toBeNull();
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

  it("an older pod refusing the agent door saves on the AI's key instead (nothing lost)", async () => {
    answer();
    h.refused.set("access.change", "BAD_REQUEST");
    mount(chooser([]));
    await press(button(/^Connect$/));
    expect(h.sent).toEqual([
      {
        path: "apiKeys.setGrants",
        input: { keyId: KEY, grants: [{ permissions: [...NORMAL] }] },
      },
    ]);
  });

  it("M1: opening a Customise editor and coming back keeps the unsaved preset", async () => {
    answer();
    mount(dialog([{ permissions: NORMAL }]));
    await press(radio("read-suggest"));
    await press(button(/^Customise$/));
    await press(button(/^By kind…$/));
    // The chooser's dialog is closed while the grid is open…
    expect(radios()).toEqual([]);
    await press(button(/^Close grid$/));
    // …and its draft comes back with it.
    expect(radio("read-suggest")!.checked).toBe(true);
    expect(body()).toContain("After saving: Read & suggest, in all spaces.");
  });

  it("M2: an editor's close refreshes what the callers read, and a new saved access restarts the draft", async () => {
    answer();
    const host = document.createElement("div");
    document.body.appendChild(host);
    act(() => {
      root = createRoot(host);
      root.render(dialog([{ permissions: NORMAL }]));
    });
    await press(radio("read-suggest"));
    await press(button(/^Customise$/));
    await press(button(/^By kind…$/));
    await press(button(/^Close grid$/));
    expect(h.invalidated).toEqual(
      expect.arrayContaining(["utils.synapAi.status", "utils.apiKeys.list"])
    );
    // The editor saved something: the caller's refreshed grants restart it.
    act(() => root!.render(dialog([{ permissions: ["entity.*.read"] }])));
    expect(radios().filter((r) => r.checked)).toEqual([]);
    expect(body()).toContain("Nothing changes yet.");
  });

  it("M3: By area… while its reading loads or fails is a dialog with a way back", async () => {
    answer();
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
    expect(radio("normal")!.checked).toBe(true);
  });

  it("S1: a refused save says ours and the pod's reason, never a bare Try again", async () => {
    answer();
    h.refused.set("access.change", "FORBIDDEN");
    mount(chooser([{ permissions: NORMAL }]));
    await press(radio("read-suggest"));
    await press(button(/^Save$/));
    expect(body()).toContain(
      "Couldn’t change what Synap AI may do. Nothing was changed."
    );
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});

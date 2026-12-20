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
 *  - a failed read of its posture is the failure with Retry, never a guess.
 * Not covered: the look, the dialog variant's modal (same body).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  failed: new Set<string>(),
  sent: [] as Array<{ path: string; input: unknown }>,
  refused: new Set<string>(),
}));

vi.mock("../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.answers.get(path),
            isLoading: false,
            isError: h.failed.has(path),
            error: h.failed.has(path) ? new Error("down") : null,
            refetch: () => undefined,
          });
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
      if (h.refused.has(path))
        throw Object.assign(new Error("refused"), {
          data: { code: "BAD_REQUEST" },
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
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/a1",
  useRouter: () => ({ push() {}, replace() {} }),
}));
// The kind-by-kind grid: a marker, so the test sees whether it is drawn.
vi.mock("../../(admin)/keys/_lib/key-permissions-modal", () => ({
  KeyPermissionsModal: () => <div data-testid="key-grid" />,
}));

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
  it("pre-selects Normal, never offers Full access, and Connect sends Normal's grant", async () => {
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
    expect(body()).toContain("Synap AI will have Normal access in all spaces.");
    await press(button(/^Connect$/));
    expect(h.sent).toEqual([
      {
        path: "apiKeys.setGrants",
        input: { keyId: KEY, grants: [{ permissions: [...NORMAL] }] },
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
      "Sending anything outside your pod",
      "Deleting for good",
      "Connecting accounts and apps",
      "Members, sharing and keys",
      "your pod is Careful",
    ])
      expect(asks.textContent).toContain(line);
    expect(asks.querySelector("a")?.getAttribute("href")).toBe(
      "/settings/review"
    );
  });

  it("a failed read of how its writes land is the failure with Retry, never a guessed preset", () => {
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
      writeTo="agent"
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
    h.refused.add("access.change");
    mount(agentChooser([{ permissions: NORMAL }]));
    await press(radio("read-suggest"));
    await press(button(/^Save$/));
    expect(h.sent).toEqual([]);
    expect(body()).toContain(
      "This pod can’t set an AI’s access by preset yet. Set it by area instead."
    );
  });

  it("offers no By kind… for an agent with no single key, only By area…", async () => {
    answer();
    mount(agentChooser([{ permissions: NORMAL }]));
    await press(button(/^Customise$/));
    expect(body()).toContain("By area…");
    expect(body()).not.toContain("By kind…");
  });
});

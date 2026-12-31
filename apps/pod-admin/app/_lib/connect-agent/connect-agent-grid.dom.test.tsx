// @vitest-environment jsdom
/**
 * The Connect your AI grid, mounted over a tRPC double: what a person sees
 * and can press in each state. One rule per test name.
 */
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerTemplate } from "./_lib/grid-model";

const h = vi.hoisted(() => ({
  catalog: {} as Record<string, unknown>,
  factors: {} as Record<string, unknown>,
  keys: {} as Record<string, unknown>,
  keysOpts: {} as { refetchInterval?: number | false },
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    machines: { agentTemplates: { useQuery: () => h.catalog } },
    presence: { factors: { useQuery: () => h.factors } },
    apiKeys: {
      list: {
        useQuery: (
          _input: unknown,
          opts: { refetchInterval?: number | false }
        ) => {
          h.keysOpts = opts;
          return h.keys;
        },
      },
    },
  },
}));

import { ConnectAgentGrid } from "./ConnectAgentGrid";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const tpl = (
  i: number,
  over: Record<string, unknown> = {}
): PickerTemplate => ({
  slug: `ai-${i}`,
  name: `AI ${i}`,
  harness: `ai-${i}`,
  description: null,
  tags: [],
  worker: false,
  mark: null,
  connect: {
    needsComputer: i % 2 === 0,
    address: "managed",
    method: "command",
    command: "run synap {mcpUrl}",
    checked: "2026-12-01",
    rank: i,
    ...over,
  },
});
const templates = Array.from({ length: 9 }, (_, i) => tpl(i + 1));

function ok(data: unknown) {
  return {
    isError: false,
    data,
    isFetching: false,
    refetch: vi.fn(async () => ({ isError: false, data })),
  };
}
function setup(
  over: { catalog?: unknown; factors?: unknown; keys?: unknown } = {}
) {
  h.catalog = (over.catalog as Record<string, unknown>) ?? ok(templates);
  h.factors =
    (over.factors as Record<string, unknown>) ?? ok({ cloudLinked: true });
  h.keys = (over.keys as Record<string, unknown>) ?? ok([]);
}

let root: Root | null = null;
let host: HTMLElement | null = null;
function mount(
  audience: "admin" | "member" = "admin",
  props: Partial<ComponentProps<typeof ConnectAgentGrid>> = {}
) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ConnectAgentGrid audience={audience} {...props} />));
  return host;
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
const controls = (el: HTMLElement) =>
  [...el.querySelectorAll("button, a[href], summary")].filter(
    (c) => !c.closest("details:not([open]) > :not(summary)")
  );
const find = (el: HTMLElement, text: string) => {
  const b = [...el.querySelectorAll("button, a")].find((c) =>
    c.textContent?.includes(text)
  ) as HTMLElement | undefined;
  if (!b) throw new Error(`no control "${text}"`);
  return b;
};
const press = (el: HTMLElement, text: string) => {
  const b = find(el, text);
  act(() => b.click());
};
/** A press whose handler awaits (a tile pick reads the keys again first). */
const pressAsync = async (el: HTMLElement, text: string) => {
  const b = find(el, text);
  await act(async () => b.click());
};

describe("ConnectAgentGrid", () => {
  it("first screen: six tiles in rank order and one Show all, 7 controls", () => {
    setup();
    const el = mount();
    const tiles = el.querySelectorAll("ul button");
    expect(tiles).toHaveLength(6);
    expect(tiles[0]?.textContent).toContain("AI 1");
    expect(el.textContent).toContain("Show all 9");
    expect(controls(el)).toHaveLength(7);
  });

  it("Show all grows the page to every tile with no inner scroll box", () => {
    setup();
    const el = mount();
    press(el, "Show all 9");
    expect(el.querySelectorAll("ul button")).toHaveLength(9);
    expect(el.innerHTML).not.toMatch(/overflow-(y-)?(auto|scroll)/);
    expect(el.textContent).toContain("Show fewer");
  });

  it("picking a tile shows its command and one filled primary", async () => {
    setup();
    const el = mount();
    await pressAsync(el, "AI 1");
    expect(el.querySelector("code")?.textContent).toBe(
      "run synap https://mcp.synap.live"
    );
    expect(controls(el)).toHaveLength(2);
  });

  it("a failed catalog read says so with a retry and never shows tiles", () => {
    setup({ catalog: { ...ok(undefined), isError: true } });
    const el = mount();
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(el.querySelectorAll("ul button")).toHaveLength(0);
    expect(el.textContent).not.toContain("Connected");
    expect(el.textContent).toContain("Try again");
  });

  it("an empty catalog says it is not available yet, with the way on", () => {
    setup({ catalog: ok([]) });
    const el = mount();
    expect(el.textContent).toContain("isn’t available yet");
    expect(el.textContent).toContain("npx @synap-core/cli init");
    expect(el.querySelector('[role="alert"]')).toBeNull();
  });

  it("a member with no Synap Cloud account sees Link Synap Cloud, not Ask your admin", async () => {
    setup({ factors: ok({ cloudLinked: false }) });
    const el = mount("member");
    await pressAsync(el, "AI 1");
    const link = el.querySelector('a[href="/link-cloud"]');
    expect(link?.textContent).toBe("Link Synap Cloud");
    expect(el.textContent?.toLowerCase()).not.toContain("ask your admin");
    expect(controls(el)).toHaveLength(2);
  });

  it("a member never reads agent or pod", async () => {
    setup();
    const el = mount("member");
    await pressAsync(el, "AI 1");
    expect(el.textContent).not.toMatch(/\b(agents?|pods?)\b/i);
  });

  it("connected shows Connect another AI and returns to the grid", async () => {
    setup();
    const el = mount();
    await pressAsync(el, "AI 1");
    // The pod now counts one more connected AI than when the tile was picked.
    h.keys = ok([
      { connectedAgent: true, heldByAgent: true, awaitingApproval: false },
    ]);
    act(() => root!.render(<ConnectAgentGrid audience="admin" />));
    expect(el.textContent).toContain("Connected to your space");
    press(el, "Connect another AI");
    expect(el.querySelectorAll("ul button").length).toBeGreaterThan(0);
  });

  it("a pick reads the keys again first: an AI connected in another tab is not this one", async () => {
    // The cache still says none; the pod now counts one (another tab).
    setup({ keys: ok([]) });
    (h.keys as { refetch: unknown }).refetch = vi.fn(async () => {
      const fresh = [
        { connectedAgent: true, heldByAgent: true, awaitingApproval: false },
      ];
      h.keys = ok(fresh);
      return { isError: false, data: fresh };
    });
    const el = mount();
    await pressAsync(el, "AI 1");
    act(() => root!.render(<ConnectAgentGrid audience="admin" />));
    expect(el.textContent).not.toContain("Connected to your space");
    expect(el.querySelector("code")).not.toBeNull();
  });

  it("a failed keys read at the pick is a failed connection, never connected", async () => {
    setup({ keys: ok([]) });
    (h.keys as { refetch: unknown }).refetch = vi.fn(async () => {
      h.keys = { ...ok(undefined), isError: true };
      return { isError: true, data: undefined };
    });
    const el = mount();
    await pressAsync(el, "AI 1");
    act(() => root!.render(<ConnectAgentGrid audience="admin" />));
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(el.textContent).not.toContain("Connected to your space");
  });

  it("polls the pod only while a way is open and not connected", async () => {
    setup();
    const el = mount();
    expect(h.keysOpts.refetchInterval).toBe(false);
    await pressAsync(el, "AI 1");
    expect(h.keysOpts.refetchInterval).toBe(4000);
    h.keys = ok([
      { connectedAgent: true, heldByAgent: true, awaitingApproval: false },
    ]);
    act(() => root!.render(<ConnectAgentGrid audience="admin" />));
    expect(el.textContent).toContain("Connected to your space");
    expect(h.keysOpts.refetchInterval).toBe(false);
  });

  it("a step that is not the lead draws no filled button", async () => {
    setup();
    const lead = mount("member");
    await pressAsync(lead, "AI 1");
    expect(lead.innerHTML).toContain("bg-primary");
    act(() => root!.unmount());
    host?.remove();
    const el = mount("member", { quiet: true });
    await pressAsync(el, "AI 1");
    expect(el.innerHTML).not.toContain("bg-primary");
  });

  it("headingLevel 3 draws the way's heading as an h3 and no h2", async () => {
    setup();
    const el = mount("member", { headingLevel: 3 });
    await pressAsync(el, "AI 1");
    expect(el.querySelector("h3")).not.toBeNull();
    expect(el.querySelector("h2")).toBeNull();
  });

  it("the footer shows on the grid and is gone once a tile is picked", async () => {
    setup();
    const el = mount("admin", {
      footer: <button type="button">Custom</button>,
    });
    expect(el.textContent).toContain("Custom");
    await pressAsync(el, "AI 1");
    expect(el.textContent).not.toContain("Custom");
  });

  it("picking a tile moves focus to the screen, not the body", async () => {
    setup();
    const el = mount();
    const tile = find(el, "AI 1");
    tile.focus();
    await pressAsync(el, "AI 1");
    expect(document.activeElement).toBe(
      el.querySelector("[data-connect-agent-grid]")
    );
  });

  it("the Retry spinner is the person's retry, not the background poll", () => {
    // A failed catalog read, with a background fetch running: the screen shows
    // Retry, and Retry spins only after the person pressed it.
    setup({
      catalog: { ...ok(undefined), isError: true, isFetching: true },
    });
    const el = mount();
    const retry = find(el, "Try again");
    expect(retry.hasAttribute("data-loading")).toBe(false);
  });
});

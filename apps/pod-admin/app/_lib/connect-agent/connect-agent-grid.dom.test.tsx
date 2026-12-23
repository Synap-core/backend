// @vitest-environment jsdom
/**
 * The Connect your AI grid, mounted over a tRPC double: what a person sees
 * and can press in each state. One rule per test name.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerTemplate } from "./_lib/grid-model";

const h = vi.hoisted(() => ({
  catalog: {} as Record<string, unknown>,
  factors: {} as Record<string, unknown>,
  keys: {} as Record<string, unknown>,
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    machines: { agentTemplates: { useQuery: () => h.catalog } },
    presence: { factors: { useQuery: () => h.factors } },
    apiKeys: { list: { useQuery: () => h.keys } },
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
  return { isError: false, data, isFetching: false, refetch: vi.fn() };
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
function mount(audience: "admin" | "member" = "admin") {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ConnectAgentGrid audience={audience} />));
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
const press = (el: HTMLElement, text: string) => {
  const b = [...el.querySelectorAll("button, a")].find((c) =>
    c.textContent?.includes(text)
  ) as HTMLElement | undefined;
  if (!b) throw new Error(`no control "${text}"`);
  act(() => b.click());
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

  it("picking a tile shows its command and one filled primary", () => {
    setup();
    const el = mount();
    press(el, "AI 1");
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

  it("a member with no Synap Cloud account sees Link Synap Cloud, not Ask your admin", () => {
    setup({ factors: ok({ cloudLinked: false }) });
    const el = mount("member");
    press(el, "AI 1");
    const link = el.querySelector('a[href="/link-cloud"]');
    expect(link?.textContent).toBe("Link Synap Cloud");
    expect(el.textContent?.toLowerCase()).not.toContain("ask your admin");
    expect(controls(el)).toHaveLength(2);
  });

  it("a member never reads agent or pod", () => {
    setup();
    const el = mount("member");
    press(el, "AI 1");
    expect(el.textContent).not.toMatch(/\b(agents?|pods?)\b/i);
  });

  it("connected shows Connect another AI and returns to the grid", () => {
    setup();
    const el = mount();
    press(el, "AI 1");
    // The pod now counts one more connected AI than when the tile was picked.
    h.keys = ok([
      { connectedAgent: true, heldByAgent: true, awaitingApproval: false },
    ]);
    act(() => root!.render(<ConnectAgentGrid audience="admin" />));
    expect(el.textContent).toContain("Connected to your space");
    press(el, "Connect another AI");
    expect(el.querySelectorAll("ul button").length).toBeGreaterThan(0);
  });
});

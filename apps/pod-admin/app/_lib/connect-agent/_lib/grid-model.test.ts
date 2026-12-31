/**
 * The Connect your AI grid's decisions. One rule per test name, so a negative
 * control (revert the rule) fails exactly one test.
 */
import { describe, expect, it } from "vitest";
import type { AgentTemplateConnect } from "@synap-core/types/agent-template";
import {
  FIRST_TILES,
  FLOW_START,
  HELP_DELAY_MS,
  catalogOf,
  cloudOf,
  connectionOf,
  deriveScreen,
  helpDoorOf,
  markOf,
  safeDeeplink,
  sortByRank,
  type GridInput,
  type PickerTemplate,
} from "./grid-model";

const connect = (
  over: Partial<AgentTemplateConnect> = {}
): AgentTemplateConnect => ({
  needsComputer: false,
  address: "managed",
  method: "command",
  command: "claude mcp add synap {mcpUrl}",
  checked: "2026-12-01",
  ...over,
});

const tpl = (
  slug: string,
  rank?: number,
  over: Partial<AgentTemplateConnect> = {}
): PickerTemplate => ({
  slug,
  name: slug.toUpperCase(),
  harness: slug,
  description: null,
  tags: [],
  worker: false,
  mark: null,
  connect: connect({ ...(rank !== undefined && { rank }), ...over }),
});

const ten = Array.from({ length: 10 }, (_, i) => tpl(`t${i}`, 10 - i));
const read = { kind: "read" as const, connected: 0, awaiting: 0 };

const input = (over: Partial<GridInput> = {}): GridInput => ({
  catalog: catalogOf({ isError: false, data: ten }),
  cloud: { kind: "read", linked: true },
  connection: read,
  flow: FLOW_START,
  podUrl: "https://pod.example",
  hasComputerSlot: false,
  ...over,
});
const picked = (slug: string, over = {}) => ({
  ...FLOW_START,
  picked: slug,
  baseline: { connected: 0, awaiting: 0 },
  ...over,
});

describe("sortByRank", () => {
  it("orders by connect.rank ascending, the catalog's order", () => {
    expect(sortByRank(ten).map((t) => t.slug)[0]).toBe("t9");
    expect(sortByRank(ten).map((t) => t.connect?.rank)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });
  it("puts a template with no rank after every ranked one", () => {
    const out = sortByRank([tpl("a"), tpl("b", 5), tpl("c", 1)]);
    expect(out.map((t) => t.slug)).toEqual(["c", "b", "a"]);
  });
  it("does not mutate its input", () => {
    const before = ten.map((t) => t.slug);
    sortByRank(ten);
    expect(ten.map((t) => t.slug)).toEqual(before);
  });
});

describe("grid first screen", () => {
  it("shows the six lowest ranks first", () => {
    const s = deriveScreen(input());
    if (s.screen !== "grid") throw new Error(s.screen);
    expect(s.shown).toHaveLength(FIRST_TILES);
    expect(s.shown.map((t) => t.connect?.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(s.total).toBe(10);
  });
  it("Show all lists every template", () => {
    const s = deriveScreen(input({ flow: { ...FLOW_START, showAll: true } }));
    if (s.screen !== "grid") throw new Error(s.screen);
    expect(s.shown).toHaveLength(10);
  });
});

describe("catalog read", () => {
  it("a failed read is failed, even with older data", () => {
    expect(catalogOf({ isError: true, data: ten })).toEqual({
      kind: "failed",
    });
  });
  it("a catalog with nothing connectable is empty, not failed", () => {
    expect(catalogOf({ isError: false, data: [] })).toEqual({ kind: "empty" });
    const none = { ...tpl("x"), connect: null };
    expect(catalogOf({ isError: false, data: [none] })).toEqual({
      kind: "empty",
    });
  });
  it("a read still in flight is loading, not empty", () => {
    expect(catalogOf({ isError: false, data: undefined })).toEqual({
      kind: "loading",
    });
  });
  it("the failed screen and the empty screen are different screens", () => {
    const failed = deriveScreen(
      input({ catalog: catalogOf({ isError: true, data: undefined }) })
    );
    const empty = deriveScreen(
      input({ catalog: catalogOf({ isError: false, data: [] }) })
    );
    expect(failed).toEqual({ screen: "failed", of: "catalog" });
    expect(empty).toEqual({ screen: "empty" });
  });
});

describe("resolve states", () => {
  it("method: a linked person gets the way with its command filled", () => {
    const s = deriveScreen(input({ flow: picked("t9") }));
    if (s.screen !== "method") throw new Error(s.screen);
    expect(s.resolved.command).toBe(
      "claude mcp add synap https://mcp.synap.live"
    );
  });
  it("pod-door: a template that declares the pod address gets the door", () => {
    const cat = catalogOf({
      isError: false,
      data: [
        tpl("p", 1, { address: "pod", method: "cli", command: undefined }),
      ],
    });
    const s = deriveScreen(input({ catalog: cat, flow: picked("p") }));
    expect(s).toMatchObject({ screen: "pod-door", door: "connect" });
  });
  it("pod-door: a computer template without Cloud falls to the CLI door", () => {
    const cat = catalogOf({
      isError: false,
      data: [
        tpl("p", 1, {
          address: "both",
          needsComputer: true,
          method: "command",
        }),
      ],
    });
    const s = deriveScreen(
      input({
        catalog: cat,
        cloud: { kind: "read", linked: false },
        flow: picked("p"),
      })
    );
    expect(s).toMatchObject({ screen: "pod-door", door: "cli" });
  });
  it("needs-cloud: a managed-only template for a person with no Cloud account", () => {
    const s = deriveScreen(
      input({ cloud: { kind: "read", linked: false }, flow: picked("t9") })
    );
    expect(s.screen).toBe("needs-cloud");
  });
  it("none: a template with no way is not a tile", () => {
    const cat = catalogOf({
      isError: false,
      data: [{ ...tpl("n"), connect: null }, tpl("ok", 1)],
    });
    if (cat.kind !== "ready") throw new Error(cat.kind);
    expect(cat.templates.map((t) => t.slug)).toEqual(["ok"]);
  });
});

describe("cloud read", () => {
  it("an unmeasured link (null) is a failed read, never needs-cloud", () => {
    expect(cloudOf({ isError: false, data: { cloudLinked: null } })).toEqual({
      kind: "failed",
    });
    const s = deriveScreen(
      input({ cloud: cloudOf({ isError: true, data: undefined }) })
    );
    expect(s).toEqual({ screen: "failed", of: "cloud" });
  });
});

describe("connection", () => {
  it("connected only when the pod counts more connected AIs than at the pick", () => {
    const s = deriveScreen(
      input({
        flow: picked("t9", { baseline: { connected: 1, awaiting: 0 } }),
        connection: { kind: "read", connected: 2, awaiting: 0 },
      })
    );
    expect(s.screen).toBe("connected");
  });
  it("an AI that was already connected before the pick is not this one", () => {
    const s = deriveScreen(
      input({
        flow: picked("t9", { baseline: { connected: 1, awaiting: 0 } }),
        connection: { kind: "read", connected: 1, awaiting: 0 },
      })
    );
    expect(s.screen).toBe("method");
  });
  it("waiting for approval is not connected", () => {
    const s = deriveScreen(
      input({
        flow: picked("t9"),
        connection: { kind: "read", connected: 0, awaiting: 1 },
      })
    );
    expect(s.screen).toBe("approval");
  });
  it("a failed connection read never becomes connected", () => {
    const s = deriveScreen(
      input({
        flow: picked("t9", { acted: true }),
        connection: connectionOf({ isError: true, data: undefined }),
      })
    );
    expect(s).toEqual({ screen: "failed", of: "connection" });
  });
  it("counts the keys the pod marks connectedAgent and the held ones waiting", () => {
    expect(
      connectionOf({
        isError: false,
        data: [
          { connectedAgent: true, heldByAgent: true, awaitingApproval: false },
          { connectedAgent: false, heldByAgent: true, awaitingApproval: true },
          { connectedAgent: false, heldByAgent: false, awaitingApproval: true },
        ],
      })
    ).toEqual({ kind: "read", connected: 1, awaiting: 1 });
  });
  it("a connection read still in flight does not hide the way to connect", () => {
    const s = deriveScreen(
      input({ flow: picked("t9"), connection: { kind: "loading" } })
    );
    expect(s.screen).toBe("method");
  });
});

describe("connecting", () => {
  it("the wait begins once the person acted", () => {
    const s = deriveScreen(input({ flow: picked("t9", { acted: true }) }));
    expect(s).toMatchObject({ screen: "method", connecting: true });
  });
  it("no help door before the delay, one after it", () => {
    const t = tpl("t9", 1, { docs: "https://docs.example/x" });
    expect(helpDoorOf(t, HELP_DELAY_MS - 1)).toBeNull();
    expect(helpDoorOf(t, HELP_DELAY_MS)).toEqual({
      kind: "docs",
      href: "https://docs.example/x",
    });
  });
  it("the help door without docs is the web connect door", () => {
    const d = helpDoorOf(tpl("t9", 1), HELP_DELAY_MS);
    expect(d?.kind).toBe("connect");
    expect(d?.href).toContain("/connect?");
  });
});

describe("a computer template on the Agents page", () => {
  it("hands the chosen tile to the caller's computer step", () => {
    const cat = catalogOf({
      isError: false,
      data: [tpl("c", 1, { needsComputer: true })],
    });
    const s = deriveScreen(
      input({ catalog: cat, flow: picked("c"), hasComputerSlot: true })
    );
    expect(s.screen).toBe("computer");
  });
});

describe("deeplink safety", () => {
  it("never offers a script or data link from catalog text", () => {
    expect(safeDeeplink("javascript:alert(1)")).toBeNull();
    expect(safeDeeplink("data:text/html,x")).toBeNull();
    expect(safeDeeplink("not a url")).toBeNull();
    expect(safeDeeplink("cursor://anysphere.cursor-deeplink/x")).toBe(
      "cursor://anysphere.cursor-deeplink/x"
    );
  });
  it("a deeplink way with an unsafe link falls to a door, not a dead button", () => {
    const cat = catalogOf({
      isError: false,
      data: [
        tpl("d", 1, {
          method: "deeplink",
          command: undefined,
          deeplink: "javascript:alert(1)",
        }),
      ],
    });
    const s = deriveScreen(input({ catalog: cat, flow: picked("d") }));
    expect(s.screen).toBe("pod-door");
  });
});

describe("mark", () => {
  it("an added source's qualified slug draws the bare slug's logo", () => {
    expect(markOf({ mark: null, slug: "acme/foo" })).toBe("foo");
    expect(markOf({ mark: null, slug: "claude" })).toBe("claude");
    expect(markOf({ mark: "cursor", slug: "acme/foo" })).toBe("cursor");
  });
});

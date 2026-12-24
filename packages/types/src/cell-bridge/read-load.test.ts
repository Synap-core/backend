/**
 * Frame reads measured per LOAD (`read-load.ts`): the depth of a read, the
 * load id the door keeps, the one budget warning, and both hosts forwarding
 * the load to their door. Observe only: nothing here refuses a read.
 *
 * Rows, each ruling out a wrong outcome:
 *  - reads asked together are depth 1 (rules out "depth = order asked");
 *  - a read asked after another ANSWERED is depth 2, a chain of three is
 *    depth 3 (rules out "always 1", the negative control's mutation);
 *  - a read asked while an earlier one still runs stays at the depth of
 *    what had answered (rules out "depth = reads in flight + 1");
 *  - a failed read counts as answered (an error is an answer);
 *  - a new load starts again at depth 1, with a new id;
 *  - the sanitizer keeps each field on its own and drops anything else,
 *    never throws (rules out "a bad load id fails the read");
 *  - the warning fires once per load, only past the budget, naming the
 *    surface; and nothing is refused past it;
 *  - BOTH hosts (page and module) hand the door the load id and the depth
 *    with every read, driven through their real message handlers with a
 *    fake window and a recording door; a review's sample read gets none.
 */
import { describe, expect, it, vi } from "vitest";
import {
  CELL_BRIDGE_DEFAULT_READ_BUDGET,
  createCellBridgeHost,
  createCellFrameHost,
  createFrameLoadMeter,
  createLoadTracker,
  sanitizeFrameReadLoad,
  type CellBridgeReadLoad,
  type CellBridgeTarget,
} from "./index.js";

describe("createLoadTracker: the depth of a read", () => {
  it("reads asked together are depth 1", () => {
    const t = createLoadTracker(() => "load-1");
    const a = t.begin();
    const b = t.begin();
    const c = t.begin();
    expect([a.depth, b.depth, c.depth]).toEqual([1, 1, 1]);
    expect(t.stats()).toEqual({ calls: 3, depth: 1 });
  });

  it("a read asked after another answered is depth 2", () => {
    const t = createLoadTracker(() => "load-1");
    const a = t.begin();
    a.end();
    expect(t.begin().depth).toBe(2);
  });

  it("a chain of three is depth 3", () => {
    const t = createLoadTracker(() => "load-1");
    const a = t.begin();
    a.end();
    const b = t.begin();
    b.end();
    const c = t.begin();
    expect([a.depth, b.depth, c.depth]).toEqual([1, 2, 3]);
    expect(t.stats()).toEqual({ calls: 3, depth: 3 });
  });

  it("only what had ANSWERED counts: a read asked while one runs stays at its depth", () => {
    const t = createLoadTracker(() => "load-1");
    const a = t.begin();
    const b = t.begin();
    a.end();
    // b still runs: c follows a (answered), not b.
    const c = t.begin();
    expect(c.depth).toBe(2);
    b.end();
    c.end();
    expect(t.begin().depth).toBe(3);
  });

  it("an end is counted once, and a failed read is an answer like any other", () => {
    const t = createLoadTracker(() => "load-1");
    const a = t.begin();
    a.end();
    a.end();
    const b = t.begin();
    expect(b.depth).toBe(2);
    expect(t.stats().calls).toBe(2);
  });

  it("a new load starts again at depth 1, with its own id", () => {
    const ids = ["load-1", "load-2"];
    const first = createLoadTracker(() => ids.shift()!);
    first.begin().end();
    expect(first.begin().depth).toBe(2);
    const second = createLoadTracker(() => ids.shift()!);
    expect(second.loadId).toBe("load-2");
    expect(second.loadId).not.toBe(first.loadId);
    expect(second.begin().depth).toBe(1);
  });

  it("mints a load id the door keeps", () => {
    const a = createLoadTracker().loadId;
    const b = createLoadTracker().loadId;
    expect(a).not.toBe(b);
    expect(sanitizeFrameReadLoad(a, 1).loadId).toBe(a);
  });
});

describe("sanitizeFrameReadLoad: what the door keeps", () => {
  it("keeps a valid load id and depth", () => {
    expect(sanitizeFrameReadLoad("a1_B-2", 3)).toEqual({
      loadId: "a1_B-2",
      depth: 3,
    });
    expect(sanitizeFrameReadLoad("x".repeat(64), 1000)).toEqual({
      loadId: "x".repeat(64),
      depth: 1000,
    });
  });

  it("drops each bad field on its own, never throws", () => {
    for (const bad of [
      "",
      "x".repeat(65),
      "has space",
      "semi;colon",
      "dot.ted",
      "é",
      42,
      null,
      undefined,
      { id: "a" },
    ])
      expect(sanitizeFrameReadLoad(bad, 2)).toEqual({ loadId: null, depth: 2 });
    for (const bad of [0, -1, 1.5, 1001, NaN, Infinity, "2", null, undefined])
      expect(sanitizeFrameReadLoad("ok", bad)).toEqual({
        loadId: "ok",
        depth: null,
      });
  });
});

describe("the budget warning (observe only)", () => {
  it("is the default budget the design names", () => {
    expect(CELL_BRIDGE_DEFAULT_READ_BUDGET).toEqual({ calls: 20, depth: 4 });
  });

  it("warns once per load past the calls budget, naming the surface", () => {
    const warn = vi.fn();
    const meter = createFrameLoadMeter("cell:acme:radar", {
      warn,
      mintId: () => "load-1",
    });
    for (let i = 0; i < CELL_BRIDGE_DEFAULT_READ_BUDGET.calls; i++)
      meter.begin();
    expect(warn).not.toHaveBeenCalled();
    meter.begin();
    meter.begin();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("cell:acme:radar");
    expect(warn.mock.calls[0]![0]).toContain("21 reads");
  });

  it("warns past the depth budget", () => {
    const warn = vi.fn();
    const meter = createFrameLoadMeter("document:d1", { warn });
    for (let i = 0; i < CELL_BRIDGE_DEFAULT_READ_BUDGET.depth; i++)
      meter.begin().end();
    expect(warn).not.toHaveBeenCalled();
    meter.begin();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("depth 5");
  });
});

// ── both hosts forward the load to their door ──────────────────────────────

function fakeFrame() {
  const posted: Array<Record<string, unknown>> = [];
  const frame: CellBridgeTarget = { postMessage: () => undefined };
  const hello = {
    source: frame,
    origin: "null",
    data: { type: "synap:hello" },
    ports: [
      {
        postMessage: (m: unknown) => {
          if ((m as { type?: unknown }).type !== "synap:channel:ready")
            posted.push(m as Record<string, unknown>);
        },
      },
    ],
  };
  return { frame, posted, hello };
}

/** A door whose reads answer only when the test lets them. */
function gatedDoor() {
  const calls: Array<{ op: string; load: CellBridgeReadLoad | undefined }> = [];
  const pending: Array<() => void> = [];
  const read = async (
    op: string,
    _params: unknown,
    load?: CellBridgeReadLoad
  ) => {
    calls.push({ op, load });
    await new Promise<void>((resolve) => pending.push(resolve));
    return { ok: true };
  };
  /** Answer every read in flight, and let the host post the answers. */
  const answerAll = async () => {
    for (const resolve of pending.splice(0)) resolve();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { calls, read, answerAll };
}

const HOSTS = {
  page: (frame: CellBridgeTarget, read: ReturnType<typeof gatedDoor>["read"]) =>
    createCellBridgeHost({
      frameWindow: () => frame,
      read,
      surfaceLabel: "document:d1",
    }),
  module: (
    frame: CellBridgeTarget,
    read: ReturnType<typeof gatedDoor>["read"]
  ) =>
    createCellFrameHost({
      frameWindow: () => frame,
      lens: { workspaceId: "ws-1" },
      identity: { typeKey: "cell:acme:radar" },
      init: () => ({ workspaceId: "ws-1", theme: "light" }),
      read,
      surfaceLabel: "cell:acme:radar",
    }),
};

describe.each(Object.entries(HOSTS))(
  "the %s host hands its door the load with every read",
  (_name, makeHost) => {
    const query = (id: string, operation = "entities.list") => ({
      type: "synap:query",
      id,
      operation,
      params: { profileSlug: "task" },
    });

    it("together: depth 1, one load id; after an answer: depth 2; then 3", async () => {
      const { frame, hello } = fakeFrame();
      const door = gatedDoor();
      const host = makeHost(frame, door.read);
      await host(hello);
      const send = (data: unknown) =>
        host({ source: frame, origin: "null", data });
      const first = [send(query("q1")), send(query("q2"))];
      await door.answerAll();
      await Promise.all(first);
      const second = send(query("q3"));
      await door.answerAll();
      await second;
      const third = send(query("q4"));
      await door.answerAll();
      await third;
      expect(door.calls.map((c) => c.load?.depth)).toEqual([1, 1, 2, 3]);
      const ids = new Set(door.calls.map((c) => c.load?.loadId));
      expect(ids.size).toBe(1);
      expect([...ids][0]).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    });

    it("a new host is a new load: a new id, depth 1 again", async () => {
      const loads: Array<CellBridgeReadLoad | undefined> = [];
      for (let i = 0; i < 2; i++) {
        const { frame, hello } = fakeFrame();
        const door = gatedDoor();
        const host = makeHost(frame, door.read);
        await host(hello);
        const sent = host({ source: frame, origin: "null", data: query("q1") });
        await door.answerAll();
        await sent;
        loads.push(door.calls[0]!.load);
      }
      expect(loads.map((l) => l?.depth)).toEqual([1, 1]);
      expect(loads[0]!.loadId).not.toBe(loads[1]!.loadId);
    });

    it("past the budget it warns once and still answers every read", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { frame, posted, hello } = fakeFrame();
        const door = gatedDoor();
        const host = makeHost(frame, door.read);
        await host(hello);
        const send = (data: unknown) =>
          host({ source: frame, origin: "null", data });
        // A waterfall one deeper than the budget.
        for (let i = 0; i <= CELL_BRIDGE_DEFAULT_READ_BUDGET.depth; i++) {
          const sent = send(query(`q${i}`));
          await door.answerAll();
          await sent;
        }
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]![0])).toMatch(
          /cell:acme:radar|document:d1/
        );
        const answers = posted.filter((m) => m.type === "synap:query:result");
        expect(answers).toHaveLength(CELL_BRIDGE_DEFAULT_READ_BUDGET.depth + 1);
        expect(answers.every((m) => m.error === undefined)).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });
  }
);

describe("a review's sample read reaches no door and carries no load", () => {
  it("the module host in review calls the sample with the op and params only", async () => {
    const { frame, hello } = fakeFrame();
    const sample = vi.fn(async () => ({ sample: true }));
    const door = vi.fn(async () => ({ real: true }));
    const host = createCellFrameHost({
      frameWindow: () => frame,
      lens: { workspaceId: "ws-1" },
      identity: { typeKey: "cell:acme:radar" },
      init: () => ({ workspaceId: "ws-1", theme: "light" }),
      read: door,
      review: { source: "outside", sample },
    });
    await host(hello);
    await host({
      source: frame,
      origin: "null",
      data: {
        type: "synap:query",
        id: "q1",
        operation: "entities.list",
        params: { profileSlug: "task" },
      },
    });
    expect(door).not.toHaveBeenCalled();
    expect(sample.mock.calls).toEqual([
      ["entities.list", { profileSlug: "task" }],
    ]);
  });
});

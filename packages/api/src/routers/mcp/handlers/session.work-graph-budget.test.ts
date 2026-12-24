/**
 * MCP `synap_get_work_graph` — narrowed before it is built, and sized to the
 * reply budget by whole nodes (finding 912b545f, 4 Dec 2026: the door built
 * 553 nodes for 3.3 s, then the reply cap cut its largest list and kept 1 node
 * and none of their PRs).
 *
 * Stubbed: `buildWorkGraph`, to record its input and hand back a window far
 * larger than one reply holds, every node with a PR, a hold, a goal and an
 * edge to the next. `keepWorkGraphNodes` runs for real. What this pins:
 *   - the door asks the service for at most `MCP_WORK_GRAPH_CEILING` window
 *     sessions (the window is narrowed BEFORE it is enriched);
 *   - the reply fits the budget with as many whole nodes as it can, each with
 *     its PR, hold and goal, and an edge only between two kept nodes;
 *   - the nodes it left out are counted in `window.omitted`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const TRACK = "44444444-4444-4444-8444-444444444444";
const BUILT = 200;

const h = vi.hoisted(() => ({ inputs: [] as unknown[] }));

function node(i: number) {
  return {
    id: `s${i}`,
    title: `Session number ${i} with a title of ordinary length`,
    status: "active",
    kind: "work",
    parentSessionId: null,
    trackId: i % 2 ? TRACK : null,
    trackStage: null,
    playbookId: null,
    currentStage: null,
    stages: [],
    playbookMatch: null,
    projectId: null,
    workspaceId: null,
    subjectEntityId: null,
    updatedAt: "2026-12-04T00:00:00.000Z",
    inWindow: true,
    nextMove: { kind: "wait", actor: "agent", label: "Working on it" },
  };
}

vi.mock("../../../services/focus-sessions/work-graph.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    buildWorkGraph: async (input: unknown) => {
      h.inputs.push(input);
      const ids = Array.from({ length: BUILT }, (_, i) => i);
      return {
        nodes: ids.map(node),
        edges: ids
          .slice(1)
          .map((i) => ({ kind: "blocked_by", from: `s${i}`, to: `s${i - 1}` })),
        pullRequests: ids.map((i) => ({
          id: `synap-core/backend#${1000 + i}`,
          url: `https://github.com/Synap-core/backend/pull/${1000 + i}`,
          label: `PR ${1000 + i}`,
          sessions: [{ sessionId: `s${i}`, key: `pr-${i}`, state: "met" }],
          prState: { status: "ok", state: "merged" },
        })),
        holds: ids.map((i) => ({
          sessionId: `s${i}`,
          status: "paused",
          hold: { on: "person", reason: "waits" },
          resumesAt: null,
          resumeDue: false,
          reviewDue: false,
        })),
        goals: [{ id: TRACK, name: "A goal", status: "active" }],
        decisions: [],
        entities: [],
        sections: {},
        window: {
          since: "2026-12-01T00:00:00.000Z",
          hours: 72,
          allSettled: false,
          ceiling: 40,
          truncated: true,
          omitted: 7,
          omittedByGrant: 0,
        },
      };
    },
  };
});

import { sessionHandlers } from "./session.js";
import { MCP_WORK_GRAPH_CEILING } from "./work-graph-reply.js";
import { FIT_BUDGET_CHARS } from "./fit-reply.js";

const call = (args: Record<string, unknown>) =>
  sessionHandlers.synap_get_work_graph!({
    toolName: "synap_get_work_graph",
    args,
    userId: "u1",
    apiKeyScopes: ["mcp.read"],
    keyType: "service",
    keyWorkspaceId: null,
    confinedWorkspaceId: undefined,
  } as never);

type Body = {
  nodes: Array<{ id: string }>;
  edges: Array<{ from: string; to: string }>;
  pullRequests: Array<{ sessions: Array<{ sessionId: string }> }>;
  holds: Array<{ sessionId: string }>;
  goals: Array<{ id: string }>;
  window: { truncated: boolean; omitted: number };
};

describe("synap_get_work_graph — narrowed before it is built, sized to its budget", () => {
  beforeEach(() => {
    h.inputs = [];
  });

  it("asks the service for at most the door's ceiling", async () => {
    await call({});
    expect(h.inputs).toHaveLength(1);
    const input = h.inputs[0] as { ceiling?: number };
    expect(input.ceiling).toBe(MCP_WORK_GRAPH_CEILING);
    expect(MCP_WORK_GRAPH_CEILING).toBeLessThan(100);
  });

  it("fits the budget with whole nodes, each with its PR, hold and goal", async () => {
    const r = await call({});
    const text = (r.content[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(FIT_BUDGET_CHARS + 1_000);
    const b = JSON.parse(text) as Body;
    // Many nodes, never the one a list cut keeps.
    expect(b.nodes.length).toBeGreaterThan(5);
    expect(b.nodes.length).toBeLessThan(BUILT);
    const kept = new Set(b.nodes.map((n) => n.id));
    // Every kept node's PR and hold came with it, and nothing else did.
    expect(b.pullRequests).toHaveLength(b.nodes.length);
    expect(b.holds).toHaveLength(b.nodes.length);
    for (const pr of b.pullRequests)
      for (const s of pr.sessions) expect(kept.has(s.sessionId)).toBe(true);
    // An edge only between two kept nodes.
    expect(b.edges).toHaveLength(b.nodes.length - 1);
    for (const e of b.edges) {
      expect(kept.has(e.from) && kept.has(e.to)).toBe(true);
    }
    expect(b.goals.map((g) => g.id)).toEqual([TRACK]);
    // The nodes left out are counted, on top of what the window already cut.
    expect(b.window.truncated).toBe(true);
    expect(b.window.omitted).toBe(7 + (BUILT - b.nodes.length));
  });
});

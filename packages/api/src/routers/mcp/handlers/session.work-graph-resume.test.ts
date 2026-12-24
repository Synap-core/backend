/**
 * MCP `synap_get_work_graph` — the RESUME read (finding 94452a9c): `query`
 * reaches the service, `topics[]` says what each topic found, and
 * `detail: 'resume'` adds to each lean node the ask (goal), whether an agent
 * is on it now, what it owes the person, its work units, and its designs.
 *
 * Stubbed: `buildWorkGraph` (its WHERE runs for real in
 * `work-graph.query.pglite.test.ts`) and `readSessionDesigns` (its ledgers
 * read runs for real there too). What this pins is the handler's seam: the
 * node it receives, through the real resume projection, to the wire.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const PR_URL = "https://github.com/Synap-core/backend/pull/1611";
const DESIGN = "55555555-5555-4555-8555-555555555555";

const h = vi.hoisted(() => ({
  inputs: [] as unknown[],
  designsFail: false,
  /** What the service counted per topic (`resumeTopics`, by words and meaning). */
  topics: [
    {
      topic: "display page",
      words: ["display", "page"],
      matched: 1,
      sessionIds: ["s1"],
      byWords: ["s1"],
      byMeaning: [{ sessionId: "s1", similarity: 0.91 }],
      meaning: { status: "ok" },
    },
    {
      topic: "timeline for docs",
      words: ["timeline", "docs"],
      matched: 1,
      sessionIds: ["s2"],
      byWords: [],
      byMeaning: [{ sessionId: "s2", similarity: 0.62 }],
      meaning: { status: "ok" },
    },
    {
      topic: "billing",
      words: ["billing"],
      matched: 0,
      sessionIds: [],
      byWords: [],
      byMeaning: [],
      meaning: { status: "ok" },
    },
  ],
}));

vi.mock("../../../services/focus-sessions/work-graph.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    buildWorkGraph: async (input: unknown) => {
      h.inputs.push(input);
      return {
        ...((input as { query?: string }).query ? { topics: h.topics } : {}),
        nodes: [
          {
            id: "s1",
            title: "W0: Display page shell",
            goal: "Sidebar and one search row, for the founder.",
            status: "active",
            kind: "work",
            parentSessionId: null,
            trackId: null,
            trackStage: null,
            playbookId: null,
            currentStage: null,
            stages: [],
            projectId: null,
            workspaceId: null,
            updatedAt: "2026-12-05T20:00:00.000Z",
            inWindow: true,
            nextMove: { kind: "owed_slot", actor: "user", label: "Pick" },
            // An agent wrote in the room a moment ago: working.
            live: {
              turnInFlight: false,
              since: null,
              lastAt: new Date().toISOString(),
            },
            expectedOutputs: [
              {
                key: "pr-backend-1611",
                label: "backend#1611 Display sidebar",
                kind: "pull_request",
                ref: { url: PR_URL },
              },
              { key: "layout", label: "Pick the layout", owner: "human" },
              { key: "plan", label: "Plan document", kind: "document" },
            ],
          },
          {
            id: "s2",
            title: "Lane 3",
            goal: "Draw a room as a Channel cell: the channel renderer.",
            status: "stale",
            kind: "work",
            parentSessionId: null,
            trackId: null,
            trackStage: null,
            playbookId: null,
            currentStage: null,
            stages: [],
            projectId: null,
            workspaceId: null,
            updatedAt: "2026-10-05T20:00:00.000Z",
            inWindow: true,
            nextMove: { kind: "agent_slot", actor: "ai", label: "Build" },
            live: {
              turnInFlight: false,
              since: null,
              lastAt: "2026-10-05T20:00:00.000Z",
            },
            expectedOutputs: [],
          },
        ],
        edges: [],
        pullRequests: [
          {
            id: "synap-core/backend#1611",
            url: PR_URL,
            label: "backend#1611 Display sidebar",
            sessions: [
              { sessionId: "s1", key: "pr-backend-1611", state: "met" },
            ],
            prState: {
              status: "ok",
              label: "Merged",
              state: "merged",
              checks: "passed",
            },
          },
        ],
        holds: [],
        goals: [],
        decisions: [],
        entities: [],
        sections: {},
        window: {},
      };
    },
  };
});

vi.mock("../../../services/focus-sessions/session-designs.js", async (orig) => {
  const actual = await orig<Record<string, unknown>>();
  return {
    ...actual,
    readSessionDesigns: async (
      _db: unknown,
      sessions: Array<{ id: string }>
    ) => {
      if (h.designsFail) throw new Error("boom");
      return new Map(
        sessions.map((s) => [
          s.id,
          s.id === "s1"
            ? [
                {
                  kind: "html",
                  id: DESIGN,
                  title: "Prototype: the display page",
                  producedAt: "2026-12-05T19:00:00.000Z",
                },
              ]
            : [],
        ])
      );
    },
  };
});

import { sessionHandlers } from "./session.js";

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
  topics?: Array<Record<string, unknown>>;
  nodes?: Array<Record<string, unknown>>;
  sections?: Record<string, unknown>;
  pullRequests?: Array<Record<string, unknown>>;
  error?: string;
};
const body = (r: Awaited<ReturnType<typeof call>>) =>
  JSON.parse((r.content[0] as { text: string }).text) as Body;

const QUERY = "display page, channel renderer, timeline for docs";

describe("synap_get_work_graph — the resume read", () => {
  beforeEach(() => {
    h.inputs = [];
    h.designsFail = false;
  });

  it("forwards the query to the service", async () => {
    await call({ query: QUERY });
    expect(h.inputs[0]).toMatchObject({ query: QUERY });
  });

  it("forwards what the service found per topic, by words and by meaning", async () => {
    const r = body(await call({ query: QUERY }));
    // The service's own count, whole: never recounted from the cut nodes.
    expect(r.topics).toEqual(h.topics);
    expect(r.topics?.[1]).toMatchObject({
      byWords: [],
      byMeaning: [{ sessionId: "s2", similarity: 0.62 }],
    });
  });

  it("carries no topics without a query", async () => {
    const r = body(await call({}));
    expect(r).not.toHaveProperty("topics");
  });

  it("refuses a query with no word to match, and reads nothing", async () => {
    const r = body(await call({ query: "a, of" }));
    expect(r.error).toMatch(/no word to match/);
    expect(h.inputs).toHaveLength(0);
  });

  it("a resume node carries the ask, liveness, what it owes, its work units and its designs", async () => {
    const r = body(await call({ query: QUERY, detail: "resume" }));
    const s1 = r.nodes!.find((n) => n.id === "s1")!;
    expect(s1).toMatchObject({
      goal: "Sidebar and one search row, for the founder.",
      live: { state: "working" },
      owedToYou: ["Pick the layout"],
      nextMove: { actor: "user" },
    });
    const s1Units = s1.units as Array<Record<string, unknown>>;
    expect(s1Units).toEqual([
      {
        label: "backend#1611 Display sidebar",
        kind: "pull_request",
        url: PR_URL,
        state: "open",
      },
    ]);
    // The unit's merge and check state rides in the top-level list, joined
    // by url: the generic projection names no dev workflow.
    const listed = r.pullRequests!.find((p) => p.url === s1Units[0]!.url)!;
    expect(listed).toMatchObject({
      prState: { state: "merged", checks: "passed" },
      sessions: [expect.objectContaining({ sessionId: "s1" })],
    });
    const designs = s1.designs as Array<Record<string, unknown>>;
    expect(designs).toHaveLength(1);
    expect(designs[0]).toMatchObject({ kind: "html", id: DESIGN });
    expect(String(designs[0]!.openUrl)).toContain(`/open/${DESIGN}`);
    // A title someone wrote is fenced as data.
    expect(String(designs[0]!.title)).toMatch(/UNTRUSTED CONTENT/);
    expect(String(designs[0]!.title)).toContain("Prototype: the display page");
    const s2 = r.nodes!.find((n) => n.id === "s2")!;
    expect(s2).toMatchObject({
      live: { state: "idle", lastActivityAt: "2026-10-05T20:00:00.000Z" },
      owedToYou: [],
      units: [],
      designs: [],
    });
    expect(r.sections).toMatchObject({ designs: { status: "ok" } });
  });

  it("a failed designs read says unavailable, never no design", async () => {
    h.designsFail = true;
    const r = body(await call({ detail: "resume" }));
    expect(r.sections).toMatchObject({
      designs: { status: "unavailable" },
    });
    expect(r.nodes!.every((n) => n.designs === null)).toBe(true);
  });

  it("lean stays lean: no resume field without detail 'resume'", async () => {
    const r = body(await call({ query: QUERY }));
    for (const key of ["goal", "live", "owedToYou", "units", "designs"])
      expect(r.nodes![0]).not.toHaveProperty(key);
    expect(r.sections).not.toHaveProperty("designs");
  });
});

/**
 * `sessions.get` carries the process a playbook's run follows (frame contract
 * 43, finding bb3d3374), through the real frame read table
 * (`runFrameReadOp`), with only the lean read, the session row and the
 * process reader stood in.
 *
 * Before: the op answered the lean read alone (`{ continuation, outcomes,
 * cost }`), whose session header names no step and no playbook, so the run
 * cell had nothing to draw ("Couldn't load this run" on every pod).
 *
 * Rows, each ruling out a wrong outcome:
 *  - a run's answer is the lean read unchanged plus `process`: its playbook
 *    and the session's OWN stages (the column a person reads), trimmed to
 *    the frame's allowlist, with no process read (rules out "the cell reads
 *    the playbook's current stages" and "a stage's tools and guidance reach
 *    the frame");
 *  - a session that declares no stages of its own (a row older than 0270)
 *    answers the stages the ONE process reader returns (the run's frozen
 *    definition first) (rules out "an older run drawn with no steps");
 *  - a session that follows no process answers `stages: []`, `ok` (rules out
 *    "no playbook" read as a failure);
 *  - a failed process read is `unavailable` and the lean read still answers
 *    (rules out a failure folded into an empty process, and one section
 *    failing the session card);
 *  - a session the viewer may not see is the lean read's NOT_FOUND, and the
 *    process is never read (rules out reading before the floor).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  leanReads: [] as string[],
  rowReads: 0,
  sessionRow: { playbookId: "pb-1", stages: [] } as {
    playbookId: string | null;
    stages: unknown;
  } | null,
  process: null as unknown,
  processFails: false,
  processCalls: [] as Array<{ sessionId: string; playbookId: string | null }>,
}));

const LEAN = (id: string) => ({
  continuation: {
    version: 1,
    detail: "lean",
    session: {
      id,
      title: null,
      displayTitle: "Draft the carousel",
      goal: "Draft the carousel",
      status: "active",
      statusLabel: "Active",
      kind: "work",
      currentStage: "draft",
      progress: null,
    },
    stageRuns: { status: "ok", total: 0, items: [] },
  },
  outcomes: {
    status: "ok",
    counts: { met: 0, total: 0 },
    outcomes: [],
    inputs: [],
  },
  cost: null,
});

vi.mock("../../routers/focus-sessions.js", () => ({
  focusSessionsRouter: {
    createCaller: () => ({
      getLean: async ({ id }: { id: string }) => {
        h.leanReads.push(id);
        if (id === "hidden") {
          throw new TRPCError({ code: "NOT_FOUND", message: "not there" });
        }
        return LEAN(id);
      },
    }),
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const database = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            h.rowReads += 1;
            return h.sessionRow ? [h.sessionRow] : [];
          },
        }),
      }),
    }),
  };
  return { ...actual, getDb: async () => database };
});

vi.mock("@synap/jobs/utils/session-process.js", () => ({
  loadSessionProcess: async (input: {
    sessionId: string;
    playbookId: string | null;
  }) => {
    h.processCalls.push(input);
    if (h.processFails) throw new Error("database is down");
    return h.process;
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const CTX = { userId: "person-1" } as unknown as Context;
const WS = "11111111-1111-4111-8111-111111111111";
/** Synap's own renderer: the lean read whole (`frame-said.ts` trims the rest). */
const OWN = { synapOwn: true };

beforeEach(() => {
  h.leanReads = [];
  h.rowReads = 0;
  h.sessionRow = { playbookId: "pb-1", stages: [] };
  h.processFails = false;
  h.processCalls = [];
  h.process = {
    // The run's frozen definition, as the process reader returns it.
    stages: [
      {
        key: "draft",
        name: "Draft",
        goal: "Write the slides",
        tools: ["synap_create_document"],
        guidance: ["skill:secret/prompt"],
        criteria: [{ key: "c1", statement: "Five slides exist" }],
      },
      {
        key: "review",
        name: "Review",
        goal: "The person reads it",
        gate: { kind: "human" },
      },
    ],
    profileSlug: "content",
    statusProperty: "status",
    humanOnlyStatuses: [],
  };
});

describe("sessions.get carries the process its run follows (frame contract 43)", () => {
  it("answers the lean read unchanged plus its run's playbook and stages (a session with none of its own)", async () => {
    const answer = (await runFrameReadOp(
      CTX,
      "sessions.get",
      { id: "run-1" },
      WS,
      null,
      OWN
    )) as Record<string, unknown> & {
      process: {
        status: string;
        playbookId?: string | null;
        stages?: Array<Record<string, unknown>>;
      };
    };
    const lean = LEAN("run-1");
    expect(answer.continuation).toEqual(lean.continuation);
    expect(answer.outcomes).toEqual(lean.outcomes);
    expect(answer.cost).toBeNull();
    expect(h.processCalls).toEqual([
      { sessionId: "run-1", playbookId: "pb-1" },
    ]);
    expect(answer.process.status).toBe("ok");
    expect(answer.process.playbookId).toBe("pb-1");
    expect(answer.process.stages?.map((s) => s.key)).toEqual([
      "draft",
      "review",
    ]);
    expect(answer.process.stages?.[1]?.gate).toEqual({
      kind: "human",
      proposalType: null,
    });
    expect(answer.process.stages?.[0]?.criteria).toEqual([
      { key: "c1", label: null, statement: "Five slides exist", check: null },
    ]);
    // A stage's tools and guidance stay on the pod.
    expect(answer.process.stages?.[0]).not.toHaveProperty("tools");
    expect(answer.process.stages?.[0]).not.toHaveProperty("guidance");
  });

  it("a session's own stages are what it draws, and no process is read", async () => {
    h.sessionRow = {
      playbookId: "pb-1",
      stages: [
        { key: "script", name: "Script", goal: "Write the script" },
        { key: "approve", name: "Approve", gate: { kind: "human" } },
      ],
    };
    const answer = (await runFrameReadOp(
      CTX,
      "sessions.get",
      { id: "run-3" },
      WS,
      null,
      OWN
    )) as {
      process: {
        status: string;
        playbookId?: string | null;
        stages?: Array<{ key: string }>;
      };
    };
    expect(answer.process.status).toBe("ok");
    expect(answer.process.playbookId).toBe("pb-1");
    expect(answer.process.stages?.map((st) => st.key)).toEqual([
      "script",
      "approve",
    ]);
    expect(h.processCalls).toEqual([]);
  });

  it("a session that follows no process answers no stages, read as ok", async () => {
    h.sessionRow = { playbookId: null, stages: [] };
    h.process = null;
    const answer = (await runFrameReadOp(
      CTX,
      "sessions.get",
      { id: "loose-1" },
      WS,
      null,
      OWN
    )) as { process: unknown };
    expect(h.processCalls).toEqual([
      { sessionId: "loose-1", playbookId: null },
    ]);
    expect(answer.process).toEqual({
      status: "ok",
      playbookId: null,
      stages: [],
    });
  });

  it("a failed process read is unavailable, and the lean read still answers", async () => {
    h.processFails = true;
    const answer = (await runFrameReadOp(
      CTX,
      "sessions.get",
      { id: "run-2" },
      WS,
      null,
      OWN
    )) as Record<string, unknown> & { process: { status: string } };
    expect(answer.continuation).toEqual(LEAN("run-2").continuation);
    expect(answer.process.status).toBe("unavailable");
    expect(answer.process).not.toHaveProperty("stages");
  });

  it("a session the viewer may not see is NOT_FOUND, and its process is never read", async () => {
    await expect(
      runFrameReadOp(CTX, "sessions.get", { id: "hidden" }, WS)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.rowReads).toBe(0);
    expect(h.processCalls).toEqual([]);
  });
});

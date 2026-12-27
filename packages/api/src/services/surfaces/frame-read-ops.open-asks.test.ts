/**
 * The questions waiting on the viewer (`sessions.openAsks`, frame contract
 * 63) through the frame read table: which scope the owed read gets, and the
 * lean rows it answers. `focusSessions.owed` is stood in, so this pins the
 * routing, not the floor (the procedure's own, `listOwedSlots`).
 *
 * Rows, each ruling out a wrong outcome:
 *  - in a space: that space, drafts left out, read past `limit` (rules out
 *    "the viewer's ambient space" and a page of slots none of which ask);
 *  - under a project filter: the space AND the project (rules out the whole
 *    space dressed as the project's, and the project across spaces);
 *  - on a project lens: the project with no space lens and the context's
 *    space cleared (rules out an absent lens falling back to the page's
 *    space); a limited caller keeps its spaces, and reading none of them
 *    reads nothing (rules out an empty list widening to the floor);
 *  - the answer is lean and cut to `limit`;
 *  - a failed read is thrown, never "no questions".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { SESSION_OPEN_ASKS_SCAN_MAX } from "@synap-core/types/cell-bridge";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ ctx: unknown; input: unknown }>,
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../../routers/focus-sessions.js", () => ({
  focusSessionsRouter: {
    createCaller: (ctx: unknown) => ({
      owed: async (input: unknown) => {
        h.calls.push({ ctx, input });
        if (!h.answer) throw new Error("no answer stood in");
        return h.answer();
      },
    }),
  },
}));

import { readProjectOpenAsks, runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const PROJECT = "55555555-5555-4555-8555-555555555555";
const viewer = { userId: "u1", workspaceId: OTHER } as unknown as Context;
const ask = { kind: "confirm", options: ["Yes", "No"] };
const owed = [
  {
    sessionId: "s1",
    sessionTitle: "Pricing",
    label: "Pick a price",
    ask,
    askVersion: 3,
    askedByName: "Agent",
    workspaceId: SPACE,
    projectId: PROJECT,
  },
  { sessionId: "s2", sessionTitle: "Launch", label: "Write the post" },
  { sessionId: "s3", sessionTitle: null, label: "Which logo?", ask },
];

beforeEach(() => {
  h.calls = [];
  h.answer = async () => owed;
});

describe("sessions.openAsks through the frame read table", () => {
  it("reads the owed slots of the door's space, drafts left out, and answers the asks lean", async () => {
    const answer = await runFrameReadOp(viewer, "sessions.openAsks", {}, SPACE);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.input).toEqual({
      workspaceId: SPACE,
      excludeDrafts: true,
      limit: SESSION_OPEN_ASKS_SCAN_MAX,
    });
    expect((h.calls[0]!.ctx as { workspaceId: string }).workspaceId).toBe(
      SPACE
    );
    expect(answer).toEqual({
      asks: [
        {
          sessionId: "s1",
          sessionTitle: "Pricing",
          label: "Pick a price",
          askVersion: 3,
        },
        {
          sessionId: "s3",
          sessionTitle: null,
          label: "Which logo?",
          askVersion: null,
        },
      ],
      total: 2,
    });
  });

  it("under a project filter reads the space AND the project", async () => {
    await runFrameReadOp(viewer, "sessions.openAsks", {}, SPACE, PROJECT);
    expect(h.calls[0]!.input).toEqual({
      workspaceId: SPACE,
      projectId: PROJECT,
      excludeDrafts: true,
      limit: SESSION_OPEN_ASKS_SCAN_MAX,
    });
  });

  it("cuts the rows to the frame's limit", async () => {
    const answer = (await runFrameReadOp(
      viewer,
      "sessions.openAsks",
      { limit: 1 },
      SPACE
    )) as { asks: unknown[]; total: number };
    expect(answer.asks).toHaveLength(1);
    expect(answer.total).toBe(2);
  });

  it("throws a failed read, never 'no questions'", async () => {
    h.answer = async () => {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "boom" });
    };
    await expect(
      runFrameReadOp(viewer, "sessions.openAsks", {}, SPACE)
    ).rejects.toThrow(/boom/);
  });
});

describe("sessions.openAsks on a project lens", () => {
  it("reads the project once, with no space lens and the context's space cleared", async () => {
    const answer = await readProjectOpenAsks(viewer, PROJECT, {});
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.input).toEqual({
      projectId: PROJECT,
      excludeDrafts: true,
      limit: SESSION_OPEN_ASKS_SCAN_MAX,
    });
    expect(
      (h.calls[0]!.ctx as { workspaceId: string | null }).workspaceId
    ).toBeNull();
    expect((answer as { total: number }).total).toBe(2);
  });

  it("a limited caller keeps the project's spaces it reads", async () => {
    await readProjectOpenAsks(viewer, PROJECT, {}, [SPACE]);
    expect(h.calls[0]!.input).toEqual({
      projectId: PROJECT,
      workspaceId: [SPACE],
      excludeDrafts: true,
      limit: SESSION_OPEN_ASKS_SCAN_MAX,
    });
  });

  it("a limited caller that reads none of the project's spaces reads nothing", async () => {
    const answer = await readProjectOpenAsks(viewer, PROJECT, {}, []);
    expect(h.calls).toHaveLength(0);
    expect(answer).toEqual({ asks: [], total: 0 });
  });
});

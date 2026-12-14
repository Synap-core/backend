/**
 * The time reads (`events.window`, `entities.window`, frame contract 33)
 * through the frame read table (`runFrameReadOp`). The procedures are stood
 * in, so this pins the routing, not the floor (`events-visibility.pglite`
 * and `window.pglite` hold that).
 *
 * Rows, each ruling out a wrong outcome:
 *  - `events.window` reaches THE events door (`events.window`) in the door's
 *    space with the frame's lists split, and answers the lean fold (rules out
 *    "the frame gets an event's payload");
 *  - no `from` or `to`: refused, nothing read (rules out "an unbounded read
 *    of the events hypertable");
 *  - `entities.window` reaches `entities.window` always lean, in the door's
 *    space, and a project filter narrows to the project inside it (rules out
 *    "a frame reads a thing's properties", "the project across spaces");
 *  - a failed read is thrown, never an empty window.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  calls: [] as Array<{
    door: string;
    ctx: unknown;
    input: Record<string, unknown>;
  }>,
  answer: null as null | ((door: string) => Promise<unknown>),
}));

vi.mock("../../routers/events.js", () => ({
  eventsRouter: {
    createCaller: (ctx: unknown) => ({
      window: async (input: Record<string, unknown>) => {
        h.calls.push({ door: "events.window", ctx, input });
        return h.answer!("events.window");
      },
    }),
  },
}));
vi.mock("../../routers/entities.js", () => ({
  entitiesRouter: {
    createCaller: (ctx: unknown) => ({
      window: async (input: Record<string, unknown>) => {
        h.calls.push({ door: "entities.window", ctx, input });
        return h.answer!("entities.window");
      },
    }),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";
const ID = "7b0f3c1e-1d2a-4f5e-9a8b-0c1d2e3f4a5b";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-08T00:00:00.000Z";

beforeEach(() => {
  h.calls = [];
  h.answer = async (door) =>
    door === "events.window"
      ? {
          from: FROM,
          to: TO,
          nextCursor: null,
          items: [
            {
              id: ID,
              at: "2026-12-03T10:00:00.000001Z",
              type: "entity.update.completed",
              subject: { type: "entity", id: "e1" },
              workspaceId: SPACE,
              sessionId: null,
              actor: { kind: "person", id: "u1" },
              data: { body: "payload" },
            },
          ],
        }
      : {
          from: FROM,
          to: TO,
          truncated: false,
          temporalFields: 1,
          items: [
            {
              id: "e1",
              title: "Launch",
              kind: "event",
              workspaceId: SPACE,
              status: null,
              statusCategory: null,
              matched: [],
              properties: { budget: 1 },
            },
          ],
        };
});

describe("events.window through the frame read table", () => {
  it("reads THE events door in the door's space, lists split, and answers the lean fold", async () => {
    const answer = (await runFrameReadOp(
      viewer,
      "events.window",
      {
        from: FROM,
        to: TO,
        types: "dev.pr_merged,ci.finished",
        subjectIds: "e1,e2",
        limit: 20,
      },
      SPACE
    )) as { items: Array<Record<string, unknown>> };
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.door).toBe("events.window");
    expect(h.calls[0]!.input).toEqual({
      from: new Date(FROM),
      to: new Date(TO),
      workspaceId: SPACE,
      types: ["dev.pr_merged", "ci.finished"],
      subjectIds: ["e1", "e2"],
      limit: 20,
    });
    expect(answer.items[0]).not.toHaveProperty("data");
    expect(answer.items[0]!.id).toBe(ID);
  });

  it("no from or to: refused as the caller's error, nothing read", async () => {
    await expect(
      runFrameReadOp(viewer, "events.window", { from: FROM }, SPACE)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      runFrameReadOp(viewer, "events.window", {}, SPACE)
    ).rejects.toBeInstanceOf(TRPCError);
    expect(h.calls).toHaveLength(0);
  });

  it("a failed read is thrown, never an empty window", async () => {
    h.answer = async () => {
      throw new Error("events unreadable");
    };
    await expect(
      runFrameReadOp(viewer, "events.window", { from: FROM, to: TO }, SPACE)
    ).rejects.toThrow(/events unreadable/);
  });
});

describe("entities.window through the frame read table", () => {
  it("reads entities.window always lean, in the door's space, and drops the properties", async () => {
    const answer = (await runFrameReadOp(
      viewer,
      "entities.window",
      { from: FROM, to: TO, statusCategories: "open,active" },
      SPACE
    )) as { items: Array<Record<string, unknown>> };
    expect(h.calls[0]!.door).toBe("entities.window");
    expect(h.calls[0]!.input).toMatchObject({
      from: new Date(FROM),
      to: new Date(TO),
      workspaceId: SPACE,
      statusCategory: ["open", "active"],
      detail: "lean",
    });
    expect(h.calls[0]!.input).not.toHaveProperty("projectId");
    expect(answer.items[0]).not.toHaveProperty("properties");
  });

  it("a project filter narrows to the project inside the space", async () => {
    await runFrameReadOp(
      viewer,
      "entities.window",
      { from: FROM, to: TO },
      SPACE,
      PROJECT
    );
    expect(h.calls[0]!.input).toMatchObject({
      workspaceId: SPACE,
      projectId: PROJECT,
    });
  });

  it("events.window under a project filter is refused before anything is read", async () => {
    await expect(
      runFrameReadOp(
        viewer,
        "events.window",
        { from: FROM, to: TO },
        SPACE,
        PROJECT
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toHaveLength(0);
  });
});

/**
 * The palette brain's reads through the frame read table (`runFrameReadOp`,
 * frame contract 39): each op reaches the door the browser's palette asks,
 * as the viewer, in the door's lens. The procedures are stood in, so this
 * pins the routing, not the floor (each procedure's own tests hold that).
 *
 * Rows, each ruling out a wrong outcome:
 *  - `search.records` forwards `viewTypes` to `typesense.search` (rules out
 *    "the view sub-filter is dropped and every view comes back");
 *  - `query.understand` asks `knowledge.search` with `parseOnly` in the
 *    door's space and answers the lean understanding (rules out "a retrieval
 *    runs per keystroke" and "the frame gets the routing whole");
 *  - `query.understand` with no words is the caller's error, nothing asked;
 *  - `intelligence.commands` asks `intelligence.listCommands` in the door's
 *    space with the frame's limit held to the door's cap, and answers lean
 *    (rules out "the whole prompt and the permissions reach the frame");
 *  - a failed read is thrown, never "no commands".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ door: string; ctx: unknown; input: unknown }>,
  answer: null as null | (() => Promise<unknown>),
  /** The context the last `createCaller` was given. */
  lastCtx: null as unknown,
}));

function door(name: string) {
  return async (input: unknown) => {
    h.calls.push({ door: name, ctx: h.lastCtx, input });
    if (!h.answer) throw new Error("no answer stood in");
    return h.answer();
  };
}

vi.mock("../../routers/typesense.js", () => ({
  typesenseRouter: {
    createCaller: (ctx: unknown) => {
      h.lastCtx = ctx;
      return { search: door("typesense.search") };
    },
  },
}));
vi.mock("../../routers/knowledge.js", () => ({
  knowledgeRouter: {
    createCaller: (ctx: unknown) => {
      h.lastCtx = ctx;
      return { search: door("knowledge.search") };
    },
  },
}));
vi.mock("../../routers/intelligence.js", () => ({
  intelligenceRouter: {
    createCaller: (ctx: unknown) => {
      h.lastCtx = ctx;
      return { listCommands: door("intelligence.listCommands") };
    },
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const spaceOf = (i: number) =>
  (h.calls[i]!.ctx as { workspaceId: string | null }).workspaceId;

beforeEach(() => {
  h.calls = [];
  h.answer = null;
});

describe("search.records: the view sub-filter", () => {
  it("forwards viewTypes as a list to the search door", async () => {
    h.answer = async () => ({ results: [], found: 0 });
    await runFrameReadOp(
      viewer,
      "search.records",
      { query: "board", collections: "views", viewTypes: "kanban,table" },
      SPACE
    );
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.door).toBe("typesense.search");
    expect(h.calls[0]!.input).toMatchObject({
      query: "board",
      workspaceId: SPACE,
      collections: ["views"],
      viewTypes: ["kanban", "table"],
    });
  });

  it("no viewTypes asked: none sent (the door's own default)", async () => {
    h.answer = async () => ({ results: [], found: 0 });
    await runFrameReadOp(viewer, "search.records", { query: "x" }, SPACE);
    expect(h.calls[0]!.input).not.toHaveProperty("viewTypes");
  });
});

describe("query.understand", () => {
  it("asks the understanding only, in the door's space, and answers it lean", async () => {
    h.answer = async () => ({
      query: "people at acme",
      routedTo: ["structured"],
      answers: [],
      understanding: {
        profileTypes: ["person"],
        propertyHints: [{ key: "company", value: "acme" }],
        temporal: false,
        confidence: 0.9,
        cleanedQuery: "acme",
      },
      lens: { workspaceId: SPACE },
    });
    const answer = await runFrameReadOp(
      viewer,
      "query.understand",
      { query: "  people at acme  " },
      SPACE
    );
    expect(h.calls).toEqual([
      {
        door: "knowledge.search",
        ctx: expect.anything(),
        input: { query: "people at acme", workspaceId: SPACE, parseOnly: true },
      },
    ]);
    expect(spaceOf(0)).toBe(SPACE);
    expect(answer).toEqual({
      query: "people at acme",
      understanding: {
        profileTypes: ["person"],
        confidence: 0.9,
        cleanedQuery: "acme",
      },
    });
  });

  it("no words: the caller's error, nothing asked", async () => {
    await expect(
      runFrameReadOp(viewer, "query.understand", {}, SPACE)
    ).rejects.toBeInstanceOf(TRPCError);
    expect(h.calls).toEqual([]);
  });
});

describe("intelligence.commands", () => {
  it("asks the viewer's commands in the door's space, the limit held to the cap, answered lean", async () => {
    h.answer = async () => ({
      commands: [
        {
          id: "c1",
          title: "Summarise",
          promptTemplate: "Summarise @{arg:topic:text}",
          derivedInputs: [{ name: "topic", type: "text" }],
          allowedTools: ["web.read"],
          permissionsProfile: "propose_writes",
          outputMode: "text",
          workspaceId: SPACE,
          updatedAt: "2026-12-17T10:00:00.000Z",
        },
      ],
    });
    const answer = await runFrameReadOp(
      viewer,
      "intelligence.commands",
      { limit: 5000 },
      SPACE
    );
    expect(h.calls[0]!.door).toBe("intelligence.listCommands");
    expect(h.calls[0]!.input).toEqual({ limit: 100 });
    expect(spaceOf(0)).toBe(SPACE);
    expect(JSON.stringify(answer)).not.toContain("propose_writes");
    expect(answer).toEqual({
      commands: [
        {
          id: "c1",
          title: "Summarise",
          preview: "Summarise @{arg:topic:text}",
          inputs: [
            {
              name: "topic",
              label: null,
              type: "text",
              options: [],
              default: null,
            },
          ],
          outputMode: "text",
          workspaceId: SPACE,
          updatedAt: "2026-12-17T10:00:00.000Z",
        },
      ],
    });
  });

  it("a failed read is thrown, never no commands", async () => {
    h.answer = async () => {
      throw new Error("db down");
    };
    await expect(
      runFrameReadOp(viewer, "intelligence.commands", {}, null)
    ).rejects.toThrow("db down");
  });
});

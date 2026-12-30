/**
 * `palette.route` through the frame read table (`runFrameReadOp`, frame
 * contract 69): the op reaches the route choice as the viewer, in the door's
 * lens, with the line and the page's anchor, and answers lean. The choice is
 * stood in (`palette-route.test.ts` holds it), so this pins the routing.
 * Each row rules out a wrong outcome:
 *  - the lens is the door's: a space, or the whole floor with none (rules out
 *    "a frame picks its lens");
 *  - the line and BOTH anchor names reach the choice; one anchor name alone
 *    is no anchor (rules out "half an anchor reads as a page");
 *  - the project lens reads once with the project as the lens (rules out
 *    "a project page reads per space");
 *  - the answer is lean and a failed choice is thrown, never "nothing fits".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ principal: unknown; input: unknown }>,
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../palette-route/palette-route.js", () => ({
  paletteRoute: async (principal: unknown, input: unknown) => {
    h.calls.push({ principal, input });
    if (!h.answer) throw new Error("no answer stood in");
    return h.answer();
  },
}));
vi.mock("../palette-route/palette-route.deps.js", () => ({
  defaultPaletteRouteDeps: {},
}));
vi.mock("./frame-read.js", () => ({
  callerPrincipal: (c: { userId: string }) => ({
    userId: c.userId,
    grant: null,
  }),
}));

import { readProjectPaletteRoute, runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const PROJECT = "44444444-4444-4444-8444-444444444444";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const suggestion = {
  kind: "session",
  sessionId: "s1",
  title: "Pricing deck",
  workspaceId: SPACE,
  status: "active",
  because: "name",
  reason: "Its name matches what you typed",
};

beforeEach(() => {
  h.calls = [];
  h.answer = async () => ({
    suggestions: [{ ...suggestion, goal: "private goal text" }],
  });
});

describe("palette.route", () => {
  it("reads in the door's space with the line and the anchor, as the viewer, and answers lean", async () => {
    const answer = await runFrameReadOp(
      viewer,
      "palette.route",
      { query: "  send the deck  ", anchorKind: "entity", anchorId: "e1" },
      SPACE
    );
    expect(h.calls).toEqual([
      {
        principal: { userId: "u1", grant: null },
        input: {
          query: "send the deck",
          scope: { kind: "space", workspaceId: SPACE },
          anchor: { kind: "entity", id: "e1" },
        },
      },
    ]);
    expect(answer).toEqual({ suggestions: [suggestion] });
    expect(JSON.stringify(answer)).not.toContain("private goal text");
  });

  it("a goal rides the answer as a goal: its kind, id and project, nothing else of it", async () => {
    const goal = {
      kind: "track",
      trackId: "g1",
      projectId: "p1",
      title: "Launch plan",
      workspaceId: SPACE,
      status: "active",
      because: "name",
      reason: "Its name matches what you typed",
    };
    h.answer = async () => ({
      suggestions: [{ ...goal, endState: "private end state" }],
    });
    const answer = await runFrameReadOp(
      viewer,
      "palette.route",
      { query: "launch plan" },
      SPACE
    );
    expect(answer).toEqual({ suggestions: [goal] });
    expect(JSON.stringify(answer)).not.toContain("private end state");
  });

  it("with no space it reads the viewer's whole floor", async () => {
    await runFrameReadOp(viewer, "palette.route", { query: "deck" }, null);
    expect(h.calls[0]!.input).toMatchObject({
      scope: { kind: "pod" },
      anchor: null,
    });
  });

  it("an anchor with only one of its names is no anchor, and an empty line is empty", async () => {
    await runFrameReadOp(
      viewer,
      "palette.route",
      { anchorKind: "entity" },
      SPACE
    );
    expect(h.calls[0]!.input).toMatchObject({ query: "", anchor: null });
  });

  it("a project lens reads once, the project being the lens", async () => {
    await readProjectPaletteRoute(viewer, PROJECT, [SPACE], false, SPACE, {
      query: "deck",
    });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.input).toMatchObject({
      query: "deck",
      scope: {
        kind: "project",
        projectId: PROJECT,
        spaceIds: [SPACE],
        limited: false,
        lens: SPACE,
      },
    });
  });

  it("a failed choice is thrown, never an empty list", async () => {
    h.answer = async () => {
      throw new Error("db down");
    };
    await expect(
      runFrameReadOp(viewer, "palette.route", { query: "deck" }, SPACE)
    ).rejects.toThrow("db down");
  });

  it("an answer that is not a route read throws", async () => {
    h.answer = async () => ({});
    await expect(
      runFrameReadOp(viewer, "palette.route", { query: "deck" }, SPACE)
    ).rejects.toThrow();
  });
});

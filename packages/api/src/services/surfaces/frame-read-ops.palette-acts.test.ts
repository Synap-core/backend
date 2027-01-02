/**
 * `palette.acts` through the frame read table (`runFrameReadOp`, frame
 * contract 82): the command bar's read of the acts of the person's own tools
 * (design 0d156604). The choice is stood in (`palette-acts.test.ts` holds it),
 * so this pins the routing. Each row rules out a wrong outcome:
 *  - the viewer and the door's lens reach the choice (rules out "a frame
 *    picks its lens");
 *  - the answer is the pod's, whole (rules out "a field is trimmed away");
 *  - a failed read throws (rules out "read as no tool fits");
 *  - a text cut by the bridge, or none, is refused, never an empty answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pickBridgeParams } from "@synap-core/types/cell-bridge";

const h = vi.hoisted(() => ({
  calls: [] as unknown[][],
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../palette-acts/palette-acts.js", () => ({
  paletteActs: async (...args: unknown[]) => {
    h.calls.push(args);
    return h.answer!();
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const ANSWER = {
  shape: "link",
  acts: [
    {
      kind: "read_link",
      verbId: "a.read",
      input: "url",
      value: "https://a.co",
    },
  ],
};

beforeEach(() => {
  h.calls = [];
  h.answer = async () => ANSWER;
});

describe("palette.acts", () => {
  it("reads as the viewer in the door's lens and answers what the pod answered", async () => {
    for (const lens of [SPACE, null]) {
      expect(
        await runFrameReadOp(viewer, "palette.acts", { text: " a.co " }, lens)
      ).toEqual(ANSWER);
    }
    expect(h.calls).toEqual([
      [{ userId: "u1", workspaceId: SPACE }, "a.co"],
      [{ userId: "u1", workspaceId: null }, "a.co"],
    ]);
  });

  it("a failed read is thrown, never an empty list", async () => {
    h.answer = async () => {
      throw new Error("registry down");
    };
    await expect(
      runFrameReadOp(viewer, "palette.acts", { text: "a.co" }, SPACE)
    ).rejects.toThrow("registry down");
  });

  it("keeps a long link whole through the bridge, and refuses no text", async () => {
    const text = `https://a.co/p?q=${"x".repeat(400)}`;
    expect(pickBridgeParams("palette.acts", { text })).toEqual({ text });
    await expect(
      runFrameReadOp(viewer, "palette.acts", {}, SPACE)
    ).rejects.toThrow('"palette.acts" needs a text.');
    expect(h.calls).toEqual([]);
  });
});

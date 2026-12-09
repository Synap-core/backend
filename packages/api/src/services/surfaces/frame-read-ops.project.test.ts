/**
 * The fold of a project read (`runAcrossProjectSpaces`, frame contract 7):
 * one space op run in every space of a project the caller reads, answered per
 * space. The spaces' reads are stand-ins here; the door that hands it the
 * caller's spaces is driven for real in
 * `routers/hub-protocol/rest/frame-read.project.pglite.test.ts`.
 *
 * Rows, each ruling out a wrong outcome:
 *  - every space answers: one `ok` entry each, in the order given, named
 *    when the door named it and `null` otherwise (rules out "the rows are
 *    merged and the space is lost", and "a space shows as its id");
 *  - one space fails: it is `unavailable` with its reason and the others
 *    still answer (rules out "a failed space is an empty one" and "one
 *    failure blanks the read");
 *  - the object a by-id op names is in one space only: the others are left
 *    out, and in no space at all the read is NOT_FOUND (rules out "not here"
 *    shown as a failure, and "nowhere" shown as an empty project);
 *  - a frame's bad call is thrown as is (rules out "a missing param is a
 *    failed space");
 *  - the spaces run together, and past the cap they are counted, not read.
 */
import { TRPCError } from "@trpc/server";
import { describe, expect, it } from "vitest";
import { CELL_BRIDGE_PROJECT_MAX_SPACES } from "@synap-core/types/cell-bridge";

import {
  FRAME_BATCH_CONCURRENCY,
  runAcrossProjectSpaces,
  runEngineAcrossProjectSpaces,
  runFrameBatch,
} from "./frame-read-ops.js";

const P = "project-1";

describe("runAcrossProjectSpaces", () => {
  it("answers once per space, in the project's order, each named when the door could name it", async () => {
    const answer = await runAcrossProjectSpaces(
      P,
      ["w1", "w2"],
      async (ws) => ({
        items: [{ id: `${ws}-row` }],
      }),
      new Map([["w1", "Sales"]])
    );
    expect(answer).toEqual({
      projectId: P,
      spaces: [
        {
          workspaceId: "w1",
          name: "Sales",
          status: "ok",
          answer: { items: [{ id: "w1-row" }] },
        },
        {
          workspaceId: "w2",
          name: null,
          status: "ok",
          answer: { items: [{ id: "w2-row" }] },
        },
      ],
      omitted: 0,
    });
  });

  it("a failed space is said, never an empty one, and the others still answer", async () => {
    const answer = await runAcrossProjectSpaces(P, ["w1", "w2"], async (ws) => {
      if (ws === "w2") throw new Error("the read timed out");
      return { items: [] };
    });
    expect(answer.spaces).toEqual([
      { workspaceId: "w1", name: null, status: "ok", answer: { items: [] } },
      {
        workspaceId: "w2",
        name: null,
        status: "unavailable",
        error: "the read timed out",
      },
    ]);
    const forbidden = await runAcrossProjectSpaces(P, ["w1"], async () => {
      throw new TRPCError({ code: "FORBIDDEN", message: "Not a member" });
    });
    expect(forbidden.spaces).toEqual([
      {
        workspaceId: "w1",
        name: null,
        status: "unavailable",
        error: "Not a member",
      },
    ]);
  });

  it("a space without the named object is left out; in none it is not found", async () => {
    const notHere = () =>
      Promise.reject(new TRPCError({ code: "NOT_FOUND", message: "nope" }));
    const answer = await runAcrossProjectSpaces(P, ["w1", "w2"], (ws) =>
      ws === "w1" ? Promise.resolve({ runs: [] }) : notHere()
    );
    expect(answer.spaces).toEqual([
      { workspaceId: "w1", name: null, status: "ok", answer: { runs: [] } },
    ]);
    await expect(
      runAcrossProjectSpaces(P, ["w1", "w2"], notHere)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a frame's bad call is its error, not a failed space", async () => {
    await expect(
      runAcrossProjectSpaces(P, ["w1", "w2"], async () => {
        throw new TRPCError({ code: "BAD_REQUEST", message: "needs an id" });
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("reads the spaces together, and counts the ones past the cap", async () => {
    let inFlight = 0;
    let most = 0;
    const spaces = Array.from(
      { length: CELL_BRIDGE_PROJECT_MAX_SPACES + 3 },
      (_, i) => `w${i}`
    );
    const answer = await runAcrossProjectSpaces(P, spaces, async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return {};
    });
    expect(most).toBe(CELL_BRIDGE_PROJECT_MAX_SPACES);
    expect(answer.spaces).toHaveLength(CELL_BRIDGE_PROJECT_MAX_SPACES);
    expect(answer.omitted).toBe(3);
    expect(
      (await runAcrossProjectSpaces(P, [], async () => ({}))).spaces
    ).toEqual([]);
  });
});

/**
 * A batch read (frame contract 8, `runFrameBatch`): one read per key, each
 * its own outcome. Rows, each ruling out a wrong outcome:
 *  - every key answers, in the order asked (rules out "the keys are merged
 *    and which is which is lost");
 *  - a key whose object is not there is `not_found`, a key whose read failed
 *    is `unavailable` with its code, and the others still answer (rules out
 *    "one failure fails the batch" and "a failed key is an empty one");
 *  - at most FRAME_BATCH_CONCURRENCY keys run at once (rules out "a batch of
 *    50 opens 50 reads together").
 */
describe("runFrameBatch", () => {
  it("answers each key, in the order asked, with its own outcome", async () => {
    const answer = await runFrameBatch(
      ["deal", "gone", "slow", "task"],
      async (key) => {
        if (key === "gone") {
          throw new TRPCError({ code: "NOT_FOUND", message: "no such kind" });
        }
        if (key === "slow") throw new Error("the read timed out");
        return { states: [key] };
      }
    );
    expect(answer).toEqual({
      items: [
        { key: "deal", status: "ok", answer: { states: ["deal"] } },
        { key: "gone", status: "not_found" },
        {
          key: "slow",
          status: "unavailable",
          code: "INTERNAL_SERVER_ERROR",
          error: "the read timed out",
        },
        { key: "task", status: "ok", answer: { states: ["task"] } },
      ],
    });
    const refused = await runFrameBatch(["x"], async () => {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: '"x" has no declared lifecycle',
      });
    });
    expect(refused.items).toEqual([
      {
        key: "x",
        status: "unavailable",
        code: "PRECONDITION_FAILED",
        error: '"x" has no declared lifecycle',
      },
    ]);
  });

  it("runs at most FRAME_BATCH_CONCURRENCY keys at once", async () => {
    let inFlight = 0;
    let most = 0;
    const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
    const answer = await runFrameBatch(keys, async (key) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 3));
      inFlight -= 1;
      return key;
    });
    expect(most).toBe(FRAME_BATCH_CONCURRENCY);
    expect(answer.items.map((i) => i.key)).toEqual(keys);
    expect((await runFrameBatch([], async () => 1)).items).toEqual([]);
  });
});

/**
 * A project's Engine map (decision 573c6a88): `engine.map` on a project is
 * ONE map of its spaces. Rows rule out: one space's map shown as the
 * project's, a failed space hidden in a partial map, and spaces past the
 * cap dropped without the map saying it was cut. (Data's map of a project
 * is one read of what is filed in it: driven through the door in
 * `routers/hub-protocol/rest/frame-read.project.pglite.test.ts`.)
 */
describe("runEngineAcrossProjectSpaces", () => {
  const part = (id: string, ws: string) => ({
    nodes: [
      {
        id,
        type: "automation" as const,
        name: id,
        status: null,
        subtype: null,
        workspaceId: ws,
      },
    ],
    edges: [],
    cut: false,
  });

  it("merges every space's map into one of the same shape", async () => {
    const merged = await runEngineAcrossProjectSpaces(
      ["w1", "w2"],
      async (ws) => part(`${ws}-a`, ws)
    );
    expect(merged.nodes.map((n) => n.id)).toEqual(["w1-a", "w2-a"]);
    expect(merged.cut).toBe(false);
  });

  it("fails the read when a space fails: never a partial project drawn whole", async () => {
    await expect(
      runEngineAcrossProjectSpaces(["w1", "w2"], async (ws) => {
        if (ws === "w2") throw new Error("the read timed out");
        return part("a", ws);
      })
    ).rejects.toThrow("the read timed out");
  });

  it("past the cap, the spaces left out make the map cut", async () => {
    const spaces = Array.from(
      { length: CELL_BRIDGE_PROJECT_MAX_SPACES + 1 },
      (_, i) => `w${i}`
    );
    const asked: string[] = [];
    const merged = await runEngineAcrossProjectSpaces(spaces, async (ws) => {
      asked.push(ws);
      return part(`${ws}-a`, ws);
    });
    expect(asked).toHaveLength(CELL_BRIDGE_PROJECT_MAX_SPACES);
    expect(merged.cut).toBe(true);
  });
});

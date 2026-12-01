/**
 * The fold of a project read (`runAcrossProjectSpaces`, frame contract 7):
 * one space op run in every space of a project the caller reads, answered per
 * space. The spaces' reads are stand-ins here; the door that hands it the
 * caller's spaces is driven for real in
 * `routers/hub-protocol/rest/frame-read.project.pglite.test.ts`.
 *
 * Rows, each ruling out a wrong outcome:
 *  - every space answers: one `ok` entry each, in the order given (rules out
 *    "the rows are merged and the space is lost");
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

import { runAcrossProjectSpaces } from "./frame-read-ops.js";

const P = "project-1";

describe("runAcrossProjectSpaces", () => {
  it("answers once per space, in the project's order", async () => {
    const answer = await runAcrossProjectSpaces(
      P,
      ["w1", "w2"],
      async (ws) => ({
        items: [{ id: `${ws}-row` }],
      })
    );
    expect(answer).toEqual({
      projectId: P,
      spaces: [
        {
          workspaceId: "w1",
          status: "ok",
          answer: { items: [{ id: "w1-row" }] },
        },
        {
          workspaceId: "w2",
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
      { workspaceId: "w1", status: "ok", answer: { items: [] } },
      { workspaceId: "w2", status: "unavailable", error: "the read timed out" },
    ]);
    const forbidden = await runAcrossProjectSpaces(P, ["w1"], async () => {
      throw new TRPCError({ code: "FORBIDDEN", message: "Not a member" });
    });
    expect(forbidden.spaces).toEqual([
      { workspaceId: "w1", status: "unavailable", error: "Not a member" },
    ]);
  });

  it("a space without the named object is left out; in none it is not found", async () => {
    const notHere = () =>
      Promise.reject(new TRPCError({ code: "NOT_FOUND", message: "nope" }));
    const answer = await runAcrossProjectSpaces(P, ["w1", "w2"], (ws) =>
      ws === "w1" ? Promise.resolve({ runs: [] }) : notHere()
    );
    expect(answer.spaces).toEqual([
      { workspaceId: "w1", status: "ok", answer: { runs: [] } },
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

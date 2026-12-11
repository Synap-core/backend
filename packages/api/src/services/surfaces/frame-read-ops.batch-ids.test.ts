/**
 * Batch reads of records, their neighbours and automations' runs (frame
 * contract 30), through the real frame read table (`runFrameReadOp`) and the
 * real batch runner, with only each op's procedure stood in.
 *
 * Measured before (finding eec3b2d7, frame_read_log, 7 days to 10 Dec 2026):
 * a whiteboard asked `entities.get` once per card (299 calls, up to 69 in one
 * load), a space map `automations.runs` once per failing automation (361
 * calls), an html page `graph.of` once per node (197 in one load).
 *
 * Rows, each ruling out a wrong outcome:
 *  - `entities.get` with `ids`, `automations.runs` with `automationIds`,
 *    `graph.of` with `ids`: ONE call answers every key in the order asked,
 *    each its own outcome (rules out "the list is ignored and one key read");
 *  - a key whose object is not there is `not_found`, a failed key
 *    `unavailable`, and the other keys still answer (rules out "one missing
 *    card fails the board");
 *  - the single-key form is unchanged (rules out breaking every frame that
 *    reads one record);
 *  - the single and the list form together, or more than
 *    CELL_BRIDGE_BATCH_MAX keys, is the frame's error (rules out "a long list
 *    is cut short").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { CELL_BRIDGE_BATCH_MAX } from "@synap-core/types/cell-bridge";

const h = vi.hoisted(() => ({
  get: [] as string[],
  runs: [] as string[],
  relations: [] as string[],
}));

const notFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "not there" });

vi.mock("../../routers/entities.js", () => ({
  entitiesRouter: {
    createCaller: () => ({
      get: async ({ id }: { id: string }) => {
        h.get.push(id);
        if (id === "missing") throw notFound();
        if (id === "broken") throw new Error("database is down");
        return { entity: { id, title: `Card ${id}` } };
      },
    }),
  },
}));
vi.mock("../../routers/automations.js", () => ({
  automationsRouter: {
    createCaller: () => ({
      listRuns: async ({ automationId }: { automationId: string }) => {
        h.runs.push(automationId);
        if (automationId === "missing") throw notFound();
        return {
          runs: [{ id: `run-${automationId}`, status: "failed", payload: "x" }],
        };
      },
    }),
  },
}));
vi.mock("../../routers/relations.js", () => ({
  relationsRouter: {
    createCaller: () => ({
      get: async ({ entityId }: { entityId: string }) => {
        h.relations.push(entityId);
        return { relations: [{ sourceId: entityId }] };
      },
    }),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const CTX = { userId: "person-1" } as unknown as Context;
const WS = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  h.get = [];
  h.runs = [];
  h.relations = [];
});

describe("entities.get with ids", () => {
  it("answers every card in one read, each its own outcome, in the order asked", async () => {
    const answer = await runFrameReadOp(
      CTX,
      "entities.get",
      { ids: "a,missing,broken,b" },
      WS
    );
    expect(answer).toEqual({
      items: [
        {
          key: "a",
          status: "ok",
          answer: { entity: { id: "a", title: "Card a" } },
        },
        { key: "missing", status: "not_found" },
        expect.objectContaining({ key: "broken", status: "unavailable" }),
        {
          key: "b",
          status: "ok",
          answer: { entity: { id: "b", title: "Card b" } },
        },
      ],
    });
    expect([...h.get].sort()).toEqual(["a", "b", "broken", "missing"]);
  });

  it("the single-id read is unchanged", async () => {
    expect(await runFrameReadOp(CTX, "entities.get", { id: "a" }, WS)).toEqual({
      entity: { id: "a", title: "Card a" },
    });
  });

  it("id and ids together, or too many ids, is the frame's error", async () => {
    await expect(
      runFrameReadOp(CTX, "entities.get", { id: "a", ids: "a,b" }, WS)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const many = Array.from(
      { length: CELL_BRIDGE_BATCH_MAX + 1 },
      (_, i) => `e${i}`
    ).join(",");
    await expect(
      runFrameReadOp(CTX, "entities.get", { ids: many }, WS)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.get).toEqual([]);
  });
});

describe("automations.runs with automationIds", () => {
  it("answers every automation's runs in one read, through the runs allowlist", async () => {
    const answer = (await runFrameReadOp(
      CTX,
      "automations.runs",
      { automationIds: "x,missing", limit: 5 },
      WS
    )) as { items: Array<Record<string, unknown>> };
    expect(answer.items).toHaveLength(2);
    expect(answer.items[0]).toMatchObject({
      key: "x",
      status: "ok",
      answer: { runs: [{ id: "run-x", status: "failed" }] },
    });
    // The allowlist still holds: a run's payload never reaches the frame.
    expect(JSON.stringify(answer.items[0])).not.toContain("payload");
    expect(answer.items[1]).toEqual({ key: "missing", status: "not_found" });
    expect(h.runs.sort()).toEqual(["missing", "x"]);
  });

  it("the single-automation read is unchanged", async () => {
    expect(
      await runFrameReadOp(CTX, "automations.runs", { automationId: "x" }, WS)
    ).toMatchObject({ runs: [{ id: "run-x" }] });
  });
});

describe("graph.of with ids", () => {
  it("answers every entity's neighbours in one read", async () => {
    const answer = (await runFrameReadOp(
      CTX,
      "graph.of",
      { ids: "n1,n2,n3" },
      WS
    )) as { items: Array<{ key: string; status: string }> };
    expect(answer.items.map((i) => [i.key, i.status])).toEqual([
      ["n1", "ok"],
      ["n2", "ok"],
      ["n3", "ok"],
    ]);
    expect(h.relations.sort()).toEqual(["n1", "n2", "n3"]);
  });
});

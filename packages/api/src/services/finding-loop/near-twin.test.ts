/**
 * The near-twin read (founder decision a74280cf), on a stub db: pgvector does
 * not run in PGlite, so the vector SQL itself is exercised by the pod; what is
 * pinned here is everything around it.
 *
 * Rows that rule out a wrong rule:
 *  - a kind with no near-twin policy asks nothing (no embedding is spent);
 *  - a provider that is DOWN, or a failed read, is `unchecked`, never "no twin";
 *  - from `refuseAt` a twin, from `adviseAt` a possible twin, below it nothing;
 *  - only a twin in an open or active status is refusable (a fixed one is advice);
 *  - a twin the caller declared distinct is never refused onto;
 *  - the threshold comes from the ONE policy map.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  embed: { embedding: [0.1, 0.2] as number[] | null, degraded: false },
  embedCalls: [] as string[],
}));

vi.mock("../retrieval/hybrid-recall.js", () => ({
  embedQuery: async (text: string) => {
    h.embedCalls.push(text);
    return h.embed;
  },
}));

import {
  findNearTwins,
  nearTwinBody,
  nearTwinText,
  refusingTwins,
  type NearTwin,
} from "./near-twin.js";
import { FINDING_LOOP_POLICY, nearTwinPolicyFor } from "./policy.js";

/** `select().from().innerJoin().where().orderBy().limit()` answering `rows`. */
function stubDb(rows: unknown[] | Error) {
  const limit =
    rows instanceof Error
      ? vi.fn().mockRejectedValue(rows)
      : vi.fn().mockResolvedValue(rows);
  const orderBy = vi.fn().mockReturnValue({ limit });
  const where = vi.fn().mockReturnValue({ orderBy });
  const innerJoin = vi.fn().mockReturnValue({ where });
  const from = vi.fn().mockReturnValue({ innerJoin });
  const select = vi.fn().mockReturnValue({ from });
  return { db: { select } as never, select, limit };
}

beforeEach(() => {
  h.embed = { embedding: [0.1, 0.2], degraded: false };
  h.embedCalls = [];
});

describe("the policy", () => {
  it("is one map: finding only, today", () => {
    expect(Object.keys(FINDING_LOOP_POLICY)).toEqual(["finding"]);
    expect(nearTwinPolicyFor("finding")).toBe(
      FINDING_LOOP_POLICY.finding!.nearTwin
    );
    expect(nearTwinPolicyFor("task")).toBeNull();
    expect(nearTwinPolicyFor("constructor")).toBeNull();
  });
});

describe("findNearTwins", () => {
  it("asks nothing for a kind with no policy", async () => {
    const { db, select } = stubDb([]);
    expect(await findNearTwins(db, { kind: "task", title: "x" })).toBeNull();
    expect(select).not.toHaveBeenCalled();
    expect(h.embedCalls).toEqual([]);
  });

  it("embeds the title then the start of the body", async () => {
    const { db } = stubDb([]);
    const body = "b".repeat(2000);
    await findNearTwins(db, { kind: "finding", title: " T ", body });
    const chars = FINDING_LOOP_POLICY.finding!.nearTwin.bodyChars;
    expect(h.embedCalls).toEqual([`T\n${"b".repeat(chars)}`]);
  });

  it("a provider that is down is unchecked, never no-twin", async () => {
    h.embed = { embedding: null, degraded: true };
    const { db, select } = stubDb([]);
    expect(await findNearTwins(db, { kind: "finding", title: "x" })).toEqual({
      status: "unchecked",
      reason: "embedding_unavailable",
    });
    expect(select).not.toHaveBeenCalled();
  });

  it("a failed read is unchecked", async () => {
    const { db } = stubDb(new Error("boom"));
    expect(await findNearTwins(db, { kind: "finding", title: "x" })).toEqual({
      status: "unchecked",
      reason: "read_failed",
    });
  });

  it("bands by the policy, refusable only for an open or active twin; similarity is 1 - distance", async () => {
    const { refuseAt, adviseAt } = FINDING_LOOP_POLICY.finding!.nearTwin;
    const { db } = stubDb([
      {
        id: "f-open",
        title: "Open one",
        kind: "finding",
        status: "open",
        statusCategory: "open",
        evidence: "e1",
        distance: 0.05,
      },
      {
        id: "f-fixing",
        title: "Fixing one",
        kind: "finding",
        status: "fixing",
        statusCategory: "active",
        evidence: null,
        distance: "0.0712",
      },
      {
        id: "f-fixed",
        title: "Fixed one",
        kind: "finding",
        status: "fixed",
        statusCategory: "done",
        evidence: null,
        distance: 0.1,
      },
      {
        id: "f-at-refuse",
        title: "Exactly at refuseAt",
        kind: "finding",
        status: "open",
        statusCategory: "open",
        evidence: null,
        distance: 1 - refuseAt,
      },
      {
        id: "f-possible",
        title: "Possibly the same",
        kind: "finding",
        status: "open",
        statusCategory: "open",
        evidence: null,
        distance: 1 - adviseAt,
      },
      {
        id: "f-logged-only",
        title: "Below the advice band",
        kind: "finding",
        status: "open",
        statusCategory: "open",
        evidence: null,
        distance: 1 - adviseAt + 0.01,
      },
    ]);
    const answer = await findNearTwins(db, { kind: "finding", title: "x" });
    expect(answer).toEqual({
      status: "checked",
      twins: [
        expect.objectContaining({
          id: "f-open",
          similarity: 0.95,
          band: "twin",
          refusable: true,
          evidence: "e1",
        }),
        expect.objectContaining({
          id: "f-fixing",
          similarity: 0.929,
          band: "twin",
          refusable: true,
        }),
        expect.objectContaining({
          id: "f-fixed",
          similarity: 0.9,
          band: "twin",
          refusable: false,
        }),
        expect.objectContaining({
          id: "f-at-refuse",
          band: "twin",
          refusable: true,
        }),
        expect.objectContaining({
          id: "f-possible",
          band: "possible",
          refusable: false,
        }),
      ],
    });
  });
});

describe("refusingTwins", () => {
  const twin = (id: string, refusable: boolean): NearTwin => ({
    id,
    title: null,
    kind: "finding",
    status: refusable ? "open" : "fixed",
    statusCategory: refusable ? "open" : "done",
    similarity: 0.9,
    band: "twin",
    refusable,
    evidence: null,
  });
  it("drops a fixed twin and a twin declared distinct (any case)", () => {
    const twins = [twin("AAA", true), twin("bbb", true), twin("ccc", false)];
    expect(refusingTwins(twins, ["aaa"]).map((t) => t.id)).toEqual(["bbb"]);
    expect(refusingTwins(twins, undefined).map((t) => t.id)).toEqual([
      "AAA",
      "bbb",
    ]);
  });
});

describe("nearTwinText / nearTwinBody", () => {
  it("reads the description first, then summary, description, evidence properties", () => {
    expect(
      nearTwinBody({ description: " d ", properties: { summary: "s" } })
    ).toBe("d");
    expect(nearTwinBody({ properties: { summary: "s", evidence: "e" } })).toBe(
      "s"
    );
    expect(nearTwinBody({ properties: { evidence: "e" } })).toBe("e");
    expect(
      nearTwinText(FINDING_LOOP_POLICY.finding!.nearTwin, { title: "t" })
    ).toBe("t");
  });
});

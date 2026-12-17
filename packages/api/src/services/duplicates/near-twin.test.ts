/**
 * The near-twin read (founder decision a74280cf), on a stub db: pgvector does
 * not run in PGlite, so the vector SQL itself is exercised by the pod; what is
 * pinned here is everything around it. The kind's posture is the stubbed
 * `getEffectiveAiPosture` answer: CONFIGURATION, never a kind named in code.
 *
 * Rows that rule out a wrong rule:
 *  - a kind that declares no posture asks nothing (no embedding is spent);
 *  - a posture that cannot be read, a provider that is DOWN, or a failed read
 *    is `unchecked`, never "no twin";
 *  - from the posture's `refuseAt` a twin, from `adviseAt` a possible twin,
 *    below it nothing; the bounds are the posture's, not constants;
 *  - only a twin in a `refuseOntoCategories` status is refusable;
 *  - a twin the caller declared distinct is never refused onto.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  embed: { embedding: [0.1, 0.2] as number[] | null, degraded: false },
  embedCalls: [] as string[],
  posture: {} as unknown,
  postureThrows: false,
}));

vi.mock("../retrieval/hybrid-recall.js", () => ({
  embedQuery: async (text: string) => {
    h.embedCalls.push(text);
    return h.embed;
  },
}));
vi.mock("../../utils/workspace-membership.js", () => ({
  resolveFacetVisibilityScope: async (userId: string) => ({ userId }),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { sql } = await import("drizzle-orm");
  return {
    ...actual,
    profileSlugScopeCondition: async () => sql`true`,
    listableEntityWhere: () => sql`true`,
    ProfileResolutionService: class {
      async getEffectiveAiPosture() {
        if (h.postureThrows) throw new Error("profiles down");
        return h.posture;
      }
    },
  };
});

import { sql } from "drizzle-orm";
import {
  classifyNearTwins,
  findNearTwins,
  nearTwinBody,
  nearTwinText,
  refusingTwins,
  type NearTwin,
} from "./near-twin.js";

const POSTURE = {
  nearTwin: {
    refuseAt: 0.75,
    adviseAt: 0.7,
    logFrom: 0.65,
    refuseOntoCategories: ["open", "active"],
    bodyChars: 500,
    appendTo: { property: "evidence", maxChars: 2000 },
  },
};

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
  return { db: { select } as never, select };
}

const ask = (db: never, over: Record<string, unknown> = {}) =>
  findNearTwins(db, {
    userId: "u1",
    kind: "any-kind",
    title: "x",
    recordScope: sql`true`,
    ...over,
  });

beforeEach(() => {
  h.embed = { embedding: [0.1, 0.2], degraded: false };
  h.embedCalls = [];
  h.posture = POSTURE;
  h.postureThrows = false;
});

describe("findNearTwins", () => {
  it("asks nothing for a kind that declares no posture", async () => {
    h.posture = { explainWhy: true };
    const { db, select } = stubDb([]);
    expect(await ask(db)).toBeNull();
    expect(select).not.toHaveBeenCalled();
    expect(h.embedCalls).toEqual([]);
  });

  it("a posture it cannot read is unchecked, never no-twin", async () => {
    h.postureThrows = true;
    const { db, select } = stubDb([]);
    expect(await ask(db)).toEqual({
      status: "unchecked",
      reason: "posture_unreadable",
    });
    expect(select).not.toHaveBeenCalled();
  });

  it("embeds the title then the start of the body, cut at the posture's bodyChars", async () => {
    h.posture = { nearTwin: { ...POSTURE.nearTwin, bodyChars: 12 } };
    const { db } = stubDb([]);
    await ask(db, { title: " T ", body: "b".repeat(50) });
    expect(h.embedCalls).toEqual([`T\n${"b".repeat(12)}`]);
  });

  it("a provider that is down is unchecked, never no-twin", async () => {
    h.embed = { embedding: null, degraded: true };
    const { db, select } = stubDb([]);
    expect(await ask(db)).toEqual({
      status: "unchecked",
      reason: "embedding_unavailable",
    });
    expect(select).not.toHaveBeenCalled();
  });

  it("a failed read is unchecked", async () => {
    const { db } = stubDb(new Error("boom"));
    expect(await ask(db)).toEqual({
      status: "unchecked",
      reason: "read_failed",
    });
  });

  it("bands by the posture; refusable only in its categories; carries the appendTo value", async () => {
    const row = (id: string, category: string, distance: number | string) => ({
      id,
      title: `T ${id}`,
      kind: "any-kind",
      status: category,
      statusCategory: category,
      appendValue: id === "open-1" ? "e1" : null,
      distance,
    });
    const { db } = stubDb([
      row("open-1", "open", 0.05),
      row("active-1", "active", "0.0712"),
      row("done-1", "done", 0.1),
      row("at-refuse", "open", 1 - 0.75),
      row("at-advise", "open", 1 - 0.7),
      row("logged-only", "open", 1 - 0.7 + 0.01),
    ]);
    const answer = await ask(db);
    expect(answer?.status).toBe("checked");
    const twins = answer?.status === "checked" ? answer.twins : [];
    expect(
      twins.map((t) => [t.id, t.similarity, t.band, t.refusable, t.appendValue])
    ).toEqual([
      ["open-1", 0.95, "twin", true, "e1"],
      ["active-1", 0.929, "twin", true, null],
      ["done-1", 0.9, "twin", false, null],
      ["at-refuse", 0.75, "twin", true, null],
      ["at-advise", 0.7, "possible", false, null],
    ]);
  });
});

describe("classifyNearTwins", () => {
  it("reads the bounds from the posture it is given, not from constants", () => {
    const strict = {
      refuseAt: 0.9,
      adviseAt: 0.85,
      logFrom: 0.8,
      refuseOntoCategories: ["open"],
      bodyChars: 500,
    };
    const rows = [
      {
        id: "a",
        title: null,
        kind: "k",
        status: "open",
        statusCategory: "open",
        appendValue: null,
        similarity: 0.88,
      },
      {
        id: "b",
        title: null,
        kind: "k",
        status: "doing",
        statusCategory: "active",
        appendValue: null,
        similarity: 0.95,
      },
    ];
    expect(
      classifyNearTwins(strict, rows).map((t) => [t.id, t.band, t.refusable])
    ).toEqual([
      ["a", "possible", false],
      ["b", "twin", false],
    ]);
  });
});

describe("refusingTwins", () => {
  const twin = (id: string, refusable: boolean): NearTwin => ({
    id,
    title: null,
    kind: "any-kind",
    status: refusable ? "open" : "fixed",
    statusCategory: refusable ? "open" : "done",
    similarity: 0.9,
    band: "twin",
    refusable,
    appendValue: null,
  });
  it("drops a non-refusable twin and a twin declared distinct (any case)", () => {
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
    expect(nearTwinText({ bodyChars: 500 }, { title: "t" })).toBe("t");
  });
});

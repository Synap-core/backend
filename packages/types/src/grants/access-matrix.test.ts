import { describe, expect, it } from "vitest";
import {
  ACCESS_AREAS,
  levelAbove,
  type AccessAreaId,
  type AccessSource,
  type AreaLevel,
} from "./access-areas.js";
import {
  accessMatrix,
  holderInSpace,
  placeReachInSpace,
  whoCan,
  whoCanArea,
  withinSpace,
  type AccessMatrixHolder,
} from "./access-matrix.js";
import { resolveHolderAccess } from "./holder.js";
import type { Place } from "./reach.js";

const MAC: AccessSource = { kind: "computer", id: "mac", name: "Mac" };
const KEY: AccessSource = { kind: "key", id: "k", name: "devbox worker" };

/** A holder at these levels (every other area None). */
function holder(
  kind: AccessMatrixHolder["kind"],
  id: string,
  levels: Partial<Record<AccessAreaId, AreaLevel>>,
  extra: Partial<AccessMatrixHolder> = {},
  partial: AccessAreaId[] = []
): AccessMatrixHolder {
  return {
    kind,
    id,
    name: extra.name ?? id,
    state: "limited",
    areas: ACCESS_AREAS.map((a) => ({
      area: a.id,
      level: levels[a.id] ?? "none",
      partial: partial.includes(a.id),
      places: levels[a.id] ? [{ kind: "unbounded" as const }] : [],
      source: levels[a.id] ? KEY : null,
      clippedBy: null,
    })),
    ...extra,
  };
}

describe("accessMatrix", () => {
  it("groups in order, nests a hosted agent under its computer, and omits an empty kind", () => {
    const m = accessMatrix([
      holder("member", "antoine", { records: "full" }),
      holder(
        "agent",
        "claude-code",
        { records: "change" },
        { computerId: "mac" }
      ),
      holder("computer", "mac", { records: "change" }, { name: "Mac" }),
      holder("computer", "devbox", { records: "change" }),
      holder("agent", "codex", { work: "see" }),
      holder("app", "brand", { content: "change" }),
    ]);
    expect(m.areas).toEqual(ACCESS_AREAS.map((a) => a.id));
    expect(m.groups.map((g) => [g.kind, g.count])).toEqual([
      ["computer", 2],
      ["agent", 1],
      ["app", 1],
      ["member", 1],
    ]);
    const computers = m.groups[0]!.rows;
    expect(computers.map((r) => [r.holder.id, r.depth, r.parentId])).toEqual([
      ["devbox", 0, null],
      ["mac", 0, null],
      ["claude-code", 1, "mac"],
    ]);
    // The loose agent stays in the agents' group.
    expect(m.groups[1]!.rows.map((r) => r.holder.id)).toEqual(["codex"]);
  });

  it("an agent whose computer is not listed stays in the agents' group", () => {
    const m = accessMatrix([
      holder(
        "agent",
        "claude-code",
        { records: "see" },
        { computerId: "gone" }
      ),
    ]);
    expect(m.groups.map((g) => g.kind)).toEqual(["agent"]);
    expect(m.groups[0]!.rows[0]!.depth).toBe(0);
  });

  it("a cell IS the holder's area; an area the reading lacks is unread, never None", () => {
    const h = holder("key", "k1", { records: "see" });
    const thin = { ...h, areas: h.areas.filter((a) => a.area !== "secrets") };
    const m = accessMatrix([thin]);
    const cells = m.groups[0]!.rows[0]!.cells;
    expect(cells.records).toMatchObject({ level: "see", source: KEY });
    expect(cells.secrets).toEqual({ area: "secrets", unread: true });
  });

  it("nothing at all: no group", () => {
    expect(accessMatrix([]).groups).toEqual([]);
  });

  it("reads a real holder reading (resolveHolderAccess) cell for cell", () => {
    const access = resolveHolderAccess({
      kind: "agent",
      id: "a1",
      name: "claude-code",
      limits: { source: "capabilities", capabilities: ["entity.create"] },
      ceiling: { source: MAC, grants: [{ permissions: ["entity.read"] }] },
    });
    const m = accessMatrix([
      {
        kind: "agent",
        id: "a1",
        name: "claude-code",
        state: access.state,
        areas: access.areas,
      },
    ]);
    const cells = m.groups[0]!.rows[0]!.cells;
    expect(cells.records).toMatchObject({ level: "see" });
    expect(cells.records).toMatchObject({
      clippedBy: { source: MAC, wanted: "change" },
    });
  });
});

describe("whoCan", () => {
  const holders = [
    holder("member", "antoine", { work: "full", records: "full" }),
    holder("agent", "claude-code", { records: "change" }),
    holder("app", "brand", { records: "change" }, {}, ["records"]),
    holder("key", "reader", { records: "see" }),
    holder("computer", "old", { records: "full" }, { state: "ended" }),
  ];

  it("lists who reaches the level, widest first, whole areas before partial ones", () => {
    const rows = whoCan(holders, { level: "change", area: "records" });
    expect(rows.map((r) => [r.holder.id, r.level, r.partial])).toEqual([
      ["antoine", "full", false],
      ["claude-code", "change", false],
      ["brand", "change", true],
    ]);
  });

  it("an ended holder never can; a lower level is left out", () => {
    const ids = whoCan(holders, { level: "see", area: "records" }).map(
      (r) => r.holder.id
    );
    expect(ids).toContain("reader");
    expect(ids).not.toContain("old");
  });

  it("a subject or a kind asks its area", () => {
    expect(whoCanArea({ level: "change", subject: "entity.task" })).toBe(
      "records"
    );
    expect(whoCanArea({ level: "see", subject: "document" })).toBe("content");
    expect(
      whoCan(holders, { level: "change", subject: "entity.task" }).map(
        (r) => r.holder.id
      )
    ).toEqual(["antoine", "claude-code", "brand"]);
  });

  it("a subject no area names: nobody", () => {
    expect(whoCanArea({ level: "see", subject: "nope" })).toBeNull();
    expect(whoCan(holders, { level: "see", subject: "nope" })).toEqual([]);
  });
});

describe("one space (the Space chip)", () => {
  const BUILDER = { kind: "spaces" as const, ids: ["builder"] as [string] };
  const BRAND = { kind: "spaces" as const, ids: ["brand"] as [string] };
  const PROJECT = { kind: "projects" as const, ids: ["launch"] as [string] };
  const ANYWHERE = { kind: "unbounded" as const };

  /** A holder whose Records holds at these levels in these places. */
  function placed(
    id: string,
    records: { place: Place; level: AreaLevel; partial?: boolean }[],
    extra: Partial<AccessMatrixHolder> = {}
  ): AccessMatrixHolder {
    const base = holder("key", id, {}, extra);
    const top = records.reduce<AreaLevel>(
      (lo, r) => (levelAbove(r.level, lo) ? r.level : lo),
      "none"
    );
    return {
      ...base,
      areas: base.areas.map((a) =>
        a.area === "records"
          ? {
              ...a,
              level: top,
              places: records.map((r) => r.place),
              placeLevels: records.map((r) => ({
                place: r.place,
                level: r.level,
                partial: r.partial ?? false,
              })),
              source: top === "none" ? null : KEY,
            }
          : a
      ),
    };
  }

  it("a place reaches a space: everywhere all, its own spaces all, a project only some", () => {
    expect(placeReachInSpace(ANYWHERE, "builder")).toBe("all");
    expect(placeReachInSpace({ kind: "pod" }, "builder")).toBe("all");
    expect(placeReachInSpace(BUILDER, "builder")).toBe("all");
    expect(placeReachInSpace(BUILDER, "brand")).toBe("none");
    expect(placeReachInSpace(PROJECT, "brand")).toBe("some");
  });

  it("a cell reads its level in the space: Change in Builder, See elsewhere", () => {
    const h = placed("lea", [
      { place: BUILDER, level: "change" },
      { place: ANYWHERE, level: "see" },
    ]);
    const records = (s: string) =>
      holderInSpace(h, s)!.areas.find((a) => a.area === "records")!;
    expect(records("builder")).toMatchObject({
      level: "change",
      partial: false,
      places: [BUILDER, ANYWHERE],
      source: KEY,
    });
    expect(records("brand")).toMatchObject({
      level: "see",
      partial: false,
      places: [ANYWHERE],
    });
  });

  it("keeps only the holders that reach the space; everywhere reaches every space", () => {
    const pod = [
      placed("builder-only", [{ place: BUILDER, level: "change" }]),
      placed("brand-only", [{ place: BRAND, level: "see" }]),
      placed("everywhere", [{ place: ANYWHERE, level: "see" }]),
      placed("nothing", []),
      placed("ended", [{ place: ANYWHERE, level: "see" }], { state: "ended" }),
    ];
    expect(withinSpace(pod, "builder").map((h) => h.id)).toEqual([
      "builder-only",
      "everywhere",
    ]);
    expect(withinSpace(pod, "brand").map((h) => h.id)).toEqual([
      "brand-only",
      "everywhere",
    ]);
    // No space: everyone, as read.
    expect(withinSpace(pod, null)).toEqual(pod);
  });

  it("a project reaches every space but only some of it", () => {
    const h = placed("launch-key", [{ place: PROJECT, level: "change" }]);
    const records = holderInSpace(h, "brand")!.areas.find(
      (a) => a.area === "records"
    )!;
    expect(records).toMatchObject({ level: "change", partial: true });
  });

  it("partial unless a place at the top level holds all of the space and area", () => {
    const h = placed("mixed", [
      { place: PROJECT, level: "change" },
      { place: BUILDER, level: "change", partial: true },
      { place: ANYWHERE, level: "see" },
    ]);
    const inBuilder = holderInSpace(h, "builder")!.areas.find(
      (a) => a.area === "records"
    )!;
    expect(inBuilder).toMatchObject({ level: "change", partial: true });
    const whole = placed("whole", [
      { place: PROJECT, level: "change" },
      { place: BUILDER, level: "change" },
    ]);
    expect(
      holderInSpace(whole, "builder")!.areas.find((a) => a.area === "records")
    ).toMatchObject({ level: "change", partial: false });
  });

  it("an area the pod could not read keeps its holder (never a quiet no)", () => {
    const base = placed("half-read", [{ place: BRAND, level: "see" }]);
    const unread = {
      ...base,
      areas: base.areas.filter((a) => a.area !== "secrets"),
    };
    const kept = holderInSpace(unread, "builder");
    expect(kept).not.toBeNull();
    expect(
      accessMatrix([unread], { spaceId: "builder" }).groups[0]!.rows[0]!.cells
        .secrets
    ).toEqual({ area: "secrets", unread: true });
  });

  it("a reading without per-place levels reads each place at the area's level", () => {
    const h = holder("key", "old-reading", { records: "change" });
    const records = holderInSpace(h, "brand")!.areas.find(
      (a) => a.area === "records"
    )!;
    expect(records).toMatchObject({ level: "change", partial: false });
  });

  it("a ceiling stays named while it holds the area below its own in the space", () => {
    const base = placed("claude-code", [{ place: BUILDER, level: "see" }]);
    const clipped: AccessMatrixHolder = {
      ...base,
      areas: base.areas.map((a) =>
        a.area === "records"
          ? { ...a, source: MAC, clippedBy: { source: MAC, wanted: "change" } }
          : a
      ),
    };
    const inBuilder = holderInSpace(clipped, "builder")!.areas.find(
      (a) => a.area === "records"
    )!;
    expect(inBuilder).toMatchObject({
      level: "see",
      source: MAC,
      clippedBy: { source: MAC, wanted: "change" },
    });
  });

  it("the matrix and Who can… read the same space", () => {
    const pod = [
      placed("lea", [
        { place: BUILDER, level: "change" },
        { place: ANYWHERE, level: "see" },
      ]),
      placed("brand-site", [{ place: BRAND, level: "change" }]),
    ];
    const m = accessMatrix(pod, { spaceId: "brand" });
    expect(
      m.groups[0]!.rows.map((r) => [
        r.holder.id,
        (r.cells.records as { level: AreaLevel }).level,
      ])
    ).toEqual([
      ["brand-site", "change"],
      ["lea", "see"],
    ]);
    expect(
      whoCan(
        pod,
        { level: "change", area: "records" },
        { spaceId: "brand" }
      ).map((r) => r.holder.id)
    ).toEqual(["brand-site"]);
    expect(
      whoCan(pod, { level: "change", area: "records" }).map((r) => r.holder.id)
    ).toEqual(["brand-site", "lea"]);
  });
});

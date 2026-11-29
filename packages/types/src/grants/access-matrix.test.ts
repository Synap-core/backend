import { describe, expect, it } from "vitest";
import {
  ACCESS_AREAS,
  type AccessAreaId,
  type AccessSource,
  type AreaLevel,
} from "./access-areas.js";
import {
  accessMatrix,
  whoCan,
  whoCanArea,
  type AccessMatrixHolder,
} from "./access-matrix.js";
import { resolveHolderAccess } from "./holder.js";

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

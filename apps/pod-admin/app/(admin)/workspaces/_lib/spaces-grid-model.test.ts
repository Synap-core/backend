import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import {
  ACTIVE_WINDOW_MS,
  filterSpaces,
  sortSpaces,
  spaceCounts,
  spaceFilterOf,
  spaceFilterValues,
  spaceLinks,
  type SpaceOverviewLike,
} from "./spaces-grid-model";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function space(
  id: string,
  over: Partial<SpaceOverviewLike> = {}
): SpaceOverviewLike {
  return {
    id,
    name: id,
    description: null,
    intentLabel: null,
    identity: {},
    systemSlug: null,
    archivedAt: null,
    memberCount: 1,
    entityCount: 1,
    kindCount: 1,
    lastActivityAt: null,
    linkedProjects: [],
    readsFrom: [],
    feeds: [],
    ...over,
  };
}

// The wire shape of `workspaces.adminOverview` (services/workspace-admin-overview.ts).
const SALES = space("sales", {
  name: "Sales",
  entityCount: 40,
  lastActivityAt: new Date(NOW - DAY).toISOString(),
  linkedProjects: [{ id: "p-launch", name: "Launch", colorSlot: 7 }],
  readsFrom: ["brand", "gone"],
  identity: { colorSlot: 5 },
});
const BRAND = space("brand", {
  name: "Brand",
  entityCount: 12,
  // Active 6 days and 23 hours ago: inside the week.
  lastActivityAt: new Date(NOW - ACTIVE_WINDOW_MS + 60_000).toISOString(),
  feeds: ["sales"],
  identity: { colorSlot: 2 },
});
const BARE = space("bare", {
  name: "Bare",
  entityCount: 0,
  // Last touched 8 days ago: not active this week.
  lastActivityAt: new Date(NOW - 8 * DAY).toISOString(),
});
const OLD = space("old", {
  name: "Old",
  entityCount: 0,
  archivedAt: "2026-11-01T00:00:00Z",
  linkedProjects: [{ id: "p-x", name: "X", colorSlot: null }],
});
const ALL = [BARE, OLD, BRAND, SALES];

describe("the Spaces grid filter", () => {
  it("shows every space but the archived ones under All", () => {
    expect(filterSpaces(ALL, null, NOW).map((s) => s.id)).toEqual([
      "bare",
      "brand",
      "sales",
    ]);
  });

  it("keeps each value to the spaces that carry it, archived ones only under Archived", () => {
    const ids = (f: Parameters<typeof filterSpaces>[1]) =>
      filterSpaces(ALL, f, NOW).map((s) => s.id);
    expect(ids("active")).toEqual(["brand", "sales"]);
    // OLD is in a project too, but archived: not in "In a project".
    expect(ids("inProject")).toEqual(["sales"]);
    expect(ids("empty")).toEqual(["bare"]);
    expect(ids("archived")).toEqual(["old"]);
  });

  it("counts each value, and offers only the values some space has", () => {
    const counts = spaceCounts(ALL, NOW);
    expect(counts).toEqual({
      all: 3,
      active: 2,
      inProject: 1,
      empty: 1,
      archived: 1,
    });
    expect(spaceFilterValues(spaceCounts([SALES], NOW))).toEqual([
      "active",
      "inProject",
    ]);
  });

  it("reads the filter from the URL, ignoring anything else", () => {
    expect(spaceFilterOf("empty")).toBe("empty");
    expect(spaceFilterOf("nonsense")).toBeNull();
    expect(spaceFilterOf(null)).toBeNull();
  });

  it("puts the fullest spaces first", () => {
    expect(sortSpaces(filterSpaces(ALL, null, NOW)).map((s) => s.id)).toEqual([
      "sales",
      "brand",
      "bare",
    ]);
  });
});

describe("what a space card is linked to", () => {
  const byId = new Map(ALL.map((s) => [s.id, s]));

  it("lists the projects using it, then the spaces it reads and feeds, each in its colour", () => {
    expect(spaceLinks(SALES, byId)).toEqual([
      {
        kind: "project",
        id: "p-launch",
        name: "Launch",
        color: "var(--synap-identity-7)",
      },
      // "gone" is not on the pod any more: left out, never a raw id.
      {
        kind: "reads",
        id: "brand",
        name: "Brand",
        color: "var(--synap-identity-2)",
      },
    ]);
    expect(spaceLinks(BRAND, byId)).toEqual([
      {
        kind: "feeds",
        id: "sales",
        name: "Sales",
        color: "var(--synap-identity-5)",
      },
    ]);
    expect(spaceLinks(BARE, byId)).toEqual([]);
  });
});

describe("the Spaces grid's words", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
});

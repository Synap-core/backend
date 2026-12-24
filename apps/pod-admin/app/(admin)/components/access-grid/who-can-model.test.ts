import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ACCESS_AREAS,
  type AccessAreaId,
  type AccessMatrixHolder,
  type AccessSource,
  type AreaLevel,
} from "@synap-core/types/grants";
import { createT } from "@synap-core/types/i18n";
import { en, fr, WHO_CAN_CATALOGS } from "./copy";
import {
  FOLDED_AT_START,
  cellView,
  gridRows,
  groupByOf,
  kindWord,
  holderHref,
  readQuestion,
  roleGroups,
  roleOnlyRows,
  roleRows,
  shownHolders,
  spaceOf,
  spaceOptions,
  toggleFolded,
  typeOf,
  typeOptions,
  whoCanRows,
  type HolderRole,
  type RoledHolder,
} from "./who-can-model";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { builtInRoles, roleLevels } from "../../../_lib/access/roles";

const t = createT("en", WHO_CAN_CATALOGS);
const KEY: AccessSource = { kind: "key", id: "k", name: "devbox worker" };
const MAC: AccessSource = { kind: "computer", id: "mac", name: "Mac" };
const word = (a: AccessAreaId) => a;

function holder(
  kind: AccessMatrixHolder["kind"],
  id: string,
  levels: Partial<Record<AccessAreaId, AreaLevel>>,
  extra: Partial<AccessMatrixHolder> = {}
): AccessMatrixHolder {
  return {
    kind,
    id,
    name: id,
    state: "limited",
    areas: ACCESS_AREAS.map((a) => ({
      area: a.id,
      level: levels[a.id] ?? "none",
      partial: false,
      places: levels[a.id] ? [{ kind: "unbounded" as const }] : [],
      source: levels[a.id] ? KEY : null,
      clippedBy: null,
    })),
    ...extra,
  };
}

const POD = [
  holder("computer", "mac", { records: "change" }),
  holder("agent", "claude-code", { records: "change" }, { computerId: "mac" }),
  holder("device", "mac-device", { records: "change" }, { computerId: "mac" }),
  holder("device", "phone", {}),
  holder("key", "cli", { content: "see" }),
  holder("member", "antoine", { records: "full", work: "full" }),
];

describe("the catalogs", () => {
  it("French holds every English key", () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
  });
});

describe("the grid's rows", () => {
  it("one group per type, a hosted agent under its computer, Keys and Members folded", () => {
    const rows = gridRows(t, shownHolders(POD, null), new Set(FOLDED_AT_START));
    expect(rows.map((r) => [r.key, r.level])).toEqual([
      ["group:computer", 1],
      ["computer:mac", 2],
      ["agent:claude-code", 3],
      ["group:device", 1],
      ["device:phone", 2],
      ["group:key", 1],
      ["group:member", 1],
    ]);
    expect(rows[0]).toMatchObject({ label: "Computers", count: 1 });
  });

  it("All folds a device into its listed computer; the Devices type shows every device", () => {
    expect(shownHolders(POD, null).map((h) => h.id)).not.toContain(
      "mac-device"
    );
    expect(shownHolders(POD, "device").map((h) => h.id)).toEqual([
      "mac-device",
      "phone",
    ]);
  });

  it("a group toggles", () => {
    const open = toggleFolded(new Set(FOLDED_AT_START), "key");
    expect(open.has("key")).toBe(false);
    expect(toggleFolded(open, "key").has("key")).toBe(true);
  });
});

describe("the Type chip", () => {
  it("offers only the types the pod has, with their counts", () => {
    expect(typeOptions(t, POD).map((o) => [o.id, o.count])).toEqual([
      ["computer", 1],
      ["agent", 1],
      ["device", 2],
      ["key", 1],
      ["member", 1],
    ]);
    expect(typeOf("app")).toBe("app");
    expect(typeOf("nope")).toBeNull();
  });

  it("counts within the chosen space, and keeps a type the space empties", () => {
    const inBuilder = shownHolders(SPACED, null, "builder");
    expect(
      typeOptions(t, SPACED, inBuilder).map((o) => [o.id, o.count])
    ).toEqual([
      ["key", 2],
      ["member", 0],
    ]);
  });
});

const BUILDER = { kind: "spaces" as const, ids: ["builder"] as [string] };
const BRAND = { kind: "spaces" as const, ids: ["brand"] as [string] };
/** A holder whose Records holds in these places at this level. */
function inPlaces(
  kind: AccessMatrixHolder["kind"],
  id: string,
  level: AreaLevel,
  places: AccessMatrixHolder["areas"][number]["places"]
): AccessMatrixHolder {
  const h = holder(kind, id, { records: level });
  return {
    ...h,
    areas: h.areas.map((a) => (a.area === "records" ? { ...a, places } : a)),
  };
}
const SPACED = [
  inPlaces("key", "builder-key", "change", [BUILDER]),
  inPlaces("key", "everywhere", "see", [{ kind: "unbounded" }]),
  inPlaces("member", "lea", "change", [BRAND]),
];
const SPACES = [
  { id: "brand", name: "Brand" },
  { id: "builder", name: "Builder" },
  { id: "empty", name: "Archive" },
];

describe("the Space chip", () => {
  it("offers every space by name, counted by the holders that reach it", () => {
    expect(spaceOptions(SPACES, SPACED)).toEqual([
      { id: "empty", label: "Archive", count: 1 },
      { id: "brand", label: "Brand", count: 2 },
      { id: "builder", label: "Builder", count: 2 },
    ]);
  });

  it("reads the space from the address; an unknown one is every space", () => {
    expect(spaceOf("builder", SPACES)).toBe("builder");
    expect(spaceOf("gone", SPACES)).toBeNull();
    expect(spaceOf(null, SPACES)).toBeNull();
  });

  it("a space keeps the holders that reach it, each cell at its level there", () => {
    const shown = shownHolders(SPACED, null, "brand");
    expect(shown.map((h) => h.id)).toEqual(["everywhere", "lea"]);
    const rows = gridRows(t, shown, new Set());
    const lea = rows.find((r) => r.holder?.id === "lea")!;
    expect(lea.cells!.records).toMatchObject({ level: "change" });
    // With a type too: both filters hold.
    expect(shownHolders(SPACED, "key", "builder").map((h) => h.id)).toEqual([
      "builder-key",
      "everywhere",
    ]);
  });

  it("Who can… answers within the space", () => {
    const q = {
      level: "change" as const,
      ask: { kind: "area" as const, area: "records" as const },
    };
    const rows = whoCanRows(shownHolders(SPACED, null, "builder"), q);
    expect(rows.map((r) => r.holder.id)).toEqual(["builder-key"]);
  });
});

describe("a cell", () => {
  it("is a mark with its words; a held one names the computer; an unread one never reads None", () => {
    const h = holder("agent", "claude-code", { records: "see" });
    const held = {
      ...h.areas[0]!,
      clippedBy: { source: MAC, wanted: "change" as const },
    };
    expect(cellView(t, h, held, word, "en")).toMatchObject({
      mark: { glyph: "◔" },
      word: "See",
      held: true,
      ariaLabel: "claude-code, records: See, held by Mac",
    });
    const unread = cellView(t, h, { area: "secrets", unread: true }, word);
    expect(unread).toMatchObject({ mark: { glyph: "◌" }, word: null });
    expect(unread.ariaLabel).toContain("couldn’t read");
  });
});

describe("doors", () => {
  it("every holder names its own page; a device opens its computer's", () => {
    expect(holderHref({ kind: "agent", id: "a" })).toBe("/agents/a");
    expect(holderHref({ kind: "computer", id: "m" })).toBe("/devices/m");
    expect(holderHref({ kind: "device", id: "d", computerId: "m" })).toBe(
      "/devices/m"
    );
    expect(holderHref({ kind: "device", id: "d" })).toBeNull();
    expect(holderHref({ kind: "key", id: "k" })).toBe("/keys?focus=k");
    expect(holderHref({ kind: "app", id: "app_1" })).toBe(
      "/applications/key/app_1"
    );
    expect(holderHref({ kind: "member", id: "u" })).toBe("/members?focus=u");
  });
});

describe("Who can … ?", () => {
  it("reads the question from the address, defaults Change in Records", () => {
    expect(readQuestion(null, null, [])).toEqual({
      level: "change",
      ask: { kind: "area", area: "records" },
    });
    expect(readQuestion("see", "kind:task", ["task"])).toEqual({
      level: "see",
      ask: { kind: "kind", slug: "task" },
    });
    // A kind the pod no longer has: Records.
    expect(readQuestion("full", "kind:gone", ["task"]).ask).toEqual({
      kind: "area",
      area: "records",
    });
    expect(readQuestion("none", "area:work", []).level).toBe("change");
    // Kinds not read yet: the kind in the address is taken as asked.
    expect(readQuestion("see", "kind:task", null).ask).toEqual({
      kind: "kind",
      slug: "task",
    });
  });

  it("answers widest first, a kind through its area", () => {
    const rows = whoCanRows(POD, {
      level: "change",
      ask: { kind: "kind", slug: "task" },
    });
    expect(rows.map((r) => r.holder.id)).toEqual([
      "antoine",
      "claude-code",
      "mac",
      "mac-device",
    ]);
  });
});

describe("the group words (founder, 22 Dec 2026)", () => {
  it("says People and Connected apps, the vocabulary's nouns, in both languages", () => {
    const groups = (locale?: "fr") =>
      gridRows(t, shownHolders(POD, null), new Set(), locale)
        .filter((r) => r.isGroup)
        .map((r) => r.label);
    expect(groups()).toContain("People");
    expect(groups()).not.toContain("Members");
    expect(groups("fr")).toContain("Personnes");
    expect(kindWord(t, "app")).toBe("Connected apps");
    expect(kindWord(t, "app", "fr")).toBe("Apps connectées");
  });
});

describe("Who can do what is a full page (founder, 22 Dec 2026)", () => {
  it("draws the grid on the wide page, with no card around it", () => {
    const page = readFileSync(
      fileURLToPath(new URL("../../access/page.tsx", import.meta.url)),
      "utf8"
    );
    expect(page).toContain("<AccessGrid");
    expect(page).toContain('<PageShell width="wide">');
    expect(page).not.toContain("SectionCard");
  });
});

// ─── Grouped by role (T4) ────────────────────────────────────────────────

const trl = createT("en", ROLES_CATALOGS);
const NORMAL = builtInRoles()[0]!;
const NORMAL_LEVELS = roleLevels(NORMAL);
/** A holder of the built-in Normal role, its cells at the role's levels. */
function holds(
  id: string,
  state: "holds" | "customised" | "narrowed",
  levels: Partial<Record<AccessAreaId, AreaLevel>> = {}
): RoledHolder {
  return {
    ...holder("agent", id, { ...NORMAL_LEVELS, ...levels }),
    role: { source: "grant", id: NORMAL.id, name: NORMAL.id, state },
  };
}
const person = (id: string, role: HolderRole | null): RoledHolder => ({
  ...holder("member", id, { records: "see" }),
  role,
});
const groupsOf = (holders: readonly RoledHolder[], spaceChosen = false) =>
  roleGroups(t, trl, holders, builtInRoles(), { spaceChosen });

describe("grouped by role", () => {
  it("reads the grouping from the address", () => {
    expect(groupByOf("role")).toBe("role");
    expect(groupByOf(null)).toBe("type");
    expect(groupByOf("nope")).toBe("type");
  });

  it("puts holders under their role, the role carrying its levels and its door", () => {
    const rows = roleRows(
      groupsOf([holds("b", "holds"), holds("a", "holds")]),
      new Set()
    );
    expect(rows.map((r) => [r.label, r.level, r.isGroup])).toEqual([
      ["Normal", 1, true],
      ["a", 2, false],
      ["b", 2, false],
    ]);
    expect(rows[0]!.role).toEqual({
      levels: NORMAL_LEVELS,
      href: `/permissions/roles/${NORMAL.id}`,
    });
    expect(rows[1]!.differs).toBeNull();
  });

  it("marks only the cells where a customised holder differs from its role", () => {
    const other = NORMAL_LEVELS.records === "see" ? "full" : "see";
    const rows = roleRows(
      groupsOf([holds("x", "customised", { records: other })]),
      new Set()
    );
    expect(rows[1]!.differs).toEqual({
      state: "customised",
      areas: ["records"],
    });
    // Moved in where it applies only: no cell to mark, the state stays.
    expect(
      roleRows(groupsOf([holds("y", "narrowed")]), new Set())[1]!.differs
    ).toEqual({ state: "narrowed", areas: [] });
  });

  it("groups people by pod role; a member has no one set of levels", () => {
    const groups = groupsOf([
      person("m", { source: "pod", role: "member" }),
      person("o", { source: "pod", role: "owner" }),
      person("a", { source: "pod", role: "admin" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["Owner", "Admin", "Member"]);
    expect(groups[0]!.levels?.records).toBe("full");
    expect(groups[2]!.levels).toBeNull();
  });

  it("with a space chosen, groups by the space role and says which role is the pod's", () => {
    const groups = groupsOf(
      [
        person("v", { source: "space", role: "viewer" }),
        person("e", { source: "space", role: "editor" }),
        person("o", { source: "pod", role: "owner" }),
      ],
      true
    );
    expect(groups.map((g) => g.label)).toEqual([
      "Owner of the pod",
      "Editor",
      "Viewer",
    ]);
    expect(groups[2]!.levels?.records).toBe("see");
  });

  it("puts a holder with no known role under one No role group, last", () => {
    const groups = groupsOf([
      person("legacy", null),
      holder("key", "cli", {}),
      holds("a", "holds"),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["Normal", "No role"]);
    expect(groups[1]!.holders.map((h) => h.id)).toEqual(["cli", "legacy"]);
  });

  it("a folded role keeps its row and hides its holders", () => {
    const groups = groupsOf([holds("a", "holds")]);
    expect(roleRows(groups, new Set([groups[0]!.key]))).toHaveLength(1);
  });

  it("the Roles page draws role rows only, under its sections", () => {
    const rows = roleOnlyRows(
      [
        {
          key: "built-in",
          label: "Built-in, for agents",
          roles: [
            {
              key: NORMAL.id,
              name: "Normal",
              levels: NORMAL_LEVELS,
              href: "/r",
            },
          ],
        },
        { key: "custom", label: "Custom", roles: [] },
      ],
      new Set()
    );
    expect(rows.map((r) => [r.key, r.isGroup, r.holder])).toEqual([
      ["built-in", true, null],
      [NORMAL.id, false, null],
    ]);
    expect(rows[1]!.role).toMatchObject({ href: "/r", levels: NORMAL_LEVELS });
  });
});

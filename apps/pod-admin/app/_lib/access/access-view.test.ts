import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import {
  ACCESS_AREAS,
  type AccessAreaId,
  type AccessSource,
} from "@synap-core/types/grants";
import { ACCESS_CATALOGS, en, fr } from "./copy";
import {
  andList,
  changeSentences,
  editorSummary,
  offeredLevels,
  panelView,
  sourceHref,
  sourceLabel,
  startingLevels,
  stateChip,
  whereText,
  type AccessReadingLike,
  type AreaAccessLike,
} from "./access-view";

const t = createT("en", ACCESS_CATALOGS);
const tf = createT("fr", ACCESS_CATALOGS);

const KEY: AccessSource = { kind: "key", id: "k1", name: "claude-code@Mac" };
const MAC: AccessSource = { kind: "computer", id: "m1", name: "Mac" };
const AREAS: AccessAreaId[] = [
  "records",
  "content",
  "work",
  "activity",
  "schema",
  "agents",
  "secrets",
];

const area = (
  id: AccessAreaId,
  level: AreaAccessLike["level"],
  extra: Partial<AreaAccessLike> = {}
): AreaAccessLike => ({
  area: id,
  level,
  partial: false,
  places: level === "none" ? [] : [{ kind: "unbounded" }],
  source: level === "none" ? null : KEY,
  clippedBy: null,
  ...extra,
});

const reading = (over: Partial<AccessReadingLike> = {}): AccessReadingLike => ({
  holder: { kind: "agent", id: "a1", name: "claude-code" },
  state: "limited",
  sentence: "Reads everything, changes records.",
  areas: AREAS.map((id) => area(id, "none")),
  where: { spaces: [] },
  ceiling: null,
  hosted: null,
  mayChange: true,
  changeDoor: "editor",
  ...over,
});

describe("copy", () => {
  it("French holds every English key and no other", () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
  });
});

describe("words and doors", () => {
  it("the state chip: only Full is red; unread is its own mark", () => {
    expect(stateChip(t, "full")).toEqual({
      kind: "down",
      label: "Full access",
    });
    expect(stateChip(t, "limited").label).toBe("Limited");
    expect(stateChip(t, "nothing").label).toBe("Nothing yet");
    expect(stateChip(t, "unread").label).toBe("Couldn’t read");
    expect(stateChip(tf, "ended").label).toBe("Terminé");
  });

  it("every source is named and is a door", () => {
    expect(sourceLabel(t, KEY)).toBe("key: claude-code@Mac");
    expect(sourceHref(KEY)).toBe("/keys?focus=k1");
    expect(sourceLabel(t, MAC)).toBe("Mac’s limit");
    expect(sourceHref(MAC)).toBe("/devices/m1");
    expect(sourceLabel(t, { kind: "limits", id: "a1", name: "x" })).toBe(
      "its agent limits"
    );
    expect(sourceHref({ kind: "limits", id: "a1", name: "x" })).toBe(
      "/agents/a1"
    );
    expect(sourceHref({ kind: "app", id: "app_1", name: "Site" })).toBe(
      "/applications/key/app_1"
    );
  });

  it("where: every space, named spaces with a count beyond two, projects", () => {
    expect(whereText(t, [{ kind: "unbounded" }], {})).toBe("Everywhere");
    expect(whereText(t, [], {})).toBeNull();
    const names = { a: "Builder", b: "Brand", c: "Ops", d: "Sales" };
    expect(whereText(t, [{ kind: "spaces", ids: ["a", "b"] }], names)).toBe(
      "in Builder and Brand"
    );
    expect(
      whereText(t, [{ kind: "spaces", ids: ["a", "b", "c", "d"] }], names)
    ).toBe("in Builder and Brand and 2 more");
    expect(whereText(t, [{ kind: "projects", ids: ["p"] }], {})).toBe(
      "only in 1 project"
    );
  });

  it("andList", () => {
    expect(andList(t, ["A", "B", "C"])).toBe("A, B and C");
    expect(andList(tf, ["A", "B"])).toBe("A et B");
  });
});

describe("panelView — rows, the folded None line, a clipped row", () => {
  it("one row per area it can touch, the rest folded, shared where on top", () => {
    const view = panelView(
      t,
      reading({
        areas: AREAS.map((id) =>
          id === "records"
            ? area(id, "change")
            : id === "content"
              ? area(id, "see")
              : area(id, "none")
        ),
      })
    );
    expect(view.rows.map((r) => [r.label, r.levelWord])).toEqual([
      ["Records", "Change"],
      ["Content", "See"],
    ]);
    expect(view.sharedWhere).toBe("Everywhere");
    expect(view.rows[0]!.where).toBeNull();
    // Its own key is the default source: never a "key: …" chip.
    expect(view.rows[0]!.source).toBeNull();
    expect(view.cantTouch).toBe(
      "Can’t touch: Work, Activity, Schema, Agents and tools and Secrets"
    );
  });

  // UX review r3 (13 Dec 2026): an agent's May do keeps the shared scale,
  // every area a row, Secrets at None, nothing folded away.
  it("everyArea: every area is a row, None included, and nothing folds", () => {
    const view = panelView(
      t,
      reading({
        areas: AREAS.map((id) =>
          id === "records" ? area(id, "change") : area(id, "none")
        ),
      }),
      undefined,
      { everyArea: true }
    );
    expect(view.rows.map((r) => r.area)).toEqual([...AREAS]);
    expect(view.rows.find((r) => r.area === "secrets")?.levelWord).toBe("None");
    expect(view.cantTouch).toBeNull();
    expect(view.sharedWhere).toBe("Everywhere");
  });

  // Review r3 (14 Dec 2026): May do drew Activity before Work and Agents
  // before Schema, in the order the reading came in. The ONE order is
  // `ACCESS_AREAS`, the order Permissions and the role page draw.
  it("rows follow ACCESS_AREAS, whatever order the reading arrives in", () => {
    const arrived: AccessAreaId[] = [
      "secrets",
      "agents",
      "activity",
      "records",
      "schema",
      "work",
      "content",
    ];
    const order = ACCESS_AREAS.map((a) => a.id);
    const every = panelView(
      t,
      reading({ areas: arrived.map((id) => area(id, "see")) }),
      undefined,
      { everyArea: true }
    );
    expect(every.rows.map((r) => r.area)).toEqual(order);
    const folded = panelView(
      t,
      reading({
        areas: arrived.map((id) =>
          id === "work" || id === "records" ? area(id, "see") : area(id, "none")
        ),
      })
    );
    expect(folded.rows.map((r) => r.area)).toEqual(["records", "work"]);
    expect(folded.cantTouch).toBe(
      "Can’t touch: Content, Activity, Schema, Agents and tools and Secrets"
    );
  });

  it("a source other than its own key is named, as a door", () => {
    const view = panelView(
      t,
      reading({
        areas: AREAS.map((id) =>
          id === "records" ? area(id, "see", { source: MAC }) : area(id, "none")
        ),
      })
    );
    expect(view.rows[0]!.source).toEqual({
      label: "Mac’s limit",
      href: "/devices/m1",
    });
  });

  it("a computer holding an area at None is a row: both numbers, the computer as a door", () => {
    const view = panelView(
      t,
      reading({
        areas: AREAS.map((id) =>
          id === "agents"
            ? area(id, "none", {
                source: MAC,
                clippedBy: { source: MAC, wanted: "see" },
              })
            : area(id, "none")
        ),
      })
    );
    expect(view.rows).toHaveLength(1);
    // The lock's words name the computer, as the grid's drawer does; what
    // its own sources allow is the tooltip.
    expect(view.rows[0]!.clipped).toEqual({
      label: "Capped by Mac",
      ownAllows: "Its own allows See",
      href: "/devices/m1",
    });
    expect(view.rows[0]!.source).toBeNull();
    expect(view.cantTouch).not.toContain("Agents and tools");
  });

  it("places that differ show per row", () => {
    const view = panelView(
      t,
      reading({
        where: { spaces: [{ id: "a", name: "Builder" }] },
        areas: AREAS.map((id) =>
          id === "records"
            ? area(id, "change", { places: [{ kind: "spaces", ids: ["a"] }] })
            : id === "content"
              ? area(id, "see")
              : area(id, "none")
        ),
      })
    );
    expect(view.sharedWhere).toBeNull();
    expect(view.rows.map((r) => r.where)).toEqual(["in Builder", "Everywhere"]);
  });
});

describe("the Change dialog", () => {
  it("starts from what it has; nothing changed offers no Save and says so", () => {
    const r = reading({
      areas: AREAS.map((id) =>
        id === "records" ? area(id, "see") : area(id, "none")
      ),
    });
    const start = startingLevels(r);
    expect(start.records).toBe("see");
    const s = editorSummary(t, r, start);
    expect(s.canSave).toBe(false);
    expect(s.sentences).toEqual(["Nothing changes yet."]);
  });

  it("past the computer's limit: the sentence says the limit rises too", () => {
    const r = reading({
      ceiling: {
        source: MAC,
        levels: {
          records: "change",
          content: "none",
          work: "none",
          activity: "none",
          schema: "none",
          agents: "none",
          secrets: "none",
        },
      },
    });
    const next = { ...startingLevels(r), agents: "see" as const };
    const s = editorSummary(t, r, next);
    expect(s.canSave).toBe(true);
    expect(s.changed).toEqual({ agents: "see" });
    expect(s.raise).toEqual({ agents: "see" });
    expect(s.sentences).toEqual([
      "claude-code will also see Agents and tools.",
      "Mac’s limit for its agents rises to See in Agents and tools.",
      "Same key, nothing else changes.",
    ]);
  });

  it("above the ceiling, segments are offered to the owner or an admin, absent for others", () => {
    const ceiling = {
      source: MAC,
      levels: {
        records: "change",
        content: "none",
        work: "none",
        activity: "none",
        schema: "none",
        agents: "see",
        secrets: "none",
      } as const,
    };
    expect(offeredLevels("agents", reading({ ceiling }))).toEqual([
      "none",
      "see",
      "change",
      "full",
    ]);
    expect(
      offeredLevels("agents", reading({ ceiling, mayChange: false }))
    ).toEqual(["none", "see"]);
  });

  it("changeSentences words every line in French too", () => {
    expect(
      changeSentences(tf, "claude-code", [
        { key: "loseChange", areas: ["records", "work"] },
      ])
    ).toEqual(["claude-code ne pourra plus modifier : Fiches et Travail."]);
  });
});

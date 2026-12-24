/**
 * "Use it for…", the pure part (design f1979d03 §2-§3): what each place
 * shows now (Replaces / Adds, never guessed while unread), what a write at
 * each rung does to it (nearest wins), the places offered, and the ONE
 * write the confirm button sends, with the scope and the space chosen.
 */
import { describe, expect, it } from "vitest";
import type { KindLookRow, PartLook } from "./kind-looks-model";
import {
  cellChoices,
  initialAnswers,
  kindChoices,
  placeMark,
  readSlugsOf,
  scopeOutcome,
  spaceChoices,
  stepOf,
  writeOf,
  type UseItForAnswers,
} from "./use-it-for-model";

const part = (
  name: string,
  cellKey: string | null,
  chosenBy: PartLook["chosenBy"]
): PartLook => ({
  name,
  cellKey,
  chosenBy,
  source:
    chosenBy === "you"
      ? "user"
      : chosenBy === "space"
        ? "workspace"
        : chosenBy === "pod"
          ? "pod"
          : "default",
});
const DEFAULT = part("Synap default", null, "builtIn");
const kind = (
  slug: string,
  card: PartLook,
  over: Partial<KindLookRow> = {}
): KindLookRow => ({
  slug,
  name: slug[0]!.toUpperCase() + slug.slice(1),
  workspaceId: null,
  look: { card, detail: DEFAULT },
  chosenBy: card.chosenBy,
  ...over,
});
const CELL = "generated:deal-card";

describe("what a place shows now", () => {
  it("Adds where Synap's default draws it, Replaces a chosen look with who chose it", () => {
    expect(placeMark(kind("deal", DEFAULT).look, "card", CELL)).toEqual({
      kind: "adds",
    });
    const board = part("Deal board v2", "generated:board", "pod");
    expect(placeMark(kind("deal", board).look, "card", CELL)).toEqual({
      kind: "replaces",
      look: board,
    });
  });

  it("this cell already drawing it is `same` (not offered); an unread look is never `adds`", () => {
    const mine = part("Deal card", CELL, "pod");
    expect(placeMark(kind("deal", mine).look, "card", CELL).kind).toBe("same");
    expect(placeMark(null, "card", CELL)).toEqual({
      kind: "unknown",
      failed: false,
    });
    expect(placeMark("failed", "card", CELL)).toEqual({
      kind: "unknown",
      failed: true,
    });
  });
});

describe("what a write at each rung does (nearest wins)", () => {
  const pod = part("Deal board v2", "generated:board", "pod");
  const space = part("Deal pipeline v3", "generated:pipe", "space");
  const mine = part("My deal card", "generated:mine", "you");

  it("a rung as near or nearer replaces; a farther one leaves the nearer choice drawing", () => {
    expect(scopeOutcome(pod, "pod").kind).toBe("replaces");
    expect(scopeOutcome(pod, "workspace").kind).toBe("replaces");
    expect(scopeOutcome(pod, "user").kind).toBe("replaces");
    expect(scopeOutcome(space, "pod")).toEqual({ kind: "keeps", look: space });
    expect(scopeOutcome(mine, "workspace")).toEqual({
      kind: "keeps",
      look: mine,
    });
    expect(scopeOutcome(mine, "user").kind).toBe("replaces");
  });

  it("over Synap's default it only adds", () => {
    for (const scope of ["user", "workspace", "pod"] as const) {
      expect(scopeOutcome(DEFAULT, scope)).toEqual({ kind: "adds" });
    }
  });
});

describe("the places offered", () => {
  const rows = [
    kind("account", DEFAULT),
    kind("deal", part("Deal card", CELL, "pod")),
    kind("lead", part("Lead tile", "generated:lead", "space")),
    kind("person", DEFAULT),
  ];

  it("never the kinds this cell already draws; the kinds it reads come first", () => {
    const out = kindChoices({
      rows,
      part: "card",
      cellKey: CELL,
      readSlugs: ["person"],
      needle: "",
      states: new Map(),
    });
    expect(out.map((c) => c.row.slug)).toEqual(["person", "account", "lead"]);
    expect(out.map((c) => c.mark.kind)).toEqual(["adds", "adds", "replaces"]);
  });

  it("the search narrows by name or slug; a kind waiting for review is marked pending", () => {
    const out = kindChoices({
      rows,
      part: "card",
      cellKey: CELL,
      readSlugs: [],
      needle: "LEA",
      states: new Map([["lead", { kind: "proposed", proposalId: "p1" }]]),
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.row.slug).toBe("lead");
    expect(out[0]!.pending).toBe(true);
    // The request it waits on, so the row can open it.
    expect(out[0]!.pendingProposalId).toBe("p1");
  });

  it("from a kind: the cells made for the part, except the one drawing it now", () => {
    const cells = [
      { typeKey: "a", name: "Alpha card", contentKind: "entity-card" },
      { typeKey: "b", name: "Beta card", contentKind: "entity-card" },
      { typeKey: "c", name: "Gamma page", contentKind: "entity-detail" },
      {
        typeKey: "d",
        name: "Delta card",
        contentKind: "entity-card",
        isActive: false,
      },
    ];
    const now = part("Alpha card", "a", "pod");
    expect(
      cellChoices({ cells, part: "card", now, needle: "" }).map(
        (c) => c.typeKey
      )
    ).toEqual(["b"]);
    expect(
      cellChoices({ cells, part: "detail", now: null, needle: "" }).map(
        (c) => c.typeKey
      )
    ).toEqual(["c"]);
  });

  it("a kind that lives in one space can only be shown there", () => {
    const mine = [
      { id: "s1", name: "Sales" },
      { id: "s2", name: "Ops" },
    ];
    expect(spaceChoices(null, mine)).toEqual(mine);
    expect(spaceChoices("s2", mine)).toEqual([{ id: "s2", name: "Ops" }]);
    expect(spaceChoices("s9", mine)).toEqual([]);
  });

  it("reads the kinds a cell declares, never the wildcard", () => {
    expect(
      readSlugsOf([
        { op: "entities.list", params: { profileSlug: "deal" } },
        { op: "entities.list", params: { profileSlug: "*" } },
        { op: "entities.get", params: { profileSlug: "deal" } },
        { op: "views.get" },
      ])
    ).toEqual(["deal"]);
    expect(readSlugsOf(null)).toEqual([]);
  });
});

describe("the steps and the one write", () => {
  const deal = kind("deal", DEFAULT, { workspaceId: "s1" });
  const fromCell = initialAnswers({
    from: "cell",
    cellKey: CELL,
    cellName: "Deal card",
    part: "card",
  });

  it("nothing is chosen for the person: who sees it starts empty", () => {
    expect(fromCell.who).toBeNull();
    expect(stepOf(fromCell)).toBe("where");
    const fromKind = initialAnswers({ from: "kind", kind: deal });
    expect(fromKind).toMatchObject({ kindSlug: "deal", part: null, who: null });
  });

  it("a space-wide choice waits for its space; then the write carries it", () => {
    const picked: UseItForAnswers = {
      ...fromCell,
      kindSlug: "deal",
      who: "workspace",
    };
    expect(stepOf(picked)).toBe("who");
    expect(writeOf(picked, deal)).toBeNull();
    const withSpace = { ...picked, spaceId: "s1" };
    expect(stepOf(withSpace)).toBe("confirm");
    expect(writeOf(withSpace, deal)).toEqual({
      kind: { slug: "deal", name: "Deal", workspaceId: "s1" },
      part: "card",
      cellKey: CELL,
      scope: "workspace",
      spaceId: "s1",
    });
  });

  it("just me and the whole pod send no space; a stale kind sends nothing", () => {
    const base: UseItForAnswers = {
      ...fromCell,
      kindSlug: "deal",
      spaceId: "s1",
    };
    expect(writeOf({ ...base, who: "user" }, deal)).toMatchObject({
      scope: "user",
      spaceId: null,
    });
    expect(writeOf({ ...base, who: "pod" }, deal)).toMatchObject({
      scope: "pod",
      spaceId: null,
    });
    expect(writeOf({ ...base, who: "pod" }, kind("lead", DEFAULT))).toBeNull();
  });
});

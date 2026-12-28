import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";
import type {
  PackageUpdateField,
  PackageUpdatePlan,
  PackageUpdateSummary,
} from "./contract";
import {
  applyInput,
  catalogHasYourEdit,
  choiceOptions,
  decisionOf,
  fieldMark,
  fieldShape,
  groupMark,
  groupUpdates,
  hasNews,
  initialAccepted,
  initialChoices,
  isWholePackage,
  nextAfter,
  queuePosition,
  readableVersion,
  recommendedChoice,
  editsOf,
  resultOf,
  stateCounts,
  applyRefusalOf,
  typedRefusalWhyOf,
  ownerInput,
  ticksAfterReload,
  updateFailureOf,
  updateGroupOf,
  updatesNeedingNothing,
  waitingUpdates,
} from "./updates-model";
import { en, fr } from "./copy";

const ZERO = { updates: 0, yours: 0, both: 0, same: 0 };
const NONE: ReadonlySet<string> = new Set();

function summary(over: Partial<PackageUpdateSummary>): PackageUpdateSummary {
  return {
    slug: "pkg",
    kind: "skill",
    comparedBy: "field",
    name: "Package",
    installedVersion: "h-1",
    latestVersion: "h-2",
    counts: { ...ZERO },
    dataChanges: 0,
    needs: "nothing",
    reviewUrl: "/open/update/pkg",
    ...over,
  };
}

function field(over: Partial<PackageUpdateField>): PackageUpdateField {
  return {
    key: "body",
    label: "Instructions",
    state: "both",
    base: "a",
    desired: "a b",
    live: "a c",
    ...over,
  };
}

function plan(
  fields: PackageUpdateField[],
  over: Partial<PackageUpdatePlan> = {}
): PackageUpdatePlan {
  return {
    slug: "pkg",
    kind: "skill",
    comparedBy: "field",
    name: "Package",
    installedVersion: "h-1",
    latestVersion: "h-2",
    rows: [{ rowKind: "skill", rowId: "row1", name: "Package", fields }],
    counts: { ...ZERO },
    needs: "choice",
    ...over,
  };
}

describe("updateGroupOf — the pod's needs, never re-derived", () => {
  it("groups by what the pod says the update needs", () => {
    expect(updateGroupOf(summary({ needs: "consent" }))).toBe("consent");
    expect(updateGroupOf(summary({ needs: "choice" }))).toBe("choice");
    // One field changed or a whole space: both wait for a yes.
    expect(updateGroupOf(summary({ needs: "review" }))).toBe("review");
    expect(
      updateGroupOf(summary({ needs: "review", comparedBy: "package" }))
    ).toBe("review");
    // A private space no admin is in is not theirs to say yes to.
    for (const waitsFor of ["owner", "nobody"] as const)
      expect(
        updateGroupOf(
          summary({ needs: "consent", comparedBy: "package", waitsFor })
        )
      ).toBe("elsewhere");
    expect(
      updateGroupOf(
        summary({ needs: "nothing", counts: { ...ZERO, yours: 2 } })
      )
    ).toBe("nothing");
  });

  it("is current when nothing is left but the same (the facecam-edit convergence)", () => {
    expect(updateGroupOf(summary({ counts: { ...ZERO, same: 7 } }))).toBe(
      "current"
    );
  });
});

describe("groupUpdates — the list's sections", () => {
  const list = [
    summary({ slug: "z", name: "Zeta", needs: "review" }),
    summary({ slug: "c", name: "Creative director", needs: "choice" }),
    summary({ slug: "f", name: "Face-camera editing", needs: "choice" }),
    summary({ slug: "v", name: "Video toolbox", counts: { ...ZERO, same: 3 } }),
    summary({ slug: "o", name: "Operations", needs: "consent" }),
    summary({ slug: "k", name: "Carousel", counts: { ...ZERO, yours: 1 } }),
  ];

  it("orders groups as the pod ranks needs and omits empty ones", () => {
    expect(groupUpdates(list).groups.map((g) => g.group)).toEqual([
      "consent",
      "choice",
      "review",
      "nothing",
    ]);
  });

  it("sorts each group by name, so a reload keeps rows in place", () => {
    expect(groupUpdates(list).groups[1]!.items.map((s) => s.slug)).toEqual([
      "c",
      "f",
    ]);
  });

  it("counts the up-to-date apart, never as a row", () => {
    const { groups, current } = groupUpdates(list);
    expect(current.map((s) => s.slug)).toEqual(["v"]);
    expect(groups.flatMap((g) => g.items).some((s) => s.slug === "v")).toBe(
      false
    );
  });

  it("waits on consent, choice and review, never on yours or current", () => {
    expect(waitingUpdates(list).map((s) => s.slug)).toEqual([
      "o",
      "c",
      "f",
      "z",
    ]);
    expect(updatesNeedingNothing(list).map((s) => s.slug)).toEqual(["z"]);
  });

  it("places the Review page in the queue, with its neighbours", () => {
    expect(queuePosition(list, "f")).toEqual({
      index: 3,
      total: 4,
      previous: "c",
      next: "z",
    });
    expect(queuePosition(list, "k")).toBeNull();
    expect(nextAfter(list, "o")).toBe("c");
    expect(nextAfter([list[1]!], "c")).toBeNull();
  });
});

describe("marks — one per state, shared by every surface", () => {
  it("gives each field state its own mark", () => {
    const tones = (["both", "updates", "yours", "same"] as const).map(
      (s) => fieldMark(s).tone
    );
    expect(new Set(tones).size).toBe(4);
    expect(fieldMark("both").tone).toBe("choose");
  });

  it("marks an update by its group, a records change apart", () => {
    expect(groupMark("choice")).toEqual(fieldMark("both"));
    expect(groupMark("consent").tone).toBe("consent");
    expect(groupMark("review")).toEqual(fieldMark("updates"));
    expect(groupMark("nothing")).toEqual(fieldMark("yours"));
  });

  it("lists only the states that have fields, what needs you first", () => {
    expect(stateCounts({ updates: 0, yours: 2, both: 1, same: 6 })).toEqual([
      { state: "both", count: 1 },
      { state: "yours", count: 2 },
      { state: "same", count: 6 },
    ]);
  });
});

describe("fieldShape — how three values are drawn", () => {
  it("draws short scalars in lanes", () => {
    expect(fieldShape(field({}))).toBe("short");
  });

  it("draws long or multi-line text as a diff", () => {
    expect(fieldShape(field({ desired: "line 1\nline 2" }))).toBe("text");
    expect(fieldShape(field({ live: "x".repeat(200) }))).toBe("text");
  });

  it("draws lists and objects as structure", () => {
    expect(fieldShape(field({ desired: ["a", "b"] }))).toBe("structured");
  });
});

describe("recommendedChoice — the pod's, never guessed", () => {
  it("shows the pod's recommendation", () => {
    expect(recommendedChoice(field({ merged: "a b" }), "catalog")).toBe(
      "catalog"
    );
    expect(recommendedChoice(field({ merged: "a b c" }), "combine")).toBe(
      "combine"
    );
  });

  it("recommends nothing when the pod did not", () => {
    expect(recommendedChoice(field({ merged: "a b c" }), undefined)).toBeNull();
  });

  it("never recommends a Combine the field cannot take", () => {
    expect(recommendedChoice(field({ merged: null }), "combine")).toBeNull();
  });

  it("recommends nothing for a field with nothing to choose", () => {
    expect(
      recommendedChoice(field({ state: "updates" }), "catalog")
    ).toBeNull();
  });

  it("says when your edit is already in the catalog's text (facecam-edit)", () => {
    expect(catalogHasYourEdit(field({ merged: "a b" }))).toBe(true);
    expect(catalogHasYourEdit(field({ merged: "a b c" }))).toBe(false);
  });
});

describe("choiceOptions — four answers, the recommended first", () => {
  it("puts the recommended one first and keeps the others in order", () => {
    const ids = choiceOptions(field({ merged: "a b c" }), "combine").map(
      (o) => o.id
    );
    expect(ids).toEqual(["combine", "catalog", "mine", "edit"]);
  });

  it("blocks Combine when it equals the catalog's, and says why", () => {
    const combine = choiceOptions(field({ merged: "a b" }), "catalog").find(
      (o) => o.id === "combine"
    );
    expect(combine?.blocked).toBe("sameAsCatalog");
  });

  it("blocks Combine on overlapping edits and on a field that is not text", () => {
    const blocked = (f: PackageUpdateField) =>
      choiceOptions(f, null).find((o) => o.id === "combine")?.blocked;
    expect(blocked(field({ merged: null, overlap: true }))).toBe("conflict");
    expect(blocked(field({ merged: undefined }))).toBe("notText");
    expect(
      choiceOptions(field({}), null)
        .filter((o) => o.blocked)
        .map((o) => o.id)
    ).toEqual(["combine"]);
  });
});

describe("the decision — what applying writes", () => {
  const both = field({ key: "body", merged: "a b c" });
  const arriving = field({
    key: "description",
    label: "Description",
    state: "updates",
    base: "d",
    desired: "d2",
    live: "d",
  });
  const mine = field({
    key: "name",
    label: "Name",
    state: "yours",
    desired: "n",
    live: "n2",
  });
  const p = plan([both, arriving, mine], {
    recommended: { "row1:body": "combine" },
  });

  it("opens on the pod's recommended choices", () => {
    expect(initialChoices(p)).toEqual({ "row1:body": "combine" });
    expect(initialChoices(plan([both]))).toEqual({});
  });

  it("counts what changes and what stays yours", () => {
    expect(decisionOf(p, { "row1:body": "combine" }, {}, NONE)).toEqual({
      changing: 2,
      keeping: 1,
      missing: [],
      primary: "update",
      blocked: null,
      recordsSkipped: 0,
    });
  });

  it("names the fields still waiting for a choice, and holds the primary", () => {
    const d = decisionOf(p, {}, {}, NONE);
    expect(d.missing).toEqual(["Instructions"]);
    expect(d.blocked).toBe("choices");
  });

  it("only records the choice when nothing would change ('Keep mine')", () => {
    const d = decisionOf(plan([both, mine]), { "row1:body": "mine" }, {}, NONE);
    expect(d.primary).toBe("keep");
    expect(d.changing).toBe(0);
    expect(d.keeping).toBe(2);
  });

  it("a field the catalog alone changed is taken unless its box is unticked; one refused before, only once ticked", () => {
    const rows = [
      {
        rowKind: "skill" as const,
        rowId: "r",
        name: "S",
        fields: [
          {
            key: "a",
            label: "A",
            state: "updates" as const,
            base: 1,
            desired: 2,
            live: 1,
          },
          {
            key: "b",
            label: "B",
            state: "yours" as const,
            base: 2,
            desired: 2,
            live: 1,
            saidNo: true as const,
          },
          {
            key: "c",
            label: "C",
            state: "yours" as const,
            base: 1,
            desired: 1,
            live: 9,
          },
        ],
      },
    ];
    const p = plan([], { rows });
    const said = (chosen: Record<string, "mine" | "catalog">) => {
      const d = decisionOf(p, chosen, {}, new Set());
      return [d.changing, d.primary, applyInput(p, chosen, {}).choices];
    };
    expect(said({})).toEqual([1, "update", {}]);
    expect(said({ "r:a": "mine" })).toEqual([0, "keep", { "r:a": "mine" }]);
    expect(said({ "r:a": "mine", "r:b": "catalog", "r:c": "catalog" })).toEqual(
      [2, "update", { "r:a": "mine", "r:b": "catalog" }]
    );
  });

  it("runs the records changes the person ticked, and says what it skips", () => {
    const records = plan([mine], {
      dataChanges: {
        count: 2,
        needsPodAdmin: true,
        items: [
          {
            id: "op-rename",
            sentence: "Renames a status",
            affected: 14,
            destructive: false,
          },
          {
            id: "op-drop",
            sentence: "Drops a field",
            affected: 3,
            destructive: true,
          },
        ],
      },
    });
    expect(decisionOf(records, {}, {}, NONE)).toMatchObject({
      primary: "keep",
      blocked: null,
      recordsSkipped: 1,
    });
    expect(decisionOf(records, {}, {}, new Set(["op-rename"]))).toMatchObject({
      primary: "update",
      recordsSkipped: 0,
    });
    // Only ticked ids go out, and never a destructive one (an operator step).
    expect(
      applyInput(records, {}, {}, new Set(["op-rename", "op-drop"]))
        .acceptDataChanges
    ).toEqual(["op-rename"]);
    expect(applyInput(records, {}, {}).acceptDataChanges).toEqual([]);
    expect("acceptDataChanges" in applyInput(p, {}, {})).toBe(false);
  });

  it("holds the primary when the pod named no catalog version", () => {
    expect(
      decisionOf(plan([arriving], { latestVersion: null }), {}, {}, NONE)
        .blocked
    ).toBe("version");
  });

  it("gives each choice its result", () => {
    expect(resultOf(both, "catalog")).toBe("a b");
    expect(resultOf(both, "mine")).toBe("a c");
    expect(resultOf(both, "combine")).toBe("a b c");
    expect(resultOf(both, "edit", "mine now")).toBe("mine now");
    expect(resultOf(both, "edit")).toBe("a b c");
    expect(resultOf(field({ merged: null }), "edit")).toBe("a b");
    expect(resultOf(arriving, undefined)).toBe("d2");
    expect(resultOf(mine, undefined)).toBe("n2");
  });

  it("sends each choice keyed <rowId>:<field>, an edit as {value}", () => {
    expect(
      applyInput(p, { "row1:body": "edit" }, { "row1:body": "x" })
    ).toEqual({
      slug: "pkg",
      expectedVersion: "h-2",
      choices: { "row1:body": { value: "x" } },
    });
    expect(applyInput(p, { "row1:body": "catalog" }, {}).choices).toEqual({
      "row1:body": "catalog",
    });
  });
});

describe("what a person is told before the review", () => {
  it("a space update has no news of its own: the page opens on the review", () => {
    expect(hasNews(plan([], { spaces: [] }))).toBe(false);
    expect(hasNews(plan([], { notes: ["A calmer list"] }))).toBe(true);
    expect(hasNews(plan([], { counts: { ...ZERO, updates: 2 } }))).toBe(true);
  });

  it("a version is shown when it reads as one, never a fingerprint", () => {
    expect(readableVersion("1.4.0")).toBe("1.4.0");
    expect(readableVersion("h-a1b2c3")).toBeNull();
    expect(readableVersion(null)).toBeNull();
  });
});

describe("what the page says about your edits", () => {
  const space = (path: string) => ({
    workspaceId: "ws-1",
    name: "Clients",
    changes: [
      {
        path: `updatePreview.${path}`,
        label: path,
        operation: "update" as const,
        after: ["Weekly digest"],
      },
    ],
  });
  const SAYS = [
    "review.summary.package",
    "after.package.add",
    "after.package.noUndo",
    "bar.package",
    "bar.ticked",
    "receipt.package",
  ] as const;

  const edits = (...paths: string[]) =>
    editsOf(plan([], { spaces: paths.map(space) }));

  it("reads it off the rows the pod lists", () => {
    expect(edits("viewsAdded")).toBe("kept");
    expect(editsOf(plan([], {}))).toBe("kept");
    expect(edits("viewsAdded", "automationsReplaced")).toBe("replaced");
    // A person's own label on a choice follows the template's.
    expect(edits("choicesChanged")).toBe("replaced");
    expect(edits("layerTwo")).toBe("kept");
    expect(edits("layerTwoReplaced")).toBe("replaced");
    expect(edits("automationsReplaced", "unread")).toBe("unread");
  });

  it("points to the list when edits are replaced, and to none when a space could not be read, in both languages", () => {
    for (const [locale, listed, unread] of [
      ["en", /listed as replaced or as following/, /could not be read/],
      ["fr", /indiqué comme remplacé ou comme suivant/, /pas pu être lu/],
    ] as const) {
      const t = createT(locale, { en, fr });
      for (const key of SAYS) {
        const says = (e: string) => t(key, { kind: "space", edits: e });
        expect(says("replaced"), key).toMatch(listed);
        expect(says("replaced"), key).not.toMatch(unread);
        expect(says("unread"), key).toMatch(unread);
        expect(says("unread"), key).not.toMatch(listed);
        expect(says("kept"), key).not.toMatch(listed);
        expect(says("kept"), key).not.toMatch(unread);
      }
    }
  });
});

describe("the changes to what a space holds", () => {
  const choice = (id: string, suggested: boolean) => ({
    id,
    label: id,
    suggested,
  });
  const space = (choices?: PackageUpdateItemChoice[]) => ({
    workspaceId: "w",
    name: "Brand",
    changes: [],
    ...(choices ? { choices } : {}),
  });

  it("opens with only the proven ones ticked, and sends what is ticked", () => {
    const p = plan([], {
      spaces: [space([choice("a", true), choice("b", false)])],
    });
    expect([...initialAccepted(p)]).toEqual(["a"]);
    expect(applyInput(p, {}, {}, new Set(["b", "x"])).acceptItems).toEqual([
      "b",
    ]);
    expect(applyInput(p, {}, {}).acceptItems).toEqual([]);
  });

  it("what somebody said no to before never opens ticked, and is sent once ticked", () => {
    const p = plan([], {
      spaces: [space([{ ...choice("a", true), saidNo: true as const }])],
    });
    expect([...initialAccepted(p)]).toEqual([]);
    expect(applyInput(p, {}, {}, new Set(["a"])).acceptItems).toEqual(["a"]);
  });

  it("says which boxes were on the page, over all its spaces; a folded one once its fold was opened", () => {
    const p = plan([], {
      spaces: [
        space([choice("a", true), choice("b", false)]),
        space([{ ...choice("c", false), saidNo: true as const }]),
      ],
    });
    const shown = (ticked: string[], unfolded: string[] = []) =>
      applyInput(p, {}, {}, new Set(ticked), new Set(unfolded)).shownItems;
    expect(shown([])).toEqual(["a", "b"]);
    expect(shown(["a"], ["c"])).toEqual(["a", "b", "c"]);
    expect(shown(["c"])).toEqual(["a", "b", "c"]);
    // The owner's own door is sent the same two lists.
    expect(
      ownerInput("w", applyInput(p, {}, {}, new Set(["a"])))
    ).toMatchObject({ acceptItems: ["a"], shownItems: ["a", "b"] });
  });

  it("read again, the page keeps the ticks, and a new box opens as on a fresh page", () => {
    const before = plan([], {
      spaces: [space([choice("a", true), choice("b", false)])],
    });
    const now = plan([], {
      spaces: [
        space([
          choice("a", true),
          choice("b", false),
          choice("new", true),
          choice("asks", false),
        ]),
      ],
    });
    // They had unticked "a" and ticked "b".
    expect([...ticksAfterReload(new Set(["b"]), before, now)]).toEqual([
      "b",
      "new",
    ]);
  });

  it("a space with nothing to tick, or a private one, does not drop the other's ticks", () => {
    const p = plan([], { spaces: [space([choice("a", true)]), space([])] });
    expect(applyInput(p, {}, {}, new Set(["a"])).acceptItems).toEqual(["a"]);
  });

  it("a capability's own boxes are sent too", () => {
    const p = plan([], { choices: [choice("a", false)] });
    expect([...initialAccepted(p)]).toEqual([]);
    expect(applyInput(p, {}, {}, new Set(["a"])).acceptItems).toEqual(["a"]);
  });

  it("a space whose boxes could not be read keeps the ticks of the others", () => {
    const p = plan([], { spaces: [space([choice("a", true)]), space()] });
    expect(applyInput(p, {}, {}, new Set(["a"]))).toMatchObject({
      acceptItems: ["a"],
      shownItems: ["a"],
    });
  });

  it("sends no list when no space's boxes could be read: nothing was chosen", () => {
    const p = plan([], { spaces: [space(), space()] });
    const input = applyInput(p, {}, {}, new Set(["a"]));
    expect("acceptItems" in input || "shownItems" in input).toBe(false);
  });

  it("a tick somebody else refused since goes; one ticked in the fold stays", () => {
    const no = (id: string) => ({
      ...choice(id, false),
      saidNo: true as const,
    });
    const before = plan([], {
      spaces: [space([choice("a", false), choice("b", false), no("old")])],
    });
    const now = plan([], {
      spaces: [space([no("a"), choice("b", false), no("old")])],
    });
    const ticks = ticksAfterReload(new Set(["a", "b", "old"]), before, now);
    expect([...ticks]).toEqual(["b", "old"]);
    expect(applyInput(now, {}, {}, ticks)).toMatchObject({
      acceptItems: ["b", "old"],
      shownItems: ["b", "old"],
    });
  });
});

describe("updateFailureOf — a failed read is never 'no updates'", () => {
  it("reads a moved catalog as a conflict", () => {
    expect(updateFailureOf({ data: { code: "CONFLICT" } })).toBe("conflict");
    expect(updateFailureOf({ data: { httpStatus: 409 } })).toBe("conflict");
  });

  it("reads a missing update as gone, an undo past its 30 days as expired", () => {
    expect(updateFailureOf({ data: { code: "NOT_FOUND" } })).toBe("gone");
    expect(updateFailureOf({ data: { code: "PRECONDITION_FAILED" } })).toBe(
      "expired"
    );
  });

  it("reads anything else as a failure to retry", () => {
    expect(updateFailureOf(new Error("network"))).toBe("failed");
    expect(updateFailureOf(null)).toBe("failed");
  });
});

describe("applyRefusalOf — what a refused apply shows", () => {
  const typed = (reasonCode: string, code: string, message: string) => ({
    message,
    data: { code, reasonCode },
  });

  it("a page behind the pod is read again, in the pod's words", () => {
    const why =
      "Reload the page: there are choices for you. Nothing was written.";
    expect(
      applyRefusalOf(typed("PAGE_OUT_OF_DATE", "PRECONDITION_FAILED", why))
    ).toEqual({ kind: "stale", why });
  });

  it("a catalog that moved is read again too, with the page's own words", () => {
    expect(
      applyRefusalOf({ message: "x", data: { code: "CONFLICT" } })
    ).toEqual({ kind: "stale", why: null });
  });

  it("any other typed refusal says why, a conflict included: reading again would not help", () => {
    for (const [reason, code] of [
      ["CANNOT_OPEN", "CONFLICT"],
      ["INVALID_CATALOG_DEFINITION", "BAD_REQUEST"],
    ] as const)
      expect(applyRefusalOf(typed(reason, code, "Because."))).toEqual({
        kind: "failed",
        why: "Because.",
      });
  });

  it("an untyped failure keeps its log line to itself", () => {
    for (const err of [
      new Error("network"),
      null,
      { message: "log", data: { code: "PRECONDITION_FAILED" } },
    ])
      expect(applyRefusalOf(err)).toEqual({ kind: "failed", why: null });
  });
});

describe("typedRefusalWhyOf — one reading of the pod's sentence", () => {
  it("reads the message of any typed refusal, never an untyped one", () => {
    expect(
      typedRefusalWhyOf({
        message: "Version h-1 is no longer at the control plane.",
        data: { code: "NOT_FOUND", reasonCode: "renderer_bundle_version_gone" },
      })
    ).toBe("Version h-1 is no longer at the control plane.");
    expect(
      typedRefusalWhyOf({ message: "boom", data: { code: "NOT_FOUND" } })
    ).toBeNull();
    expect(typedRefusalWhyOf(new Error("network"))).toBeNull();
    expect(typedRefusalWhyOf(null)).toBeNull();
  });
});

describe("a whole-package update (a space, a capability)", () => {
  const space = (over: Partial<PackageUpdatePlan> = {}) =>
    plan([], {
      kind: "workspace",
      comparedBy: "package",
      rows: [],
      needs: "review",
      ...over,
    });

  it("always has something to apply: the catalog's new version", () => {
    const d = decisionOf(space(), {}, {}, NONE);
    expect(isWholePackage(space())).toBe(true);
    expect(d.primary).toBe("update");
    expect(d.blocked).toBeNull();
  });

  it("waits until every change to records is agreed (the pod refuses otherwise)", () => {
    const withRecords = space({
      needs: "consent",
      dataChanges: {
        count: 2,
        needsPodAdmin: true,
        items: [
          { id: "op-a", sentence: "A", affected: 3, destructive: false },
          { id: "op-b", sentence: "B", affected: 1, destructive: true },
        ],
      },
    });
    expect(decisionOf(withRecords, {}, {}, NONE).blocked).toBe("records");
    // A destructive change is an operator step: it never blocks.
    expect(
      decisionOf(withRecords, {}, {}, new Set(["op-a"])).blocked
    ).toBeNull();
  });

  it("is never applied by the batch primary", () => {
    const list = [
      summary({ slug: "a", needs: "review", counts: { ...ZERO, updates: 1 } }),
      summary({
        slug: "brand-library",
        kind: "workspace",
        comparedBy: "package",
        needs: "review",
      }),
    ];
    expect(updatesNeedingNothing(list).map((s) => s.slug)).toEqual(["a"]);
    // ...but it is waiting, so it is in the queue.
    expect(waitingUpdates(list).map((s) => s.slug)).toContain("brand-library");
  });
});

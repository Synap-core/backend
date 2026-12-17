/**
 * The proposed layer's ONE model (wave 7, design fe9803a4 §2.1–§2.5): the
 * frame, who decided it, and a request drawn on its entity (rows in the
 * page's order, marks per op, the fold, drift, the read floor, the capture
 * items a person may leave out). Values are read by a stand-in reader here,
 * as each surface injects its own; pod admin's binding is tested with its
 * record in its own `proposed-object-model.test.ts`. (Never write a path into
 * another package here: CI's change selection reads a test that names one as
 * reading it, and would run this file on every pod admin change.)
 *
 * Moved from pod admin (`document-layer-model.test.ts`,
 * `proposed-object-model.test.ts`) and extended on 4 Dec 2026.
 */
import { describe, expect, it } from "vitest";
import type { EffectivePropertyDef } from "../../property-render/index.js";
import {
  RECORD_FIELDS_SHOWN,
  UNCHANGED_FIELDS_SHOWN,
  decidedLine,
  documentLayerTitle,
  frameStateOf,
  isApplied,
  landedDocumentOf,
  leaveOutRefs,
  leftOutRefs,
  readObjectLayer,
  targetReadOf,
  undoNeedsConfirm,
  type ObjectLayerValues,
  type ObjectRecord,
  type ObjectRecordField,
  type TargetRead,
} from "./object.js";
import type { StatusMoveView } from "./status-move.js";

// ─── The frame ──────────────────────────────────────────────────────────────

describe("frameStateOf: the frame follows the request's state", () => {
  it("your call: proposed; applied: no outline; anything else: set aside", () => {
    expect(frameStateOf("pending", true)).toBe("proposed");
    expect(frameStateOf("approval_failed", true)).toBe("proposed");
    expect(frameStateOf("approved", false)).toBe("applied");
    expect(frameStateOf("auto_approved", false)).toBe("applied");
    expect(frameStateOf("rejected", false)).toBe("set-aside");
    expect(frameStateOf("expired", false)).toBe("set-aside");
    expect(isApplied("pending")).toBe(false);
  });
});

describe("documentLayerTitle: once applied, the object's own name", () => {
  it("pending keeps what approving will do; applied names the object", () => {
    const requestTitle = 'Create "Q1 memo"';
    expect(
      documentLayerTitle({ status: "pending", requestTitle, name: "Q1 memo" })
    ).toBe(requestTitle);
    expect(
      documentLayerTitle({ status: "approved", requestTitle, name: "Q1 memo" })
    ).toBe("Q1 memo");
    expect(
      documentLayerTitle({ status: "rejected", requestTitle, name: "Q1 memo" })
    ).toBe(requestTitle);
    // No name: the request's title stays, never an empty heading.
    expect(
      documentLayerTitle({ status: "approved", requestTitle, name: "  " })
    ).toBe(requestTitle);
  });
});

describe("decidedLine: who decided it, and whether Undo is offered", () => {
  const decidedBy = (name: string) => ({
    kind: "decided" as const,
    name,
    text: `Decided by ${name}`,
  });
  const RULE = { kind: "rule" as const, name: null, text: "" };

  const ME = "e418d146-e495-4b8a-8e8b-985f9f885431";
  const OTHER = "0e0403a8-7fc4-43da-8d59-b9d2d13b4dd1";

  it("the reader's own decision is 'you', with Undo while the pod can take it back", () => {
    expect(
      decidedLine({
        status: "approved",
        who: decidedBy("Grace Hopper"),
        viewerUserId: ME,
        deciderUserId: ME,
        revertable: true,
      })
    ).toEqual({
      mark: "approved",
      by: { kind: "you" },
      undo: true,
      rule: null,
    });
  });

  it("someone else is named; a rule is yours when it has a name, else a standing rule", () => {
    expect(
      decidedLine({
        status: "approved",
        who: decidedBy("Ada"),
        viewerUserId: ME,
        deciderUserId: OTHER,
        revertable: true,
      })?.by
    ).toEqual({ kind: "person", name: "Ada" });
    const named = decidedLine({
      status: "auto_approved",
      who: RULE,
      revertable: true,
      rule: { id: "rule-1", name: "Claude Code may update changes" },
    });
    expect(named?.by).toEqual({ kind: "your-rule" });
    expect(named?.rule).toEqual({
      id: "rule-1",
      name: "Claude Code may update changes",
    });
    expect(
      decidedLine({
        status: "auto_approved",
        who: RULE,
        revertable: true,
        rule: { id: "rule-2", name: null },
      })
    ).toMatchObject({ by: { kind: "rule" }, rule: null });
    // A person's own approval is theirs, whatever rule exists.
    expect(
      decidedLine({
        status: "approved",
        who: decidedBy("Ada"),
        revertable: true,
        rule: { id: "rule-1", name: "x" },
      })?.rule
    ).toBeNull();
  });

  // Review 0d30741a: the page held the reader's email and compared it with
  // the decider's display name, so "you" could never be said.
  it("'you' is the same user id, never a name matched against an email", () => {
    const line = (viewerUserId: string | null, deciderUserId: string | null) =>
      decidedLine({
        status: "approved",
        who: decidedBy("Antoine Servant"),
        viewerUserId,
        deciderUserId,
        revertable: true,
      })?.by;
    expect(line(ME, ME)).toEqual({ kind: "you" });
    expect(line(ME, OTHER)).toEqual({
      kind: "person",
      name: "Antoine Servant",
    });
    // Unknown on either side: named, never a guessed "you".
    expect(line(null, null)?.kind).toBe("person");
    expect(line(ME, null)?.kind).toBe("person");
  });

  it("no Undo when the pod cannot take it back, the viewer may not decide, or it was refused", () => {
    const base = { status: "approved", who: decidedBy("Ada") };
    expect(decidedLine({ ...base, revertable: false })?.undo).toBe(false);
    expect(decidedLine({ ...base, revertable: null })?.undo).toBe(false);
    expect(
      decidedLine({ ...base, revertable: true, viewerCanReview: false })?.undo
    ).toBe(false);
    expect(
      decidedLine({ status: "rejected", who: RULE, revertable: true })
    ).toEqual({
      mark: "rejected",
      by: { kind: "unknown" },
      undo: false,
      rule: null,
    });
    for (const status of ["pending", "withdrawn", "expired", "reverted"]) {
      expect(decidedLine({ status, who: null, revertable: true })).toBeNull();
    }
  });
});

describe("undoNeedsConfirm: past the receipt's window, Undo asks once", () => {
  const now = Date.parse("2026-11-30T12:00:00Z");
  it("inside the window it runs; past it, or with no time, it asks", () => {
    expect(undoNeedsConfirm(new Date(now - 2_000), now, 8_000)).toBe(false);
    expect(undoNeedsConfirm(new Date(now - 60_000), now, 8_000)).toBe(true);
    expect(undoNeedsConfirm("not a date", now, 8_000)).toBe(true);
    expect(undoNeedsConfirm(null, now, 8_000)).toBe(true);
  });
});

describe("landedDocumentOf: what an applied request made or changed", () => {
  it("the landed document, else the target document; nothing before it applied", () => {
    expect(
      landedDocumentOf({
        status: "approved",
        landed: [{ id: "d1", kind: "document" }],
        targetType: "surface",
        targetId: "s1",
      })
    ).toBe("d1");
    expect(
      landedDocumentOf({
        status: "approved",
        landed: [],
        targetType: "document",
        targetId: "d2",
      })
    ).toBe("d2");
    expect(
      landedDocumentOf({
        status: "pending",
        landed: [],
        targetType: "document",
        targetId: "d2",
      })
    ).toBeNull();
  });
});

// ─── The entity layer ───────────────────────────────────────────────────────

/** A stand-in for a surface's value reader: the render kind and the raw value. */
const VALUES: ObjectLayerValues<string> = {
  read: (kind, raw) =>
    raw === null || raw === undefined || raw === ""
      ? null
      : `${kind}:${String(raw)}`,
  wide: (value) => !!value && value.length > 40,
};

const def = (
  slug: string,
  valueType: string,
  extra: Partial<EffectivePropertyDef> = {}
) => ({ slug, valueType, ...extra }) as unknown as EffectivePropertyDef;

const DEFS = [
  def("owner", "string", { displayOrder: 1 }),
  def("website", "url", { displayOrder: 2 }),
  def("size", "string", { displayOrder: 3 }),
  def("fax", "string", { displayOrder: 4 }),
  def("industry", "string", { displayOrder: 5 }),
  def("city", "string", { displayOrder: 6 }),
  def("country", "string", { displayOrder: 7 }),
  def("founded", "string", { displayOrder: 8 }),
  def("status", "string", {
    displayOrder: 9,
    constraints: { enum: ["prospect", "client"] },
  } as Partial<EffectivePropertyDef>),
];

const LIVE: TargetRead = {
  state: "entity",
  title: "Acme Corp",
  properties: {
    status: "prospect",
    owner: "Léa",
    website: "acme.net",
    fax: "+33 1 23",
    industry: "Robots",
    city: "Lyon",
    country: "France",
    founded: "1999",
  },
};

const field = (
  key: string,
  op: ObjectRecordField<string>["op"],
  before: string | null | undefined,
  after: string | null | undefined,
  stale = false
): ObjectRecordField<string> => ({
  key,
  label: key.replace("properties.", ""),
  op,
  before,
  after,
  stale,
  wide: false,
});

const record = (
  op: ObjectRecord<string>["op"],
  fields: ObjectRecordField<string>[]
): ObjectRecord<string> => ({
  ref: "single",
  title: "Acme Corp",
  kind: "company",
  op,
  fields,
});

const UPDATE = (stale = false) =>
  record("update", [
    field("properties.website", "change", "acme.io", "acme.com", stale),
    field("properties.size", "add", undefined, "51-200"),
    field("properties.fax", "remove", "+33 1 23", null),
  ]);

describe("an update drawn on the entity", () => {
  it("marks each change, keeps every change in view and the page's order", () => {
    const view = readObjectLayer(
      { record: UPDATE(), entity: true, definitions: DEFS, target: LIVE },
      VALUES
    );
    const changed = view.rows.filter((r) => r.mark !== "same");
    expect(changed.map((r) => [r.key, r.mark])).toEqual([
      ["properties.website", "change"],
      ["properties.size", "add"],
      ["properties.fax", "remove"],
    ]);
    // The status leads (the page's hero), then the declared order.
    expect(view.rows[0]?.key).toBe("properties.status");
    expect(view.corner).toEqual({ op: "update", changes: 3 });
    expect(view.live).toBe("read");
  });

  it("draws the first unchanged fields plain and folds the rest, never a change", () => {
    const view = readObjectLayer(
      { record: UPDATE(), entity: true, definitions: DEFS, target: LIVE },
      VALUES
    );
    const same = view.rows.filter((r) => r.mark === "same");
    expect(same).toHaveLength(UNCHANGED_FIELDS_SHOWN);
    expect(same.every((r) => r.before === undefined)).toBe(true);
    expect(view.more.length).toBeGreaterThan(0);
    expect(view.more.every((r) => r.mark === "same")).toBe(true);
  });

  it("a field that moved since it was asked carries its value now, read by the surface", () => {
    const view = readObjectLayer(
      { record: UPDATE(true), entity: true, definitions: DEFS, target: LIVE },
      VALUES
    );
    const website = view.rows.find((r) => r.key === "properties.website")!;
    expect(website.stale).toBe(true);
    expect(website.now).toMatch(/acme\.net$/);
  });

  it("a reader who cannot open it sees only what the request sets", () => {
    const view = readObjectLayer(
      {
        record: UPDATE(true),
        entity: true,
        definitions: DEFS,
        target: { state: "hidden" },
      },
      VALUES
    );
    expect(view.beforeHidden).toBe(true);
    expect(view.rows.every((r) => r.before === undefined)).toBe(true);
    expect(view.rows.some((r) => r.stale || r.now !== null)).toBe(false);
    expect(view.rows.some((r) => r.mark === "same")).toBe(false);
    expect(view.live).toBe("none");
  });

  it("a failed read is said, its unchanged fields not drawn as if it had none", () => {
    const view = readObjectLayer(
      {
        record: UPDATE(),
        entity: true,
        definitions: DEFS,
        target: { state: "error" },
      },
      VALUES
    );
    expect(view.live).toBe("failed");
    expect(view.rows.some((r) => r.mark === "same")).toBe(false);
    expect(
      readObjectLayer(
        {
          record: UPDATE(),
          entity: true,
          definitions: DEFS,
          target: { state: "loading" },
        },
        VALUES
      ).live
    ).toBe("loading");
  });
});

describe("the other ops", () => {
  it("a create: every value plain, nothing read", () => {
    const view = readObjectLayer(
      {
        record: record("create", [
          field("properties.owner", "add", null, "Léa"),
        ]),
        entity: true,
        definitions: DEFS,
        target: null,
      },
      VALUES
    );
    expect(view.rows.map((r) => r.mark)).toEqual(["new"]);
    expect(view.corner).toEqual({ op: "create" });
    expect(view.live).toBe("none");
  });

  it("a delete: every value struck, nothing unchanged", () => {
    const view = readObjectLayer(
      {
        record: record("delete", [
          field("properties.owner", "remove", "Léa", null),
          field("properties.city", "remove", "Lyon", null),
        ]),
        entity: true,
        definitions: DEFS,
        target: LIVE,
      },
      VALUES
    );
    expect(view.rows.map((r) => r.mark)).toEqual(["remove", "remove"]);
    expect(view.corner).toEqual({ op: "delete" });
  });

  it("a move: the pair in the status slot, the status row it replaces dropped", () => {
    const move = {
      from: { key: "prospect" },
      to: { key: "client" },
    } as unknown as StatusMoveView;
    const view = readObjectLayer(
      {
        record: null,
        ref: "single",
        name: " Acme Corp ",
        kind: "company",
        move,
        entity: true,
        definitions: DEFS,
        target: LIVE,
      },
      VALUES
    );
    expect(view.op).toBe("move");
    expect(view.move).toBe(move);
    expect(view.title).toBe("Acme Corp");
    expect(view.corner).toEqual({ op: "move" });
    expect(
      [...view.rows, ...view.more].some((r) => r.key === "properties.status")
    ).toBe(false);
  });

  it("another object's record keeps its own order, capped", () => {
    const fields = Array.from({ length: RECORD_FIELDS_SHOWN + 3 }, (_, i) =>
      field(`step${i}`, "add", undefined, `s${i}`)
    );
    const view = readObjectLayer(
      { record: record("create", fields), entity: false },
      VALUES
    );
    expect(view.rows.map((r) => r.key).slice(0, 2)).toEqual(["step0", "step1"]);
    expect(view.rows).toHaveLength(RECORD_FIELDS_SHOWN);
    expect(view.more).toHaveLength(3);
    expect(view.live).toBe("none");
  });
});

describe("the read of the object as it is now", () => {
  const base = { enabled: true, isLoading: false, error: null, data: null };
  it("refused or not found: the reader cannot open it", () => {
    for (const code of ["FORBIDDEN", "NOT_FOUND"]) {
      expect(targetReadOf({ ...base, error: { data: { code } } })).toEqual({
        state: "hidden",
      });
    }
  });
  it("any other failure is a failed read; nothing read when not asked", () => {
    expect(targetReadOf({ ...base, error: { data: null } })).toEqual({
      state: "error",
    });
    expect(targetReadOf({ ...base, enabled: false })).toBeNull();
    expect(targetReadOf({ ...base, isLoading: true })).toEqual({
      state: "loading",
    });
    // Not answered yet (pending, no fetch started): not a failed read.
    expect(targetReadOf({ ...base, data: undefined })).toEqual({
      state: "loading",
    });
    // An answer with no entity in it is one.
    expect(targetReadOf({ ...base, data: {} })).toEqual({ state: "error" });
    expect(
      targetReadOf({
        ...base,
        data: { entity: { title: "  ", properties: null } },
      })
    ).toEqual({ state: "entity", title: null, properties: {} });
  });
});

describe("a capture's items", () => {
  const items = [
    { ref: "e0", op: "create", source: "entities" },
    { ref: "e1", op: "create", source: "entities" },
    { ref: "s0", op: "create", source: "skills" },
  ];
  const ops = [{ op: "create_entity" }, { op: "create_entity" }];

  it("a new record of a pending capture of several items may be left out", () => {
    expect([
      ...leaveOutRefs({ pending: true, operations: ops, items }),
    ]).toEqual(["e0", "e1"]);
  });
  it("an update of an existing record may be left out too, never another kind's", () => {
    // Finding 58fee15d: an import's name-matched text update is filed left
    // out; the person puts it back from its card.
    const withUpdates = [
      ...items,
      { ref: "src3~text", op: "update", source: "updates" },
      { ref: "u-skill", op: "update", source: "updates" },
    ];
    const updateOps = [
      ...ops,
      { op: "update_entity", ref: "src3~text", entityId: "x", patch: {} },
      { op: "update_skill", ref: "u-skill", skillId: "y", patch: {} },
    ];
    expect([
      ...leaveOutRefs({
        pending: true,
        operations: updateOps,
        items: withUpdates,
      }),
    ]).toEqual(["e0", "e1", "src3~text"]);
  });
  it("never once decided, in a connected plan, or when it is the only item", () => {
    expect(leaveOutRefs({ pending: false, operations: ops, items }).size).toBe(
      0
    );
    expect(
      leaveOutRefs({
        pending: true,
        operations: [...ops, { op: "create_session" }],
        items,
      }).size
    ).toBe(0);
    expect(
      leaveOutRefs({ pending: true, operations: ops, items: [items[0]!] }).size
    ).toBe(0);
  });
  it("reads what was left out from the stored dispositions", () => {
    expect([
      ...leftOutRefs({
        dispositions: {
          e0: { status: "reject" },
          e1: { status: "accept" },
        },
      }),
    ]).toEqual(["e0"]);
    expect(leftOutRefs(null).size).toBe(0);
  });
});

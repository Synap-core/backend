/**
 * The rules of a pending request drawn ON its object (wave 7 slice 2, design
 * fe9803a4 §2.4): field order by the kind's plan, the marks per op, the
 * unchanged fields folded past a few, drift with the value now, the read
 * floor (F7), and which capture items a person may leave out.
 */
import { describe, expect, it } from "vitest";
import type { EffectivePropertyDef } from "@synap-core/types/property-render";
import type { StatusMoveView } from "@synap-core/types/proposals/readings";
import { proposedRecord } from "./proposal-record-model";
import {
  UNCHANGED_FIELDS_SHOWN,
  leaveOutRefs,
  leftOutRefs,
  objectLayerOf,
  targetReadOf,
  type TargetRead,
} from "./proposed-object-model";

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

const update = (drift: "unchanged" | "changed_since" = "unchanged") =>
  proposedRecord({
    action: "update",
    targetName: "Acme Corp",
    kind: "company",
    definitions: DEFS,
    changes: [
      {
        path: "properties.website",
        label: "Website",
        operation: "update",
        before: "https://acme.io",
        after: "https://acme.com",
        drift,
      },
      {
        path: "properties.size",
        label: "Size",
        operation: "create",
        after: "51-200",
      },
      {
        path: "properties.fax",
        label: "Fax",
        operation: "delete",
        before: "+33 1 23",
      },
    ],
  })!;

describe("an update drawn on the entity", () => {
  it("marks each change, keeps every change in view and the page's order", () => {
    const view = objectLayerOf({
      record: update(),
      entity: true,
      definitions: DEFS,
      target: LIVE,
    });
    const marks = Object.fromEntries(view.rows.map((r) => [r.key, r.mark]));
    expect(marks["properties.website"]).toBe("change");
    expect(marks["properties.size"]).toBe("add");
    expect(marks["properties.fax"]).toBe("remove");
    // The status leads (the plan's hero), then the declared order.
    expect(view.rows[0]!.key).toBe("properties.status");
    const keys = view.rows.map((r) => r.key);
    expect(keys.indexOf("properties.owner")).toBeLessThan(
      keys.indexOf("properties.website")
    );
    expect(view.corner).toEqual({ op: "update", changes: 3 });
    expect(view.live).toBe("read");
  });

  it("draws the first unchanged fields plain and folds the rest, never a change", () => {
    const view = objectLayerOf({
      record: update(),
      entity: true,
      definitions: DEFS,
      target: LIVE,
    });
    const same = view.rows.filter((r) => r.mark === "same");
    expect(same).toHaveLength(UNCHANGED_FIELDS_SHOWN);
    expect(view.more.length).toBeGreaterThan(0);
    expect(view.more.every((r) => r.mark === "same")).toBe(true);
    // The live value of a changed field is not drawn a second time.
    expect(
      [...view.rows, ...view.more].filter((r) => r.key === "properties.website")
    ).toHaveLength(1);
  });

  it("a field that moved since it was asked carries its value now", () => {
    const view = objectLayerOf({
      record: update("changed_since"),
      entity: true,
      definitions: DEFS,
      target: LIVE,
    });
    const website = view.rows.find((r) => r.key === "properties.website")!;
    expect(website.stale).toBe(true);
    expect(website.now).toMatchObject({ kind: "text", text: "acme.net" });
  });

  it("a reader who cannot open it sees only what the request sets", () => {
    const view = objectLayerOf({
      record: update("changed_since"),
      entity: true,
      definitions: DEFS,
      target: { state: "hidden" },
    });
    expect(view.beforeHidden).toBe(true);
    expect(view.rows.every((r) => r.before === undefined)).toBe(true);
    expect(view.rows.every((r) => !r.stale && r.now === null)).toBe(true);
    expect(view.rows.some((r) => r.mark === "same")).toBe(false);
    expect(view.more).toHaveLength(0);
    expect(view.live).toBe("none");
  });

  it("a failed read is said, its unchanged fields not drawn as if it had none", () => {
    const view = objectLayerOf({
      record: update(),
      entity: true,
      definitions: DEFS,
      target: { state: "error" },
    });
    expect(view.live).toBe("failed");
    expect(view.rows.some((r) => r.mark === "same")).toBe(false);
  });
});

describe("the other ops", () => {
  it("a create: every value plain", () => {
    const record = proposedRecord({
      action: "create",
      kind: "company",
      definitions: DEFS,
      changes: [
        { path: "title", label: "", operation: "create", after: "Acme" },
        {
          path: "properties.city",
          label: "",
          operation: "create",
          after: "Lyon",
        },
      ],
    })!;
    const view = objectLayerOf({ record, entity: true, definitions: DEFS });
    expect(view.rows.map((r) => r.mark)).toEqual(["new"]);
    expect(view.corner).toEqual({ op: "create" });
    expect(view.live).toBe("none");
  });

  it("a delete: every value struck, nothing unchanged", () => {
    const record = proposedRecord({
      action: "delete",
      targetName: "Acme Corp",
      kind: "company",
      definitions: DEFS,
      changes: [
        {
          path: "properties.city",
          label: "City",
          operation: "delete",
          before: "Lyon",
        },
      ],
    })!;
    const view = objectLayerOf({
      record,
      entity: true,
      definitions: DEFS,
      target: LIVE,
    });
    expect(view.op).toBe("delete");
    expect(view.rows.map((r) => r.mark)).toEqual(["remove"]);
    expect(view.corner).toEqual({ op: "delete" });
  });

  it("a move: the pair in the status slot, the status row it replaces dropped", () => {
    const move: StatusMoveView = {
      from: {
        key: "prospect",
        label: "Prospect",
        category: null,
        tone: "muted",
      },
      to: { key: "client", label: "Client", category: null, tone: "muted" },
      final: false,
    } as unknown as StatusMoveView;
    const view = objectLayerOf({
      record: null,
      move,
      name: "Acme Corp",
      kind: "company",
      entity: true,
      definitions: DEFS,
      target: LIVE,
    });
    expect(view.op).toBe("move");
    expect(view.move).toBe(move);
    expect(view.title).toBe("Acme Corp");
    expect(view.corner).toEqual({ op: "move" });
    const all = [...view.rows, ...view.more];
    expect(all.some((r) => r.key === "properties.status")).toBe(false);
    expect(all.some((r) => r.key === "properties.owner")).toBe(true);
  });

  it("another object's record keeps its own order, capped", () => {
    const record = proposedRecord({
      action: "create",
      kind: "automation",
      changes: Array.from({ length: 12 }, (_, i) => ({
        path: `step${i}`,
        label: `Step ${i}`,
        operation: "create" as const,
        after: `do ${i}`,
      })),
    })!;
    const view = objectLayerOf({ record, entity: false });
    expect(view.rows.map((r) => r.key).slice(0, 2)).toEqual(["step0", "step1"]);
    expect(view.rows.length + view.more.length).toBe(12);
    expect(view.more.length).toBeGreaterThan(0);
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

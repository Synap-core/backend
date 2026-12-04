/**
 * The rules of a pending request drawn ON its object (wave 7 slice 2, design
 * fe9803a4 §2.4), through pod admin's binding of the shared model (its own
 * record and value reader): field order by the kind's plan, the marks per op,
 * the unchanged fields folded past a few, drift with the value now, the read
 * floor (F7). The read of the object and the capture items are tested with
 * the model, `@synap-core/types/proposals/readings` `object.test.ts`.
 */
import { describe, expect, it } from "vitest";
import type { EffectivePropertyDef } from "@synap-core/types/property-render";
import type { StatusMoveView } from "@synap-core/types/proposals/readings";
import { proposedRecord } from "./proposal-record-model";
import {
  UNCHANGED_FIELDS_SHOWN,
  objectLayerOf,
  proposedFrameState,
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

describe("proposedFrameState: the change handed to the entity's renderer (contract v9)", () => {
  const LIVE: TargetRead = {
    state: "entity",
    title: "Acme Corp",
    properties: { website: "https://old.example", fax: "FAX-OLD" },
  };
  const CHANGES = [
    {
      path: "properties.website",
      label: "Website",
      operation: "update" as const,
      before: "https://old.example",
      after: "https://acme.example",
      drift: "unchanged" as const,
    },
    {
      path: "properties.size",
      label: "Size",
      operation: "create" as const,
      after: "50",
    },
    {
      path: "properties.fax",
      label: "Fax",
      operation: "delete" as const,
      before: "FAX-OLD",
      drift: "changed_since" as const,
    },
  ];

  it("carries exactly the fields the request sets, raw, with their befores", () => {
    expect(
      proposedFrameState({
        changes: CHANGES,
        op: "update",
        move: null,
        target: LIVE,
      })
    ).toEqual({
      op: "update",
      fields: [
        {
          path: "properties.website",
          op: "change",
          before: "https://old.example",
          after: "https://acme.example",
          drift: "unchanged",
        },
        {
          path: "properties.size",
          op: "add",
          after: "50",
          drift: "unknown",
        },
        {
          path: "properties.fax",
          op: "remove",
          before: "FAX-OLD",
          drift: "changed_since",
        },
      ],
    });
  });

  it("a delete removes every field it lists; a move carries its status keys", () => {
    const removed = proposedFrameState({
      changes: [CHANGES[0]!],
      op: "delete",
      move: null,
      target: LIVE,
    });
    expect(removed?.fields).toEqual([
      {
        path: "properties.website",
        op: "remove",
        before: "https://old.example",
        drift: "unchanged",
      },
    ]);
    const moved = proposedFrameState({
      // The request's own keys, never an entity field.
      changes: [{ path: "to", label: "To", operation: "set", after: "client" }],
      op: "move",
      move: {
        from: {
          key: "prospect",
          label: "Prospect",
          category: null,
          tone: "neutral",
        },
        to: { key: "client", label: "Client", category: null, tone: "neutral" },
        final: false,
      } as unknown as StatusMoveView,
      target: LIVE,
    });
    expect(moved).toEqual({
      op: "move",
      fields: [],
      move: { from: "prospect", to: "client", final: false },
    });
  });

  it("nothing for a reader who cannot read the object, a read not answered, a decided request or a create", () => {
    for (const target of [
      { state: "hidden" },
      { state: "error" },
      { state: "loading" },
      null,
    ] as Array<TargetRead | null>) {
      expect(
        proposedFrameState({
          changes: CHANGES,
          op: "update",
          move: null,
          target,
        })
      ).toBeNull();
    }
    expect(
      proposedFrameState({
        changes: CHANGES,
        op: "create",
        move: null,
        target: LIVE,
      })
    ).toBeNull();
  });
});

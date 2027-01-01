/**
 * What a capture or a graph that stopped part-way landed, what could not be
 * filed and what waits, read from the pod's record (`data.materialized`, in
 * the shapes `stamp-materialized.ts` stamps). Moved from pod admin
 * (`stopped-graph-model.test.ts`) and the desktop's copy (app-bases
 * `proposal-types/stoppedGraph.test.ts`) on 4 Dec 2026: one model, one test.
 */
import { describe, expect, it } from "vitest";
import { notAppliedReport, stoppedGraphReport } from "./stopped-graph.js";

const CONTENT_OS = "33333333-3333-4333-8333-333333333333";
const RESEARCH = "44444444-4444-4444-8444-444444444444";
const KIND_MISSING = {
  profileSlug: "source",
  kindName: "Source",
  workspaceId: CONTENT_OS,
  workspaceName: "Content OS",
  foundIn: [{ workspaceId: RESEARCH, name: "Research" }],
};
const REASON = "Couldn't file it: the kind isn't available in Content OS.";

/** The record the pod stamps on a capture that filed part of itself (backend#1560). */
const PARTIAL_CAPTURE = {
  operations: [
    {
      op: "create_entity",
      ref: "note",
      profileSlug: "note",
      title: "How open-source products make money",
    },
    {
      op: "create_entity",
      ref: "src",
      profileSlug: "source",
      title: "Open Source + AI is Creating Millionaires",
    },
    {
      op: "create_entity",
      ref: "proj",
      profileSlug: "project",
      title: "Synap open-source launch",
      existingEntityId: "e-proj",
    },
    {
      op: "create_entity",
      ref: "link",
      profileSlug: "link",
      title: "github.com/synap",
    },
    {
      op: "create_relation",
      sourceRef: "src",
      targetRef: "proj",
      type: "relates_to",
    },
  ],
  failure: { errorClass: "kind_missing", kindMissing: KIND_MISSING },
  materialized: {
    opCount: 5,
    byOp: {
      note: { op: "create_entity", entityId: "e-note", linked: false },
      proj: { op: "create_entity", entityId: "e-proj", linked: true },
      link: { op: "create_entity", entityId: "e-link", linked: false },
    },
    failedOp: {
      key: "src",
      opIndex: 1,
      title: "Open Source + AI is Creating Millionaires",
      reason: REASON,
      errorClass: "kind_missing",
    },
    failedOps: [
      {
        key: "src",
        opIndex: 1,
        title: "Open Source + AI is Creating Millionaires",
        reason: REASON,
        errorClass: "kind_missing",
        kindMissing: KIND_MISSING,
      },
    ],
    waiting: [
      {
        key: "src->proj:relates_to",
        opIndex: 4,
        op: "create_relation",
        on: ["src"],
      },
    ],
    notRun: [],
    skipped: [],
  },
};

/**
 * The pod's record of a graph that stopped part-way, in the shape
 * `runMaterializationUnderReceipt` stamps it (`buildStoppedRunRecord`), for
 * the live case of proposal e8fc00d6: an existing audience linked, three pain
 * points filed, the trend refused (its kind lives in Ecosystem), the six
 * links never tried.
 */
const STOPPED_RUN = {
  operations: [
    { op: "create_entity", ref: "aud", title: "aud", existingEntityId: "a-1" },
    { op: "create_entity", ref: "p1", title: "Stale facts kept" },
    { op: "create_entity", ref: "p2", title: "Deletes leak" },
    { op: "create_entity", ref: "p3", title: "No portable memory" },
    { op: "create_entity", ref: "t", title: "Users demand deletion" },
    {
      op: "create_relation",
      sourceRef: "p1",
      targetRef: "aud",
      type: "relates_to",
    },
  ],
  materialized: {
    entityIds: ["e-1", "e-2", "e-3"],
    opCount: 6,
    byOp: {
      aud: { op: "create_entity", entityId: "a-1", linked: true },
      p1: { op: "create_entity", entityId: "e-1", linked: false },
      p2: { op: "create_entity", entityId: "e-2", linked: false },
      p3: { op: "create_entity", entityId: "e-3", linked: false },
    },
    failedOp: {
      key: "t",
      opIndex: 4,
      op: "create_entity",
      title: "Users demand deletion",
      reason:
        "Couldn't file it — the kind \"Trend\" isn't available in Foundation.",
      errorClass: "kind_missing",
    },
    notRun: [{ key: "p1->aud:relates_to", opIndex: 5, op: "create_relation" }],
    skipped: [],
  },
  failure: {
    errorClass: "kind_missing",
    kindMissing: {
      profileSlug: "trend",
      kindName: "Trend",
      workspaceId: "ws-f",
      workspaceName: "Foundation",
      foundIn: [{ workspaceId: "ws-e", name: "Ecosystem" }],
    },
  },
};
/** The pod's review graph resolves the linked record's real title. */
const STOPPED_GRAPH = {
  entities: [{ ref: "aud", title: "BYOA technical operators" }],
};

describe("stoppedGraphReport", () => {
  it("counts what landed, what could not be filed and what waits", () => {
    const r = stoppedGraphReport({ data: PARTIAL_CAPTURE })!;
    expect(r).toMatchObject({
      total: 5,
      filed: 3,
      couldNot: 1,
      waitingCount: 1,
      notTried: 0,
    });
    expect(
      r.landed.map((i) => [i.label, i.entityId, i.linked ?? false])
    ).toEqual([
      ["How open-source products make money", "e-note", false],
      ["Synap open-source launch", "e-proj", true],
      ["github.com/synap", "e-link", false],
    ]);
    expect(r.failedItems).toEqual([
      {
        key: "src",
        label: "Open Source + AI is Creating Millionaires",
        reason: REASON,
        kindMissing: {
          kind: "Source",
          space: "Content OS",
          elsewhere: ["Research"],
        },
      },
    ]);
    expect(r.waiting).toEqual([
      {
        key: "src->proj:relates_to",
        label:
          "Open Source + AI is Creating Millionaires → Synap open-source launch",
        on: ["src"],
      },
    ]);
  });

  it("an older run that recorded only its first failure still names it", () => {
    const { failedOps: _dropped, ...older } = PARTIAL_CAPTURE.materialized;
    const r = stoppedGraphReport({
      data: { ...PARTIAL_CAPTURE, materialized: older },
    })!;
    expect(r.failedItems.map((i) => [i.key, i.kindMissing?.kind])).toEqual([
      ["src", "Source"],
    ]);
  });

  it("is null for anything that is not a stopped graph", () => {
    expect(
      stoppedGraphReport({ data: { failure: { errorClass: "transient" } } })
    ).toBeNull();
    expect(stoppedGraphReport({ data: null })).toBeNull();
  });
});

describe("a run recorded with only its first failure (proposal e8fc00d6)", () => {
  it("lists the filed records by title, linkable, the linked one by its real title", () => {
    const report = stoppedGraphReport({
      data: STOPPED_RUN,
      graph: STOPPED_GRAPH,
    })!;
    expect(report).toMatchObject({
      total: 6,
      filed: 4,
      couldNot: 1,
      notTried: 1,
      waitingCount: 0,
    });
    expect(report.landed).toEqual([
      {
        key: "aud",
        label: "BYOA technical operators",
        entityId: "a-1",
        linked: true,
      },
      { key: "p1", label: "Stale facts kept", entityId: "e-1" },
      { key: "p2", label: "Deletes leak", entityId: "e-2" },
      { key: "p3", label: "No portable memory", entityId: "e-3" },
    ]);
    expect(report.failed).toMatchObject({
      key: "t",
      label: "Users demand deletion",
    });
    expect(report.notRun).toEqual([
      {
        key: "p1->aud:relates_to",
        label: "Stale facts kept → BYOA technical operators",
      },
    ]);
  });

  it("names the missing kind, its space and where it exists", () => {
    const report = stoppedGraphReport({ data: STOPPED_RUN })!;
    expect(report.kindMissing).toEqual({
      kind: "Trend",
      space: "Foundation",
      elsewhere: ["Ecosystem"],
    });
    expect(report.failedItems[0]?.kindMissing).toEqual(report.kindMissing);
  });

  it("is absent for a failure that is not a stopped graph", () => {
    // The placeholder a receipt is inserted with, and an older failed row.
    expect(
      stoppedGraphReport({ data: { materialized: { entityIds: [] } } })
    ).toBeNull();
    expect(stoppedGraphReport({ data: null })).toBeNull();
  });
});

describe("notAppliedReport — what an approved request did not apply", () => {
  const data = {
    operations: [
      { op: "create_entity", ref: "note", title: "Visit report" },
      { op: "create_entity", ref: "other", title: "Other SA" },
      { op: "update_entity", ref: "bob", entityId: "e-bob" },
    ],
    materialized: {
      receipt: [
        { key: "note", opIndex: 0, op: "create_entity", state: "landed" },
        {
          key: "other",
          opIndex: 1,
          op: "create_entity",
          state: "linked",
          notApplied: ["Its lead stage did not move to won: no order."],
        },
        {
          key: "bob",
          opIndex: 2,
          op: "update_entity",
          state: "skipped",
          reason: "The record was deleted.",
        },
      ],
    },
  };

  it("names each part that did not apply, with its reason, in plan order", () => {
    expect(notAppliedReport({ data })).toEqual([
      {
        key: "other",
        label: "Other SA",
        reason: "Its lead stage did not move to won: no order.",
      },
      { key: "bob", label: "bob", reason: "The record was deleted." },
    ]);
  });

  it("everything applied, or no receipt: nothing to say", () => {
    expect(
      notAppliedReport({
        data: {
          materialized: {
            receipt: [{ key: "n", op: "create_entity", state: "landed" }],
          },
        },
      })
    ).toEqual([]);
    expect(notAppliedReport({ data: {} })).toEqual([]);
    expect(notAppliedReport({ data: null })).toEqual([]);
  });
});

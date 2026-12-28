/**
 * THE APPLY RECEIPT — `data.materialized.receipt` says how EVERY op of the
 * plan ended: `landed`, `linked`, `skipped` (why), or `not_run` (why).
 *
 * Seam: the real materializer over in-memory doors, then the real record
 * builders and the one writer (`stampMaterialized`) over a fake update. The
 * approve door itself needs Postgres and is not driven here.
 */

import { describe, it, expect } from "vitest";
import { TRPCError } from "@trpc/server";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { applyGraphDispositions } from "../../routers/proposals/graph-dispositions.js";
import {
  materializeCompositeGraph,
  type MaterializeResult,
} from "../../utils/materialize-composite.js";
import {
  buildMaterializedRecord,
  mergeMaterializedRecords,
  resumeStoppedOperations,
  stampMaterialized,
  stoppedRunRecordOf,
  type CompleteMaterializedRecord,
} from "./stamp-materialized.js";

const KNOWN = "11111111-1111-4111-8111-111111111111";

const MIXED = [
  { op: "create_workspace", ref: "w", name: "Studio" },
  { op: "create_skill", ref: "s", name: "Edit", body: "…", scope: "user" },
  { op: "create_entity", ref: "a", profileSlug: "note", title: "First" },
  {
    op: "create_entity",
    ref: "b",
    profileSlug: "company",
    title: "Known",
    existingEntityId: KNOWN,
  },
  { op: "create_entity", ref: "c", profileSlug: "note", title: "Broken" },
  { op: "create_entity", ref: "d", profileSlug: "note", title: "After" },
  { op: "create_relation", sourceRef: "a", targetRef: "b", type: "about" },
] as unknown as CompositeProposalOperation[];

/** A drizzle error, as tRPC re-throws it out of a procedure: same message. */
function databaseError(): TRPCError {
  const cause = Object.assign(
    new Error('Failed query: select "id" from "relations"\nparams: secret'),
    { query: 'select "id" from "relations"' }
  );
  return new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause });
}

/** In-memory doors. `broken`: the skill and the entity "Broken" are refused. */
function apply(
  operations: CompositeProposalOperation[],
  { broken = false, spaceExists = false } = {}
): Promise<MaterializeResult> {
  let n = 0;
  return materializeCompositeGraph(
    operations,
    {
      create: async (input: { title?: string }) => {
        if (broken && input.title === "Broken") throw new Error("refused");
        return { status: "created", id: `ent-${++n}` };
      },
    } as never,
    {
      create: async (input: { type: string }) => {
        if (input.type === "unknown") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Unknown relation type",
          });
        }
        if (input.type === "database") throw databaseError();
        return input.type === "already"
          ? { status: "exists", id: "rel-old" }
          : { status: "created", id: `rel-${++n}` };
      },
    } as never,
    undefined,
    {
      workspaceCaller: {
        create: async () => ({ id: "space-1", linked: spaceExists }),
      },
      skillCaller: {
        create: async () => {
          if (broken) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "the slug is taken",
            });
          }
          return { id: "skill-1" };
        },
      },
    } as never
  );
}

/** A connected plan whose session step is refused, after its project landed. */
async function failedPlan(
  notCompensated: Array<{ kind: string; id: string; reason: string }> = [],
  older: CompleteMaterializedRecord = { entityIds: [] }
): Promise<CompleteMaterializedRecord> {
  const err = await materializeCompositeGraph(
    [
      { op: "create_project", ref: "p", name: "Launch" },
      { op: "create_session", ref: "s0", goal: "Plan it" },
      { op: "create_session", ref: "s1", goal: "Do it" },
    ] as unknown as CompositeProposalOperation[],
    {} as never,
    {} as never,
    undefined,
    {
      planCallers: {
        projectCaller: {
          create: async () => ({ id: "project-1", linked: false }),
        },
        sessionCaller: {
          create: async () => {
            throw databaseError();
          },
        },
        compensate: async () => ({ undone: {}, notCompensated }),
      },
    } as never
  ).then(
    () => null,
    (e: unknown) => e
  );
  // What `runMaterializationUnderReceipt` stores for an auto-applied plan.
  return stoppedRunRecordOf(
    err,
    { errorClass: "unknown" } as never,
    "It could not be filed.",
    older
  )!;
}

async function stoppedRecord(): Promise<CompleteMaterializedRecord> {
  const err = await apply(MIXED, { broken: true }).then(
    () => null,
    (e: unknown) => e
  );
  const record = stoppedRunRecordOf(
    err,
    { errorClass: "unknown" } as never,
    "It could not be filed.",
    undefined
  );
  expect(record).toBeDefined();
  return record!;
}

const states = (record: CompleteMaterializedRecord) =>
  record.receipt?.map((e) => [e.key, e.state]);

describe("the apply receipt", () => {
  it("a stopped run names every op, with one end state and its reason", async () => {
    const record = await stoppedRecord();
    const earlier = 'An earlier step failed: "Broken".';
    expect(record.receipt).toEqual([
      { key: "w", opIndex: 0, op: "create_workspace", state: "landed" },
      {
        key: "s",
        opIndex: 1,
        op: "create_skill",
        state: "skipped",
        reason: "the slug is taken",
      },
      { key: "a", opIndex: 2, op: "create_entity", state: "landed" },
      { key: "b", opIndex: 3, op: "create_entity", state: "linked" },
      {
        key: "c",
        opIndex: 4,
        op: "create_entity",
        state: "not_run",
        reason: "It could not be filed.",
        failed: true,
      },
      {
        key: "d",
        opIndex: 5,
        op: "create_entity",
        state: "not_run",
        reason: earlier,
      },
      {
        key: "a->b:about",
        opIndex: 6,
        op: "create_relation",
        state: "not_run",
        reason: earlier,
      },
    ]);
    // The stopped-run lists agree with it: the space landed and the refused
    // skill was left out, so neither reads as "not run".
    expect(record.notRun?.map((o) => o.key)).toEqual(["d", "a->b:about"]);
    expect(record.skipped?.map((o) => o.key)).toEqual(["s"]);
    expect(record.failedOp?.key).toBe("c");
  });

  it("a fully successful run stores the receipt with the proposal, and is not read as stopped", async () => {
    const operations = [
      MIXED[2],
      MIXED[3],
      MIXED[6],
    ] as CompositeProposalOperation[];
    const written: Array<{ data: Record<string, any> }> = [];
    const fakeDb = {
      update: () => ({
        set: (value: { data: Record<string, any> }) => {
          written.push(value);
          return { where: async () => undefined };
        },
      }),
    };
    await stampMaterialized({
      proposalId: "proposal-1",
      record: buildMaterializedRecord(await apply(operations)),
      baseData: { operations },
      database: fakeDb as never,
    });
    const stored = written[0]!.data.materialized;
    expect(stored.receipt).toEqual([
      { key: "a", opIndex: 0, op: "create_entity", state: "landed" },
      { key: "b", opIndex: 1, op: "create_entity", state: "linked" },
      { key: "a->b:about", opIndex: 2, op: "create_relation", state: "landed" },
    ]);
    expect(stored.opCount).toBeUndefined();
  });

  it("says how each connection ended when the run completed", async () => {
    const edge = (targetRef: string, type: string) => ({
      op: "create_relation",
      sourceRef: "a",
      targetRef,
      type,
    });
    const record = buildMaterializedRecord(
      await apply([
        MIXED[2],
        MIXED[3],
        edge("b", "already"),
        edge("b", "unknown"),
        edge("a", "about"),
      ] as CompositeProposalOperation[])
    );
    expect(record.receipt?.slice(2)).toEqual([
      expect.objectContaining({ opIndex: 2, state: "linked" }),
      expect.objectContaining({
        opIndex: 3,
        state: "skipped",
        reason: "Unknown relation type",
      }),
      expect.objectContaining({
        opIndex: 4,
        state: "skipped",
        reason: "It would connect a record to itself.",
      }),
    ]);
  });

  it("an op the reviewer left out is on the receipt, at its place in the plan", async () => {
    const operations = [
      MIXED[4],
      MIXED[2],
      { op: "create_relation", sourceRef: "a", targetRef: "c", type: "about" },
      MIXED[5],
    ] as CompositeProposalOperation[];
    const keptIndexes: number[] = [];
    const kept = applyGraphDispositions(
      operations,
      { c: { status: "reject" } },
      keptIndexes
    );
    expect(keptIndexes).toEqual([1, 3]);
    const record = buildMaterializedRecord(await apply(kept), {
      reviewed: { operations, keptIndexes },
    });
    expect(states(record)).toEqual([
      ["c", "skipped"],
      ["a", "landed"],
      ["a->c:about", "skipped"],
      ["d", "landed"],
    ]);
    expect(record.receipt?.map((e) => e.opIndex)).toEqual([0, 1, 2, 3]);
  });

  it("a retry keeps `landed` for what the first attempt made, `linked` for what it matched", async () => {
    const first = await stoppedRecord();
    const again = await apply(resumeStoppedOperations(MIXED, first), {
      spaceExists: true,
    });
    const merged = mergeMaterializedRecords(
      first,
      buildMaterializedRecord(again)
    );
    expect(states(merged)).toEqual([
      ["w", "landed"],
      ["s", "landed"],
      ["a", "landed"],
      ["b", "linked"],
      ["c", "landed"],
      ["d", "landed"],
      ["a->b:about", "landed"],
    ]);
    expect(merged.failedOp).toBeUndefined();
  });

  it("keys every op as `byOp` does, with a ref-less entity after one that has a ref", async () => {
    const bare = (title: string) => ({
      op: "create_entity",
      profileSlug: "note",
      title,
    });
    const operations = [
      MIXED[2],
      bare("No ref"),
    ] as CompositeProposalOperation[];
    const record = buildMaterializedRecord(await apply(operations));
    expect(states(record)).toEqual([
      ["a", "landed"],
      ["$op1", "landed"],
    ]);
    expect(Object.keys(record.byOp ?? {}).sort()).toEqual(["$op1", "a"]);

    // A reviewer dropped the first ref-less one: the plan's keys stand, so the
    // kept one is not filed under the dropped one's key.
    const plan = [
      bare("Dropped"),
      bare("Kept"),
    ] as CompositeProposalOperation[];
    const keptIndexes: number[] = [];
    const kept = applyGraphDispositions(
      plan,
      { $op0: { status: "reject" } },
      keptIndexes
    );
    const reviewed = buildMaterializedRecord(await apply(kept), {
      reviewed: { operations: plan, keptIndexes },
    });
    expect(states(reviewed)).toEqual([
      ["$op0", "skipped"],
      ["$op1", "landed"],
    ]);
    expect(Object.keys(reviewed.byOp ?? {})).toEqual(["$op1"]);
  });

  it("an op the first attempt landed stays `landed` when the retry refuses or never reaches it, until it is undone", async () => {
    const first = buildMaterializedRecord(
      await apply([MIXED[2], MIXED[5]] as CompositeProposalOperation[])
    );
    const retry: CompleteMaterializedRecord = {
      receipt: [
        {
          key: "a",
          opIndex: 0,
          op: "create_entity",
          state: "not_run",
          reason: "refused",
          failed: true,
        },
        {
          key: "d",
          opIndex: 1,
          op: "create_entity",
          state: "skipped",
          reason: "Left out in the review.",
        },
      ],
    };
    // No reason and no `failed` mark survive on a landed line.
    expect(mergeMaterializedRecords(first, retry).receipt).toEqual([
      { key: "a", opIndex: 0, op: "create_entity", state: "landed" },
      { key: "d", opIndex: 1, op: "create_entity", state: "landed" },
    ]);

    // Undone since, alone (`revertedAt`) or with the whole proposal (its id
    // left the record's lists): the newer run's word stands.
    const undoneAlone = {
      ...first,
      byOp: {
        ...first.byOp,
        a: { ...first.byOp!.a!, revertedAt: "2026-01-01T00:00:00.000Z" },
      },
    };
    expect(states(mergeMaterializedRecords(undoneAlone, retry))).toEqual([
      ["a", "not_run"],
      ["d", "landed"],
    ]);
    expect(
      states(mergeMaterializedRecords({ ...first, entityIds: [] }, retry))
    ).toEqual([
      ["a", "not_run"],
      ["d", "skipped"],
    ]);
  });

  it("a skip reason never shows a database error's text", async () => {
    const record = buildMaterializedRecord(
      await apply([
        MIXED[2],
        MIXED[3],
        {
          op: "create_relation",
          sourceRef: "a",
          targetRef: "b",
          type: "database",
        },
      ] as CompositeProposalOperation[])
    );
    const edge = record.receipt![2]!;
    expect(edge.state).toBe("skipped");
    expect(edge.reason).toBe("Couldn't apply — an internal error occurred.");
    expect(JSON.stringify(record.receipt)).not.toMatch(
      /Failed query|select|secret/
    );
  });

  it("a connected plan that failed says no step applied, why, and names the one that failed", async () => {
    const record = await failedPlan();
    const others = 'The plan applies as a whole, and "Plan it" failed.';
    expect(record.receipt).toEqual([
      {
        key: "p",
        opIndex: 0,
        op: "create_project",
        state: "not_run",
        reason: others,
      },
      {
        key: "s0",
        opIndex: 1,
        op: "create_session",
        state: "not_run",
        reason: "Couldn't apply — an internal error occurred.",
        failed: true,
      },
      {
        key: "s1",
        opIndex: 2,
        op: "create_session",
        state: "not_run",
        reason: others,
      },
    ]);
    // Its rows were rolled back: none is recorded as made.
    expect(record.byOp).toBeUndefined();
    expect(record.projectIds).toBeUndefined();
  });

  it("a failed plan's row that could not be rolled back is not called undone", async () => {
    const record = await failedPlan([
      { kind: "project", id: "project-1", reason: "edited since" },
    ]);
    expect(states(record)).toEqual([
      ["p", "landed"],
      ["s0", "not_run"],
      ["s1", "not_run"],
    ]);
  });

  it("a second failure keeps what the first could not roll back", async () => {
    const first = await failedPlan([
      { kind: "project", id: "project-1", reason: "edited since" },
    ]);
    expect(states(await failedPlan([], first))).toEqual([
      ["p", "landed"],
      ["s0", "not_run"],
      ["s1", "not_run"],
    ]);
  });

  it("a lifecycle that was kept and an edge that was not put back read `landed`", async () => {
    const err = await materializeCompositeGraph(
      [
        {
          op: "declare_lifecycle",
          ref: "l",
          // An existing kind: no step of this plan made it.
          profileId: "profile-1",
          options: [],
        },
        {
          op: "remove_link",
          fromSessionId: "session-1",
          toSessionId: "session-2",
        },
        { op: "create_document", ref: "d", title: "Spec", content: "x" },
      ] as unknown as CompositeProposalOperation[],
      {} as never,
      {} as never,
      undefined,
      {
        lifecycleCaller: {
          declare: async () => ({ propertyDefId: "status-1" }),
        },
        planCallers: {
          linkCaller: { remove: async () => ({ removed: true }) },
          documentCaller: {
            create: async () => {
              throw new Error("refused");
            },
          },
          // Every applied row is then named as kept, by the materializer.
          compensate: async () => {
            throw new Error("the undo failed");
          },
        },
      } as never
    ).then(
      () => null,
      (e: unknown) => e
    );
    const record = stoppedRunRecordOf(
      err,
      { errorClass: "unknown" } as never,
      "It could not be filed.",
      undefined
    )!;
    expect(states(record)).toEqual([
      ["l", "landed"],
      ["$remove_link1", "landed"],
      ["d", "not_run"],
    ]);
  });

  it("a link is keyed by its edge, as `byOp` keys it, a wait on a goal included", async () => {
    let n = 0;
    const link = async () => ({ linkId: `link-${++n}` });
    const record = buildMaterializedRecord(
      await materializeCompositeGraph(
        [
          { op: "create_session", ref: "s0", goal: "First" },
          { op: "create_session", ref: "s1", goal: "Second" },
          {
            op: "create_link",
            type: "blocked_by",
            fromRef: "s1",
            toRef: "s0",
          },
          {
            op: "create_link",
            type: "blocked_by",
            fromRef: "s1",
            toTrackId: "track-1",
          },
        ] as unknown as CompositeProposalOperation[],
        {} as never,
        {} as never,
        undefined,
        {
          planCallers: {
            sessionCaller: { create: async () => ({ id: `session-${++n}` }) },
            linkCaller: { create: link, createCrossKind: link },
          },
        } as never
      )
    );
    expect(states(record)).toEqual([
      ["s0", "landed"],
      ["s1", "landed"],
      ["s1->s0:blocked_by", "landed"],
      ["s1->track-1:blocked_by", "landed"],
    ]);
    for (const { key } of record.receipt!) {
      expect(record.byOp).toHaveProperty([key]);
    }
  });

  it("a stopped request that kept only its receipt still says what it landed", () => {
    const line = (key: string, opIndex: number) => ({
      key,
      opIndex,
      op: "create_entity",
    });
    const older: CompleteMaterializedRecord = {
      receipt: [
        { ...line("a", 0), state: "landed" },
        { ...line("b", 1), state: "linked" },
      ],
    };
    const newer: CompleteMaterializedRecord = {
      receipt: [
        { ...line("a", 0), state: "not_run", reason: "Not reached." },
        { ...line("b", 1), state: "not_run", reason: "Not reached." },
      ],
    };
    expect(states(mergeMaterializedRecords(older, newer))).toEqual([
      ["a", "landed"],
      ["b", "not_run"],
    ]);
  });
});

/**
 * W5 (work model, plan 8daa514b): a grade the person gives can be DECLARED UP
 * FRONT — a criterion with `check.kind: "human"` that names the output it
 * checks (`outputKey`) gets its grade slot at the start — and it is owed only
 * once that output is delivered, so it neither counts in needs-you nor parks
 * the run from minute one.
 *
 * Real: `createFocusSession` → `fileDeclaredGradeSlots` → the slot door
 * (`updateExpectedOutputsLocked`) on PGlite; the owed rule in TypeScript
 * (`isOwedSlot`) and in SQL (`owedSlotWhere`) over the stored row.
 *
 * Real too: the slot-transition outbox a withdrawn grade writes to.
 *
 * Stubbed, and why (the W1 harness, `create-session.criterion-output-key`):
 * governance (granted), project and space placement (echo the caller's), the session
 * room and the spawn edge (own connections), realtime emit.
 *
 * The output's delivery is written straight to the row: `done` has one door
 * (`satisfy-expected-output.ts`), and what is under test is what the owed rule
 * reads once it is there, not that door.
 */

import { pgliteWaitsDdl } from "../../../__tests__/pglite-ddl.js";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        focusSessions: actual.focusSessions as never,
        playbooks: actual.playbooks as never,
      },
    }),
    recordSessionSpawn: async () => ({
      linked: true,
      suspendedIntentRecorded: false,
    }),
    resolveSessionProjectPlacement: async (
      _db: unknown,
      input: { explicitProjectId?: string | null }
    ) => ({ projectId: input.explicitProjectId ?? null }),
    // The space ladder echoes the caller's space too: placement is not what
    // this file tests (`create-session.space-ladder.pglite.test.ts` is).
    resolveSessionWorkspacePlacement: async (
      _db: unknown,
      input: { explicitWorkspaceId?: string | null }
    ) => ({
      workspaceId: input.explicitWorkspaceId ?? null,
      rung: input.explicitWorkspaceId ? "explicit" : null,
    }),
  };
});

vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});

vi.mock("../ensure-session-channel.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ensureSessionChannel: async () => null };
});

vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitHubRealtimeEvent: () => undefined };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  and,
  db,
  eq,
  eventOutbox,
  focusSessions,
  lifecycleTransitionOutbox,
  links,
  playbooks,
  proposals,
  sessionEvaluations,
} from "@synap/database";
import type { SessionCriterion } from "@synap/playbooks";
import type { ExpectedOutput } from "@synap/playbooks";
import { createFocusSession } from "../create-session.js";
import { isOwedSlot, owedSlotWhere } from "../owed-outputs.js";
import {
  fileDeclaredGradeSlots,
  reconcileGradeSlots,
} from "../evaluations/record.js";

const USER = "user-1";
const AGENT = "agent-1";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t : "text";
    const def =
      c.name === "status"
        ? " default 'active'"
        : c.name === "started_at"
          ? " default now()"
          : "";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const GRADE = {
  key: "copy-reads-well",
  statement: "The landing copy reads well",
  check: { kind: "human" },
  outputKey: "landing-copy",
};
/** The same criterion, as the reader types it. */
const HUMAN: SessionCriterion = {
  key: "copy-reads-well",
  statement: "The landing copy reads well",
  check: { kind: "human" },
  outputKey: "landing-copy",
};

async function start(criteria: unknown[]): Promise<string> {
  const res = await createFocusSession({
    userId: USER,
    agentUserId: AGENT,
    projectId: PROJECT,
    goal: `Write the landing copy ${randomUUID()}`,
    templateId: null,
    criteria,
    expectedOutputs: [
      { kind: "document", label: "Landing copy", key: "landing-copy" },
    ],
  } as Parameters<typeof createFocusSession>[0]);
  expect(res.status).toBe("created");
  return (res as { session: { id: string } }).session.id;
}

async function outputsOf(id: string): Promise<ExpectedOutput[]> {
  const { rows } = await h.client!.query<{ expected_outputs: unknown }>(
    `select expected_outputs from focus_sessions where id = $1`,
    [id]
  );
  const raw = rows[0]?.expected_outputs;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as ExpectedOutput[];
}

/** The SQL half: does the row match `owedSlotWhere()`? */
async function sqlOwes(id: string): Promise<boolean> {
  const rows = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(eq(focusSessions.id, id), owedSlotWhere()));
  return rows.length === 1;
}

beforeAll(async () => {
  // The outbox: a withdrawn grade slot owes its slot transition.
  for (const t of [
    focusSessions,
    // A grade card born with the session owes its `slot_asked` fact.
    eventOutbox,
    proposals,
    links,
    playbooks,
    lifecycleTransitionOutbox,
    // The producer never re-files a grade the person gave: it reads them.
    sessionEvaluations,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  // A question's slot write binds its Wait (A6): `waits` and `events`.
  await h.client!.exec(pgliteWaitsDdl());
}, 120_000);
afterAll(async () => h.client?.close());

describe("a grade declared up front is owed once its output is delivered (W5)", () => {
  it("is filed at the start, not owed while the output is pending, owed once it is done", async () => {
    const id = await start([GRADE]);
    const outputs = await outputsOf(id);
    const grade = outputs.find((o) => o.kind === "criterion");
    // Non-vacuous: the grade slot exists, names its output, is the person's.
    expect(grade).toMatchObject({
      criterionKey: "copy-reads-well",
      outputKey: "landing-copy",
      owner: "human",
      label: "Check: The landing copy reads well",
    });
    expect(outputs.find((o) => o.key === "landing-copy")?.status).not.toBe(
      "done"
    );

    // Before delivery: owed by nobody yet, in TypeScript and in SQL.
    expect(isOwedSlot(grade!, outputs)).toBe(false);
    expect(await sqlOwes(id)).toBe(false);

    // The output is delivered.
    const delivered = outputs.map((o) =>
      o.key === "landing-copy" ? { ...o, status: "done" as const } : o
    );
    await h.client!.query(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [id, JSON.stringify(delivered)]
    );

    // Now it is the person's move, in both halves.
    expect(isOwedSlot(grade!, delivered)).toBe(true);
    expect(await sqlOwes(id)).toBe(true);
  });

  it("is idempotent: a second run files no second slot and writes nothing", async () => {
    const id = await start([GRADE]);
    // Nothing filed, so nothing asked and nothing owed.
    expect(await fileDeclaredGradeSlots(id)).toEqual({
      filed: [],
      outputs: null,
      askedOwed: [],
    });
    const outputs = await outputsOf(id);
    expect(outputs.filter((o) => o.kind === "criterion")).toHaveLength(1);
    expect(reconcileGradeSlots(outputs, [HUMAN])).toBeNull();
  });

  it("a criterion REMOVED later leaves no owed slot: its grade is withdrawn", async () => {
    const id = await start([GRADE]);
    const delivered = (await outputsOf(id)).map((o) =>
      o.key === "landing-copy" ? { ...o, status: "done" as const } : o
    );
    const next = reconcileGradeSlots(delivered, []);
    expect(next).not.toBeNull();
    const grade = next!.outputs.find((o) => o.kind === "criterion")!;
    expect(grade).toMatchObject({ retiredReason: "withdrawn" });
    // Delivered output, criterion gone: owed by nobody.
    expect(isOwedSlot(grade, next!.outputs)).toBe(false);
    // …through the real door too, on the stored row.
    await h.client!.query(
      `update focus_sessions set expected_outputs = $2::jsonb, criteria = '[]'::jsonb where id = $1`,
      [id, JSON.stringify(delivered)]
    );
    await fileDeclaredGradeSlots(id);
    expect(await sqlOwes(id)).toBe(false);
  });

  it("a criterion RE-POINTED later moves its grade to the new output", async () => {
    const id = await start([GRADE]);
    const outputs = [
      ...(await outputsOf(id)).map((o) =>
        o.key === "landing-copy" ? { ...o, status: "done" as const } : o
      ),
      { kind: "document", label: "Pricing copy", key: "pricing-copy" },
    ] as ExpectedOutput[];
    const next = reconcileGradeSlots(outputs, [
      { ...HUMAN, outputKey: "pricing-copy" },
    ]);
    const grade = next!.outputs.find((o) => o.kind === "criterion")!;
    expect(grade.outputKey).toBe("pricing-copy");
    // The old output is done, the new one is not: the grade waits.
    expect(isOwedSlot(grade, next!.outputs)).toBe(false);
  });

  it("a criterion whose STATEMENT is edited keeps ONE slot, relabelled (review item 2)", async () => {
    const id = await start([GRADE]);
    const outputs = await outputsOf(id);
    const edited = { ...HUMAN, statement: "The landing copy reads clearly" };
    const next = reconcileGradeSlots(outputs, [edited]);
    const grades = next!.outputs.filter((o) => o.kind === "criterion");
    expect(grades).toHaveLength(1);
    expect(grades[0]).toMatchObject({
      criterionKey: "copy-reads-well",
      label: "Check: The landing copy reads clearly",
    });
    expect(grades[0]!.retiredAt).toBeUndefined();
    expect(next!.filed).toEqual([]);
  });

  it("a criterion moved to a machine check, made optional or naming no output: its grade is withdrawn, not owed (item 7)", async () => {
    const id = await start([GRADE]);
    const outputs = (await outputsOf(id)).map((o) =>
      o.key === "landing-copy" ? { ...o, status: "done" as const } : o
    );
    for (const changed of [
      { ...HUMAN, check: { kind: "judge" as const } },
      { ...HUMAN, required: false },
      { ...HUMAN, outputKey: undefined },
    ] as SessionCriterion[]) {
      const next = reconcileGradeSlots(outputs, [changed]);
      const grade = next!.outputs.find((o) => o.kind === "criterion")!;
      expect(grade.retiredReason).toBe("withdrawn");
      // The output is done: were the slot left as it was, it would be owed.
      expect(isOwedSlot(grade, next!.outputs)).toBe(false);
    }
  });

  it("never re-files a grade the person already gave; a withdrawn one comes back as itself (item 7)", async () => {
    const id = await start([GRADE]);
    const outputs = await outputsOf(id);
    // Graded: removing then re-adding the criterion files nothing new.
    const withdrawn = reconcileGradeSlots(outputs, [])!.outputs;
    expect(
      reconcileGradeSlots(withdrawn, [HUMAN], new Set(["copy-reads-well"]))
    ).toBeNull();
    // Not graded: the same slot comes back, never a second one.
    const back = reconcileGradeSlots(withdrawn, [HUMAN])!;
    const grades = back.outputs.filter((o) => o.kind === "criterion");
    expect(grades).toHaveLength(1);
    expect(grades[0]!.retiredAt).toBeUndefined();
    expect(back.filed).toEqual(["copy-reads-well"]);
  });

  it("a failed check's old card becomes the grade, once the criterion is the person's to grade", () => {
    const old: ExpectedOutput = {
      key: "check-copy",
      kind: "criterion",
      label: "Check: The landing copy reads well",
      criterionKey: "copy-reads-well",
      owner: "human",
      status: "pending",
      blockedReason: "decision",
      owedSince: "2026-12-23T00:00:00.000Z",
    };
    const made: ExpectedOutput = {
      kind: "document",
      label: "Landing copy",
      key: "landing-copy",
      status: "done",
    };
    expect(isOwedSlot(old, [made, old])).toBe(false);
    const next = reconcileGradeSlots([made, old], [HUMAN])!;
    const grades = next.outputs.filter((o) => o.kind === "criterion");
    expect(grades).toHaveLength(1);
    expect(grades[0]).toMatchObject({
      key: "check-copy",
      outputKey: "landing-copy",
    });
    expect(next.filed).toEqual(["copy-reads-well"]);
    expect(isOwedSlot(grades[0]!, next.outputs)).toBe(true);
    // Twice changes nothing.
    expect(reconcileGradeSlots(next.outputs, [HUMAN])).toBeNull();
  });

  it("two criteria with the same statement share one grade slot (justified keep)", async () => {
    const outputs: ExpectedOutput[] = [
      { kind: "document", label: "Landing copy", key: "landing-copy" },
    ];
    const next = reconcileGradeSlots(outputs, [
      HUMAN,
      { ...HUMAN, key: "copy-reads-well-2" },
    ])!;
    const grades = next.outputs.filter((o) => o.kind === "criterion");
    expect(grades).toHaveLength(1);
    expect(grades[0]!.criterionKey).toBe("copy-reads-well");
  });

  it("CONTROL: a human criterion that names no output files no grade slot", async () => {
    const id = await start([{ ...GRADE, outputKey: undefined }]);
    const outputs = await outputsOf(id);
    expect(outputs.some((o) => o.kind === "criterion")).toBe(false);
    // The output slot itself is there (the read is not empty by accident).
    expect(outputs.some((o) => o.key === "landing-copy")).toBe(true);
  });

  it("CONTROL: a machine-checked criterion naming an output files no grade slot", async () => {
    const id = await start([
      { ...GRADE, check: { kind: "evidence", evidenceKey: "copy" } },
    ]);
    const outputs = await outputsOf(id);
    expect(outputs.some((o) => o.kind === "criterion")).toBe(false);
  });
});

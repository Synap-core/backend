/**
 * ONE IMPORT RUN = ONE SESSION FOLLOWING THE POD'S IMPORT PLAYBOOK (intake
 * waves 3+6, decision 1ca54306), on a real Postgres (PGlite, every schema
 * table).
 *
 * Real: `ensureImportPlaybook` (seed, version kept, create-only), the binding
 * read, `ensureIntakeSession` → the REAL `openRunSession` and row writer
 * (redirected onto this database through their own `database` parameter),
 * `writeImportCuration` (the curate phase → stage mirror and its ledger entry)
 * and `moveImportRunStage`'s checks.
 *
 * Stubbed, and why: the pod owner resolver (the pod-admin space is not what
 * this file is about); `advanceSessionStage`, the one stage door, whose own
 * behaviour is pinned in `advance-stage.test.ts`: here only that the import
 * run reaches it with the right move; the event fan-out.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  owner: "owner-1" as string | null,
  advance: vi.fn(async (_input: unknown) => ({
    changed: true,
    gated: false,
    paused: false,
  })),
  recheck: vi.fn(async (_input: unknown) => ({ status: "not_found" })),
  notices: [] as Array<{ sessionId: string; content: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const realOpen = actual.openRunSession as (i: unknown) => Promise<unknown>;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
    // The REAL door, on this database.
    openRunSession: (input: Record<string, unknown>) =>
      realOpen({ ...input, database: db }),
  };
});
// The room line (its own suite): here only that the run says it is unbound.
vi.mock("../../agent-dispatch/binding-call.js", () => ({
  postSessionNotice: async (sessionId: string, content: string) => {
    h.notices.push({ sessionId, content });
    return true;
  },
}));
vi.mock("../../capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => h.owner,
}));
vi.mock("../../focus-sessions/advance-stage.js", () => ({
  advanceSessionStage: h.advance,
}));
// The one grading door (pinned in its own suite): here only that the run
// posts its items-accounted evidence, narrowed to that criterion.
vi.mock("../../focus-sessions/evaluations/evaluate.js", () => ({
  evaluateSession: h.recheck,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { playbookStageSchema } from "../../../schemas/playbook-stage.js";
import {
  ensureImportPlaybook,
  resolveImportPlaybookBinding,
  IMPORT_PLAYBOOK_DEFINITION,
  IMPORT_STAGE_KEYS,
} from "../import-playbook.js";
import {
  ensureIntakeSession,
  IMPORT_NAME_TAKEN_NOTICE,
} from "../../intake/ensure-intake-session.js";
import { writeImportCuration } from "../../imports/session.js";
import {
  followCurationPhase,
  importStageForPhase,
  moveImportRunStage,
} from "../run-stage.js";
import { accountImportItems, commitImportRun } from "../run-commit.js";
import type { ImportSessionCuration } from "@synap-core/types/imports";

const USER = "owner-1";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [USER]);
}, 120_000);

beforeEach(async () => {
  // Several statements: `exec`, never a prepared `query`.
  await h.client!.exec(
    `delete from playbook_versions; delete from playbooks; delete from focus_sessions; delete from proposals;`
  );
  h.owner = USER;
  h.advance.mockClear();
  h.recheck.mockClear();
  h.notices.length = 0;
});

async function playbookRows() {
  const { rows } = await q<{
    id: string;
    name: string;
    status: string;
    workspace_id: string | null;
    stages: Array<{ key: string; name: string }>;
    metadata: Record<string, unknown>;
  }>(
    `select id, name, status, workspace_id, stages, metadata from playbooks order by created_at`
  );
  return rows;
}

describe("the pod-wide Import playbook seed", () => {
  it("is a valid definition: every stage passes the write door's stage schema", () => {
    for (const stage of IMPORT_PLAYBOOK_DEFINITION.stages) {
      expect(playbookStageSchema.safeParse(stage).success, stage.key).toBe(
        true
      );
    }
    expect(IMPORT_PLAYBOOK_DEFINITION.stages.map((s) => s.key)).toEqual([
      ...IMPORT_STAGE_KEYS,
    ]);
  });

  it("seeds ONE pod-wide active row, keeps version 1, and a second boot changes nothing", async () => {
    const first = await ensureImportPlaybook();
    expect(first.status).toBe("created");
    const again = await ensureImportPlaybook();
    expect(again).toEqual({
      status: "present",
      playbookId: (first as { playbookId: string }).playbookId,
    });

    const rows = await playbookRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Import",
      status: "active",
      workspace_id: null,
      metadata: { systemPlaybook: "import" },
    });
    expect(rows[0]!.stages.map((s) => s.key)).toEqual([...IMPORT_STAGE_KEYS]);
    const { rows: versions } = await q<{ version: number }>(
      `select version from playbook_versions where playbook_id = $1`,
      [rows[0]!.id]
    );
    expect(versions).toEqual([{ version: 1 }]);
  });

  it("never overwrites a person's edit", async () => {
    await ensureImportPlaybook();
    await q(
      `update playbooks set name = 'Bring things in', stages = '[{"key":"collect","name":"Gather","category":"started"}]'::jsonb`
    );
    expect((await ensureImportPlaybook()).status).toBe("present");
    const [row] = await playbookRows();
    expect(row!.name).toBe("Bring things in");
    expect(row!.stages).toEqual([
      { key: "collect", name: "Gather", category: "started" },
    ]);
    // The run snapshots the edited definition.
    expect((await resolveImportPlaybookBinding())?.stages).toEqual(row!.stages);
  });

  it("never resurrects a playbook a person archived, and binds nothing then", async () => {
    await ensureImportPlaybook();
    await q(`update playbooks set status = 'archived'`);
    expect((await ensureImportPlaybook()).status).toBe("archived");
    expect(await playbookRows()).toHaveLength(1);
    expect(await resolveImportPlaybookBinding()).toBeNull();
  });

  it("leaves a person's own pod-wide 'Import' alone and binds nothing", async () => {
    await q(
      `insert into playbooks (workspace_id, created_by, name, goal_template, status, stages, criteria, metadata)
       values (null, $1, 'import', 'mine', 'active', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb)`,
      [USER]
    );
    expect((await ensureImportPlaybook()).status).toBe("name_taken");
    expect(await playbookRows()).toHaveLength(1);
    expect(await resolveImportPlaybookBinding()).toBeNull();
  });

  it("a pod with no owner yet is skipped (seeded on a later boot)", async () => {
    h.owner = null;
    expect(await ensureImportPlaybook()).toEqual({ status: "no_owner" });
    expect(await playbookRows()).toHaveLength(0);
  });
});

async function session(id: string) {
  const { rows } = await q<{
    playbook_id: string | null;
    current_stage: string | null;
    stages: Array<{ key: string }>;
    criteria: Array<{ key: string }>;
    stage_history: Array<{ stageKey: string; fromStage: string | null }>;
    origin: string;
    metadata: Record<string, unknown>;
  }>(
    `select playbook_id, current_stage, stages, criteria, stage_history, origin, metadata from focus_sessions where id = $1`,
    [id]
  );
  return rows[0]!;
}

async function mintImport(): Promise<string> {
  const minted = await ensureIntakeSession({
    userId: USER,
    door: "import",
    goal: "Import 3 markdown items",
  });
  expect(minted.status).toBe("minted");
  return minted.sessionId!;
}

describe("the import door mints the run FOLLOWING the playbook, by id", () => {
  it("an import run snapshots the stages and starts at collect; still a run", async () => {
    const { playbookId } = (await ensureImportPlaybook()) as {
      playbookId: string;
    };
    const row = await session(await mintImport());
    expect(row.playbook_id).toBe(playbookId);
    expect(row.stages.map((s) => s.key)).toEqual([...IMPORT_STAGE_KEYS]);
    expect(row.current_stage).toBe("collect");
    expect(row.criteria.map((c) => c.key)).toEqual(["items-accounted"]);
    // Still the intake run it always was (kind `run`, a person's origin).
    expect(row.metadata).toMatchObject({ intake: { door: "import" } });
    expect(row.origin).toBe("human");
  });

  it("a capture run follows no playbook (the pod binds none by default)", async () => {
    await ensureImportPlaybook();
    const minted = await ensureIntakeSession({
      userId: USER,
      door: "capture",
      goal: "Capture · a note",
    });
    const row = await session(minted.sessionId!);
    expect(row.playbook_id).toBeNull();
    expect(row.current_stage).toBeNull();
  });

  it("with no Import playbook and none seedable (no owner yet), the run is minted unbound, as before", async () => {
    h.owner = null;
    const row = await session(await mintImport());
    expect(row.playbook_id).toBeNull();
    expect(row.stages).toEqual([]);
  });

  it("a fresh pod whose boot seed was skipped: the first import seeds the playbook and follows it", async () => {
    expect(await playbookRows()).toHaveLength(0);
    const row = await session(await mintImport());
    const [seeded] = await playbookRows();
    expect(seeded).toBeDefined();
    expect(row.playbook_id).toBe(seeded!.id);
    expect(row.stages.map((st) => st.key)).toEqual([...IMPORT_STAGE_KEYS]);
    expect(h.notices).toEqual([]);
  });

  it("a person's own 'Import' leaves the run unbound, and its room says so", async () => {
    await q(
      `insert into playbooks (workspace_id, created_by, name, goal_template, status, stages, criteria, metadata)
       values (null, $1, 'Import', 'mine', 'active', '[]'::jsonb, '[]'::jsonb, '{}'::jsonb)`,
      [USER]
    );
    const id = await mintImport();
    expect((await session(id)).playbook_id).toBeNull();
    expect(h.notices).toEqual([
      { sessionId: id, content: IMPORT_NAME_TAKEN_NOTICE },
    ]);
  });
});

const curation = (
  phase: ImportSessionCuration["phase"]
): ImportSessionCuration => ({
  version: 1,
  phase,
  groups: [],
  updatedAt: new Date().toISOString(),
});

describe("the curate phase and the run's stage never disagree", () => {
  it("the stage follows the phase through the stage door, after the write", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    for (const phase of ["curating", "building", "done"] as const) {
      await writeImportCuration({
        userId: USER,
        sessionId: id,
        curation: curation(phase),
      });
      expect(
        await followCurationPhase({ sessionId: id, userId: USER, phase })
      ).toBe("moved");
    }
    expect(
      h.advance.mock.calls.map((c) => (c[0] as { toStage: string }).toStage)
    ).toEqual(["structure", "review", "review"]);
    expect(h.advance.mock.calls[0]![0]).toMatchObject({ stageWrite: "door" });
  });

  it("the curate write itself never writes the stage (the door does)", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    await writeImportCuration({
      userId: USER,
      sessionId: id,
      curation: curation("building"),
    });
    const row = await session(id);
    expect(row.current_stage).toBe("collect");
    expect(row.stage_history).toEqual([]);
    expect(row.metadata).toMatchObject({
      importCuration: { phase: "building" },
    });
  });

  it("a run minted before the playbook is not moved: still readable as it was", async () => {
    h.owner = null;
    const id = await mintImport(); // no playbook on the pod: unbound
    expect(
      await followCurationPhase({
        sessionId: id,
        userId: USER,
        phase: "building",
      })
    ).toBe("undeclared");
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("done means every bundle was FILED: review, never commit (only an approval commits)", () => {
    expect(
      (["collecting", "curating", "building", "done"] as const).map(
        importStageForPhase
      )
    ).toEqual(["collect", "structure", "review", "review"]);
  });
});

describe("moveImportRunStage — only an import run, only a declared stage", () => {
  it("moves a bound import run through the stage door (compare-and-set, by the system)", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    expect(
      await moveImportRunStage({
        sessionId: id,
        userId: USER,
        toStage: "review",
      })
    ).toBe("moved");
    expect(h.advance).toHaveBeenCalledTimes(1);
    expect(h.advance.mock.calls[0]![0]).toMatchObject({
      toStage: "review",
      userId: USER,
      stageWrite: "door",
      expectedStage: "collect",
      bySystem: {},
      session: { id },
    });
  });

  it("with no caller (an approval's own record) the move is the session owner's", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    await moveImportRunStage({
      sessionId: id,
      userId: null,
      toStage: "commit",
    });
    expect(h.advance.mock.calls[0]![0]).toMatchObject({ userId: USER });
  });

  it("refuses another person's session, a capture run and an unbound run", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    expect(
      await moveImportRunStage({
        sessionId: id,
        userId: "someone-else",
        toStage: "review",
      })
    ).toBe("not_import_run");
    const capture = await ensureIntakeSession({
      userId: USER,
      door: "capture",
      goal: "Capture · x",
    });
    expect(
      await moveImportRunStage({
        sessionId: capture.sessionId!,
        userId: USER,
        toStage: "review",
      })
    ).toBe("not_import_run");
    await q(`delete from playbooks`);
    h.owner = null; // and none seeded
    const unbound = await mintImport();
    expect(
      await moveImportRunStage({
        sessionId: unbound,
        userId: USER,
        toStage: "review",
      })
    ).toBe("undeclared");
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("a stage it already stands in is no move", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    expect(
      await moveImportRunStage({
        sessionId: id,
        userId: USER,
        toStage: "collect",
      })
    ).toBe("unchanged");
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("never moves a run back to an earlier stage", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    await q(
      `update focus_sessions set current_stage = 'commit' where id = $1`,
      [id]
    );
    expect(
      await moveImportRunStage({
        sessionId: id,
        userId: USER,
        toStage: "review",
      })
    ).toBe("behind");
    expect(h.advance).not.toHaveBeenCalled();
  });

  it("an unknown session id is no move, never a throw", async () => {
    expect(
      await moveImportRunStage({
        sessionId: randomUUID(),
        userId: USER,
        toStage: "review",
      })
    ).toBe("not_import_run");
  });
});

describe("an applied import reaches commit and grades items-accounted", () => {
  async function fileProposal(
    sessionId: string,
    data: unknown,
    status = "approved"
  ) {
    const { rows } = await q<{ id: string }>(
      `insert into proposals (session_id, proposal_type, status, target_type, target_id, data)
       values ($1, 'capture.graph', $3, 'entity', gen_random_uuid()::text, ($2::jsonb || '{"actsWithAccountOf":null}'::jsonb)) returning id`,
      [sessionId, JSON.stringify(data), status]
    );
    return rows[0]!.id;
  }
  const ops = [
    { op: "create_entity", ref: "a", profileSlug: "note", title: "A" },
    { op: "create_entity", ref: "b", profileSlug: "note", title: "B" },
    {
      op: "create_relation",
      sourceRef: "a",
      targetRef: "b",
      type: "relates_to",
    },
  ];

  it("every item built or skipped in review: moved to commit, evidence passed", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    const proposalId = await fileProposal(id, {
      operations: ops,
      materialized: { byOp: { a: { op: "create_entity", entityId: "e1" } } },
      quality: { counts: { filesFailed: 1 } },
    });
    await commitImportRun({
      sessionId: id,
      approved: { proposalId, dispositions: { b: { status: "reject" } } },
    });
    expect(h.advance.mock.calls[0]![0]).toMatchObject({ toStage: "commit" });
    expect(h.recheck).toHaveBeenCalledTimes(1);
    expect(h.recheck.mock.calls[0]![0]).toMatchObject({
      sessionId: id,
      userId: USER,
      evidence: { "items-accounted": { passed: true } },
      kinds: ["evidence"],
      criterionKeys: ["items-accounted"],
    });
  });

  it("an item neither built nor skipped fails the criterion", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    const proposalId = await fileProposal(id, {
      operations: ops,
      materialized: { byOp: { a: { op: "create_entity", entityId: "e1" } } },
    });
    await commitImportRun({ sessionId: id, approved: { proposalId } });
    expect(h.recheck.mock.calls[0]![0]).toMatchObject({
      evidence: { "items-accounted": { passed: false } },
    });
  });

  it("two bundles: the first approval does not commit while the second is pending; the last decision commits and grades both", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    const first = await fileProposal(id, {
      operations: ops,
      materialized: {
        byOp: {
          a: { op: "create_entity", entityId: "e1" },
          b: { op: "create_entity", entityId: "e2" },
        },
      },
    });
    const second = await fileProposal(
      id,
      {
        operations: [
          { op: "create_entity", ref: "c", profileSlug: "note", title: "C" },
        ],
      },
      "pending"
    );
    await commitImportRun({ sessionId: id, approved: { proposalId: first } });
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.recheck).not.toHaveBeenCalled();

    // The second bundle is rejected: the run is done deciding (the decline
    // reactor asks, with no approved graph of its own).
    await q(`update proposals set status = 'rejected' where id = $1`, [second]);
    await commitImportRun({ sessionId: id });
    expect(h.advance.mock.calls[0]![0]).toMatchObject({ toStage: "commit" });
    expect(h.recheck.mock.calls[0]![0]).toMatchObject({
      evidence: {
        "items-accounted": {
          passed: true,
          detail: "2 of 3 items built; 1 skipped in review.",
        },
      },
    });
  });

  it("a curate run still filing bundles does not commit; every graph declined does not commit", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    await q(
      `update focus_sessions set metadata = metadata || $2::jsonb where id = $1`,
      [
        id,
        JSON.stringify({
          importCuration: { version: 1, phase: "building", groups: [] },
        }),
      ]
    );
    const proposalId = await fileProposal(id, { operations: ops });
    await commitImportRun({ sessionId: id, approved: { proposalId } });
    expect(h.advance).not.toHaveBeenCalled();

    const declined = await mintImport();
    await fileProposal(declined, { operations: ops }, "rejected");
    await commitImportRun({ sessionId: declined });
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.recheck).not.toHaveBeenCalled();
  });

  it("a capture run's approval grades nothing and moves nothing", async () => {
    await ensureImportPlaybook();
    const capture = await ensureIntakeSession({
      userId: USER,
      door: "capture",
      goal: "Capture · x",
    });
    const proposalId = await fileProposal(capture.sessionId!, {
      operations: ops,
    });
    await commitImportRun({
      sessionId: capture.sessionId!,
      approved: { proposalId },
    });
    expect(h.advance).not.toHaveBeenCalled();
    expect(h.recheck).not.toHaveBeenCalled();
  });
});

describe("accountImportItems", () => {
  it("counts built (created or linked), skipped in review, and the rest", () => {
    const a = accountImportItems({
      operations: [
        { op: "create_entity", ref: "a" },
        { op: "create_entity" }, // ref-less: keyed $op1
        { op: "create_entity", ref: "c" },
        { op: "create_relation", sourceRef: "a", targetRef: "c" },
      ],
      materialized: {
        byOp: {
          a: { op: "create_entity", linked: true },
          $op1: { op: "create_entity" },
        },
      },
      dispositions: { c: { status: "reject" } },
      filesFailed: 2,
    });
    expect(a).toMatchObject({
      items: 3,
      built: 2,
      skipped: 1,
      unaccounted: 0,
      filesFailed: 2,
      passed: true,
    });
    expect(a.detail).toContain("2 source files could not be read");
  });

  it("a graph with no materialized record leaves every item unaccounted", () => {
    const a = accountImportItems({
      operations: [{ op: "create_entity", ref: "a" }],
      materialized: undefined,
    });
    expect(a).toMatchObject({
      items: 1,
      built: 0,
      unaccounted: 1,
      passed: false,
    });
  });
});

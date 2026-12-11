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
vi.mock("../../capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => h.owner,
}));
vi.mock("../../focus-sessions/advance-stage.js", () => ({
  advanceSessionStage: h.advance,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { playbookStageSchema } from "../../../schemas/playbook-stage.js";
import {
  ensureImportPlaybook,
  resolveImportPlaybookBinding,
  IMPORT_PLAYBOOK_DEFINITION,
  IMPORT_STAGE_KEYS,
} from "../import-playbook.js";
import { ensureIntakeSession } from "../../intake/ensure-intake-session.js";
import { writeImportCuration } from "../../imports/session.js";
import { importStageForPhase, moveImportRunStage } from "../run-stage.js";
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
    `delete from playbook_versions; delete from playbooks; delete from focus_sessions;`
  );
  h.owner = USER;
  h.advance.mockClear();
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

  it("with no Import playbook on the pod, the run is minted unbound, as before", async () => {
    const row = await session(await mintImport());
    expect(row.playbook_id).toBeNull();
    expect(row.stages).toEqual([]);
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
  it("the stage follows the phase, in the same write, with its ledger entry", async () => {
    await ensureImportPlaybook();
    const id = await mintImport();
    for (const phase of ["curating", "building", "done", "curating"] as const) {
      await writeImportCuration({
        userId: USER,
        sessionId: id,
        curation: curation(phase),
      });
      const row = await session(id);
      expect(row.current_stage, phase).toBe(importStageForPhase(phase));
      expect(row.metadata).toMatchObject({ importCuration: { phase } });
    }
    const row = await session(id);
    expect(row.stage_history.map((e) => e.stageKey)).toEqual([
      "structure",
      "review",
      "commit",
      "structure",
    ]);
    // A write that does not move the stage adds no ledger entry.
    await writeImportCuration({
      userId: USER,
      sessionId: id,
      curation: curation("curating"),
    });
    expect((await session(id)).stage_history).toHaveLength(4);
  });

  it("a run minted before the playbook keeps its stage: still readable as it was", async () => {
    const id = await mintImport(); // no playbook on the pod: unbound
    await writeImportCuration({
      userId: USER,
      sessionId: id,
      curation: curation("building"),
    });
    const row = await session(id);
    expect(row.current_stage).toBeNull();
    expect(row.stage_history).toEqual([]);
    expect(row.metadata).toMatchObject({
      importCuration: { phase: "building" },
    });
  });

  it("maps every curate phase onto a declared stage", () => {
    expect(
      (["collecting", "curating", "building", "done"] as const).map(
        importStageForPhase
      )
    ).toEqual([...IMPORT_STAGE_KEYS]);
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

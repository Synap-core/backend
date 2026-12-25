/**
 * FB1020 B3 end to end, through the doors an agent and a person really use
 * (dogfood ea47d64e, 2026-10-23).
 *
 * MEASURED DEFECT: an agent's own fresh task — created through MCP, applied
 * on its receipt — could neither be filed into the project the person named
 * nor closed on its own: both proposed (`PROJECT_FILING`,
 * `LIFECYCLE_TERMINAL`), while the same move on its own session applied.
 * Every entity create emits TWO `entity.create.completed` rows: the door's
 * attributed log row and the repository's echo (`BaseRepository
 * .emitCompleted`), which named nobody, and "untouched by a person since"
 * (`isOwnFreshWork`) read that echo as a person's write. The earlier B3
 * suites hand-seeded only the attributed row, so none of them could see it.
 *
 * Driven here with nothing hand-seeded on the events spine: the REAL
 * `entities.create` (inside the agent key's request scope, as the key-auth
 * doors enter it), the REAL gate (`checkPermissionOrPropose`, its resolver,
 * engine and the seeded `@own-organise` row 0346b), the REAL filing door
 * (`fileEntitiesGoverned`), the REAL status door (`moveStatus`) and a person's
 * REAL edit door (`entities.update`). Both event writers land in PGlite: the
 * repository singleton (`eventRepository`) and the log writer (`auditLog`'s
 * fresh `EventRepository(sql)`).
 *
 * Rows that rule out a wrong rule:
 *  - own fresh task → filed and closed directly, each on an applied receipt
 *    (the defect: both proposed);
 *  - a person edits it in between → filing and closing propose (rules out
 *    "ignore every unnamed event": a person's edit must still count);
 *  - a person's own task → filing and closing propose (rules out "the echo
 *    makes every record the agent's");
 *  - B3's "the named session's project": with NO project focus, naming a
 *    session whose project is the target files directly; the same filing with
 *    no session proposes (rules out a door that drops the session).
 *
 * Stubbed, and why: `getAgentFocusProjectId` (PGlite runs one connection and
 * the real read deadlocks inside the proposal transaction — same value the
 * reader would return); post-commit delivery only (side-effect fan-out,
 * lifecycle dispatch, realtime, notifications, identity signals, the AI
 * decision feed).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    focus: null as string | null,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: the proposal writer's transaction reads
        // the agent's focus through the global `db` while the transaction
        // holds that connection (permission-check.ts createPendingProposalRow),
        // which deadlocks here (a pool gives production a second connection)
        // and wedges every later case. Run the body on the same handle;
        // atomicity is not under test (as entity.delete.real-gate.pglite.test.ts
        // and proposal-review-session-gate.pglite.test.ts do).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  await h.init();
  // Both event writers speak `sql.unsafe(text, params)` (postgres.js); routed
  // onto PGlite so every row the doors write lands in `events`, where
  // `isOwnFreshWork` reads them.
  const sql = Object.assign(
    () => {
      throw new Error("tagged sql is not available in this suite");
    },
    {
      unsafe: async (text: string, params: unknown[] = []) =>
        (await h.client!.query(text, params)).rows,
    }
  );
  const EventRepository = actual.EventRepository as new (s: unknown) => {
    append: (e: unknown) => Promise<unknown>;
  };
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    // The repository echo's writer — REAL, so the echo lands like in prod.
    eventRepository: new EventRepository(sql),
    sql,
    registerIdentitySignals: async () => undefined,
  };
});
vi.mock("../../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAgentFocusProjectId: async () => h.focus,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastNotification: vi.fn(async () => undefined),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  dispatchLifecycleTransition: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: vi.fn(async () => undefined),
}));
vi.mock("../../focus-sessions/ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  runWithActingAgent,
  runWithCallingKey,
  runWithDerivedSession,
} from "@synap/database";
import { entitiesRouter } from "../../../routers/entities.js";
import { fileEntitiesGoverned } from "../../projects/file-entities.js";
import { moveStatus } from "../../lifecycle/move-status.js";
import { updateEntities } from "../../entities/update-entities.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const migration = (f: string) =>
  readFileSync(
    fileURLToPath(
      new URL(`../../../../../database/migrations/${f}`, import.meta.url)
    ),
    "utf-8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = randomUUID();
const AGENT = randomUUID();
const KEY = randomUUID();
const TASK_PROFILE = randomUUID();
const STATUS_DEF = randomUUID();

/** The agent's work session — the one the MCP door derives for its writes. */
let WORK = "";

/**
 * Inside the agent key's request, as the key-auth doors enter it, with the
 * session the MCP door DERIVED (guessed, not named) for this conversation.
 * Every agent write carries a session, as on the live pod: without one the
 * gate mints a receipt session inside the proposal transaction, which reads
 * the module `db` and deadlocks PGlite's single connection (never Postgres).
 */
const asAgent = <T>(fn: () => Promise<T>, derived = WORK) =>
  runWithActingAgent(AGENT, () =>
    runWithCallingKey(KEY, () => runWithDerivedSession(derived, fn))
  );

const agentEntities = () =>
  entitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: USER,
    agentUserId: AGENT,
    workspaceId: null,
    sessionId: WORK,
  } as never);

const personEntities = () =>
  entitiesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: USER,
    workspaceId: null,
  } as never);

async function seedProject(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at)
     values ($1, $2, null, 'Synap', 'active', now(), now())`,
    [id, USER]
  );
  return id;
}

/**
 * The person names the project for the agent's work: `set_project_focus`
 * writes `agentMetadata.focusProjectId`, which the REAL reader returns. The
 * module mock above answers the same value where it binds (the create door);
 * the filing proof in `own-organise.ts` was measured reading the REAL one
 * (devbox trace 2026-10-23: the mock never fired there, `users.agent_metadata`
 * was read instead), so the person's naming is stored the way the pod does.
 */
async function nameProjectFocus(projectId: string): Promise<void> {
  h.focus = projectId;
  await q(
    `update users set agent_metadata = coalesce(agent_metadata, '{}'::jsonb) || $2::jsonb where id = $1`,
    [AGENT, JSON.stringify({ focusProjectId: projectId })]
  );
}

/** An agent session bound to THIS key, in `projectId` (null = none). */
async function seedSession(projectId: string | null): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, project_id, expected_outputs, criteria, metadata, agent_ids, started_at, created_at, updated_at)
     values ($1, $2, 'Probe', 'Probe the organise doors', 'active', 'agent', $3,
             '[]'::jsonb, '[]'::jsonb, $4::jsonb, '{}', now(), now(), now())`,
    [id, USER, projectId, JSON.stringify({ clientKey: `key:${KEY}` })]
  );
  return id;
}

/** The agent creates a task through the real create door. */
async function agentCreatesTask(): Promise<string> {
  const res = (await asAgent(() =>
    agentEntities().create({
      profileSlug: "task",
      title: `DOGFOOD probe task ${randomUUID().slice(0, 8)}`,
      properties: { status: "todo" },
      source: "agent",
      agentUserId: AGENT,
    } as never)
  )) as { status?: string; entity?: { id?: string } | null; id?: string };
  const id = res.entity?.id ?? res.id;
  // The create itself applies on its receipt (the precondition of B3).
  expect(res.status, JSON.stringify(res)).not.toBe("proposed");
  expect(id).toBeTruthy();
  return id!;
}

const fileAsAgent = (projectId: string, taskId: string) =>
  asAgent(() =>
    fileEntitiesGoverned({
      userId: USER,
      agentUserId: AGENT,
      projectId,
      entityIds: [taskId],
      sessionId: WORK,
    })
  );

const closeAsAgent = (taskId: string) =>
  asAgent(() =>
    moveStatus({
      entityId: taskId,
      to: "done",
      expectedFrom: "todo",
      actor: { kind: "agent", userId: USER, agentUserId: AGENT },
      sessionId: WORK,
    })
  );

const reopenAsAgent = (taskId: string, sessionId = WORK) =>
  asAgent(
    () =>
      moveStatus({
        entityId: taskId,
        to: "todo",
        expectedFrom: "done",
        actor: { kind: "agent", userId: USER, agentUserId: AGENT },
        sessionId,
      }),
    sessionId
  );

const moveAsPerson = (taskId: string, to: string) =>
  moveStatus({
    entityId: taskId,
    to,
    actor: { kind: "human", userId: USER },
  });

const filedInto = async (projectId: string) =>
  (
    await q<{ source_entity_id: string }>(
      `select source_entity_id from relations where type = 'belongs_to_project' and target_entity_id = $1`,
      [projectId]
    )
  ).rows.map((r) => r.source_entity_id);

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from entities where id = $1`, [
      id,
    ])
  ).rows[0]?.status;

const pendingCount = async () =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from proposals where status = 'pending'`
    )
  ).rows[0]!.n;

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one these doors read.
      }
    }
  }
  await q(
    `insert into users (id, name, email, user_type) values ($1, 'Founder', 'f@x', 'human')`,
    [USER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_type, agent_metadata, created_by_user_id)
     values ($1, 'Claude Code', 'a@x', 'agent', 'claude-code', $2::jsonb, $3)`,
    [AGENT, JSON.stringify({ agentType: "claude-code" }), USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, created_at, updated_at)
     values ($1, 'task', 'Task', 'kind', 'system', 'pod', null, true, '{}'::jsonb, now(), now())`,
    [TASK_PROFILE]
  );
  await q(
    `insert into property_defs (id, slug, value_type, constraints, created_at, updated_at)
     values ($1, 'status', 'enum', $2::jsonb, now(), now())`,
    [
      STATUS_DEF,
      JSON.stringify({
        enumOptions: [
          { key: "todo", label: "To do", category: "open" },
          { key: "done", label: "Done", category: "done" },
        ],
      }),
    ]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle)
     values ($1, $2, true)`,
    [TASK_PROFILE, STATUS_DEF]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from projects; delete from proposals; delete from governance_rules; delete from events; delete from entities; delete from lifecycle_transition_outbox; delete from relations; delete from focus_sessions;"
  );
  await h.client!.exec(migration("0282_governance_reversible_default.sql"));
  await h.client!.exec(migration("0346b_governance_own_organise_default.sql"));
  h.focus = null;
  await q(
    `update users set agent_metadata = agent_metadata - 'focusProjectId' where id = $1`,
    [AGENT]
  );
  WORK = await seedSession(null);
});

describe("ea47d64e: an agent organises its OWN fresh task through the real doors", () => {
  it("files it into the project the person named and closes it, nothing waiting", async () => {
    const taskId = await agentCreatesTask();
    // The person names the project AFTER the create (the live order:
    // create, then set_project_focus, then file).
    const projectId = await seedProject();
    await nameProjectFocus(projectId);

    const filing = await fileAsAgent(projectId, taskId);
    expect(filing.status).toBe("filed");
    expect(await filedInto(projectId)).toEqual([taskId]);

    const close = await closeAsAgent(taskId);
    expect(close.status).toBe("moved");
    expect(await statusOf(taskId)).toBe("done");

    // Applied, each on its receipt, and the receipt names the `@own-organise`
    // row that decided (never another rule); nothing waits for the person.
    expect(await pendingCount()).toBe(0);
    const ownOrganise = (
      await q<{ id: string }>(
        `select id from governance_rules where target_pattern = '@own-organise'`
      )
    ).rows[0]!.id;
    const receipts = await q<{ proposal_type: string; rule: string | null }>(
      `select proposal_type, data->'_autoApprove'->>'governanceRuleId' as rule
         from proposals where status = 'auto_approved'
          and proposal_type in ('project.file_entities', 'entity.transition')`
    );
    expect(receipts.rows).toEqual(
      expect.arrayContaining([
        { proposal_type: "project.file_entities", rule: ownOrganise },
        { proposal_type: "entity.transition", rule: ownOrganise },
      ])
    );
  });

  it("a PERSON's task: the agent's filing and closing propose, nothing written", async () => {
    const created = (await personEntities().create({
      profileSlug: "task",
      title: `Founder's task ${randomUUID().slice(0, 8)}`,
      properties: { status: "todo" },
    } as never)) as { entity?: { id?: string } | null; id?: string };
    const taskId = (created.entity?.id ?? created.id)!;
    expect(taskId).toBeTruthy();
    const projectId = await seedProject();
    await nameProjectFocus(projectId);

    const filing = await fileAsAgent(projectId, taskId);
    expect(filing.status).toBe("proposed");
    expect(await filedInto(projectId)).toEqual([]);

    const close = await closeAsAgent(taskId);
    expect(close.status).toBe("proposed");
    expect(await statusOf(taskId)).toBe("todo");
  });

  it("a person edits it in between: filing and closing propose, nothing written", async () => {
    const taskId = await agentCreatesTask();
    const projectId = await seedProject();
    await nameProjectFocus(projectId);

    await personEntities().update({ id: taskId, title: "Mine now" });

    const filing = await fileAsAgent(projectId, taskId);
    expect(filing.status).toBe("proposed");
    expect(await filedInto(projectId)).toEqual([]);

    const close = await closeAsAgent(taskId);
    expect(close.status).toBe("proposed");
    expect(await statusOf(taskId)).toBe("todo");
  });
});

describe("reopening a finished record asks for a yes", () => {
  it("a person's finished task: the agent's reopen proposes, nothing written", async () => {
    const taskId = await agentCreatesTask();
    expect((await moveAsPerson(taskId, "done")).status).toBe("moved");

    const reopened = await reopenAsAgent(taskId);
    expect(reopened.status).toBe("proposed");
    expect(await statusOf(taskId)).toBe("done");
    const { rows } = await q<{ governance_reason: string }>(
      `select governance_reason from proposals where status = 'pending'`
    );
    expect(rows).toEqual([{ governance_reason: "REOPENS_FINISHED" }]);
  });

  it("its own close, taken back in the same session, applies; from another session it asks", async () => {
    const taskId = await agentCreatesTask();
    expect((await closeAsAgent(taskId)).status).toBe("moved");
    const other = await seedSession(null);
    expect((await reopenAsAgent(taskId, other)).status).toBe("proposed");
    expect(await statusOf(taskId)).toBe("done");

    expect((await reopenAsAgent(taskId)).status).toBe("moved");
    expect(await statusOf(taskId)).toBe("todo");
  });

  it("its own close, then a person reopened and closed it: it asks", async () => {
    const taskId = await agentCreatesTask();
    expect((await closeAsAgent(taskId)).status).toBe("moved");
    await moveAsPerson(taskId, "todo");
    await moveAsPerson(taskId, "done");
    expect((await reopenAsAgent(taskId)).status).toBe("proposed");
  });

  it("its own close, which a person approved: it asks, in the same session too", async () => {
    const taskId = await agentCreatesTask();
    // The approval's replay: the agent stays the mover, the person is named.
    const closed = await moveStatus({
      entityId: taskId,
      to: "done",
      expectedFrom: "todo",
      actor: { kind: "agent", userId: USER, agentUserId: AGENT },
      sessionId: WORK,
      approvedProposalId: randomUUID(),
      approvedBy: USER,
    });
    expect(closed.status).toBe("moved");

    expect((await reopenAsAgent(taskId)).status).toBe("proposed");
    expect(await statusOf(taskId)).toBe("done");
  });

  it("the bulk door files it for review too, and a person reopens freely", async () => {
    const ids = [await agentCreatesTask(), await agentCreatesTask()];
    for (const id of ids) await moveAsPerson(id, "done");
    const res = await asAgent(() =>
      updateEntities({
        ctx: {
          db: h.db,
          authenticated: true,
          userId: USER,
          agentUserId: AGENT,
          workspaceId: null,
          sessionId: WORK,
        } as never,
        agentUserId: AGENT,
        source: "agent",
        validate: true,
        items: ids.map((id) => ({
          id,
          patch: { properties: { status: "todo" } },
        })),
      })
    );
    expect(res.items.map((i) => i.verdict)).toEqual(["propose", "propose"]);

    expect((await moveAsPerson(ids[0]!, "todo")).status).toBe("moved");
  });
});

describe("ea47d64e: the project of the session the agent NAMES is a project the person named", () => {
  const projectsCaller = async (sessionId: string) => {
    const { projectsRouter } = await import("../../../routers/projects.js");
    return projectsRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId: USER,
      agentUserId: AGENT,
      workspaceId: null,
      sessionId,
    } as never);
  };

  it("no focus, the agent NAMES a session in the project: filed directly through the tRPC/MCP door", async () => {
    const taskId = await agentCreatesTask();
    const projectId = await seedProject();
    const named = await seedSession(projectId);

    const res = await asAgent(async () =>
      (await projectsCaller(named)).fileEntities({
        projectId,
        entityIds: [taskId],
      })
    );
    expect(res.status).toBe("filed");
    expect(await filedInto(projectId)).toEqual([taskId]);
  });

  it("CONTROL: the SAME session, guessed by the door instead of named — the filing proposes", async () => {
    const taskId = await agentCreatesTask();
    const projectId = await seedProject();
    const guessed = await seedSession(projectId);

    const res = await asAgent(
      async () =>
        (await projectsCaller(guessed)).fileEntities({
          projectId,
          entityIds: [taskId],
        }),
      guessed
    );
    expect(res.status).toBe("proposed");
    expect(await filedInto(projectId)).toEqual([]);
  });
});

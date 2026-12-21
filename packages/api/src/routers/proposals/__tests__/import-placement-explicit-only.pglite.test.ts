/**
 * An import files only into the projects it names (finding 53961544).
 *
 * THE DEFECT: a vault import approved under a run session that inherited a
 * project (from the agent session it was parented to) filed every record that
 * named no project into THAT project: `entities.create` resolved placement from
 * `ctx.sessionId` with no explicit-only rule, though the proposal carried it
 * (`projectPlacement: "explicit"`, commit 7b54979a00 covered the insert, the
 * approval's stamp and the worker, and missed this per-entity ladder).
 *
 * Driven through the REAL `proposals.approve` -> `applyProposalApproval` ->
 * `materializeCompositeGraph` -> `entities.create` on PGlite. Rows:
 *  - an explicit-only graph under a session with a project files NOTHING into
 *    that project, while an op that names a project still files there;
 *  - an ordinary agent capture graph under the same session STILL files into
 *    the session's project (the flag rides the marker, not every composite).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    registerIdentitySignals: async () => undefined,
    getDb: async () => holder.db,
    eventRepository: new Proxy(
      {},
      { get: () => async () => ({ id: randomUUID() }) }
    ),
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => undefined),
}));
vi.mock("../../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logEvent: vi.fn(async () => undefined),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: vi.fn(async () => null),
}));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";

const USER = randomUUID();
const AGENT = randomUUID();
const PERSON_PROFILE = randomUUID();
const EVENT_PROFILE = randomUUID();
let client: PGlite;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

/**
 * The table's plain (non-partial, column-only) unique indexes. The approval's
 * upserts name them as ON CONFLICT targets (`entity_external_links`'
 * provider + external id + connection), and Postgres refuses an ON CONFLICT
 * with no matching unique index.
 */
function uniqueIndexesFor(table: PgTable): string[] {
  const cfg = getTableConfig(table);
  return cfg.indexes
    .map((i) => i.config)
    .filter(
      (c) =>
        c.unique && !c.where && c.columns.every((col) => !(col instanceof SQL))
    )
    .map((c) => {
      const cols = c.columns.map(
        (col) => `"${(col as { name: string }).name}"`
      );
      return `create unique index "${c.name}" on "${cfg.name}" (${cols.join(", ")});`;
    });
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  client.query<T>(sql, params);

/** Loaded in `beforeAll`: its cold import is the whole approval graph. */
let proposalsRouter: (typeof import("../../proposals.js"))["proposalsRouter"];

async function approve(
  proposalId: string,
  extra: Record<string, unknown> = {}
) {
  return proposalsRouter
    .createCaller({
      db: holder.db,
      authenticated: true,
      userId: USER,
      workspaceId: null,
    } as never)
    .approve({ proposalId, ...extra } as never) as Promise<{
    success?: boolean;
  }>;
}

beforeAll(async () => {
  client = new PGlite();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await client.exec(ddlFor(t));
  for (const t of byName.values()) {
    for (const ddl of uniqueIndexesFor(t)) await client.exec(ddl);
  }
  await q(
    `insert into users (id, email, user_type) values ($1,'owner@x.test','human')`,
    [USER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@x.test','agent',$2)`,
    [AGENT, USER]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints)
     values ($1,'person','Person','kind','system','pod',null,true,'{}'::jsonb),
            ($2,'event','Event','kind','system','pod',null,true,'{}'::jsonb)`,
    [PERSON_PROFILE, EVENT_PROFILE]
  );
  holder.db = drizzle(client, { schema });
  // Import the router here, under the setup's budget: inside the first test
  // its cold module graph alone ran past the 30 s test timeout on a loaded box.
  ({ proposalsRouter } = await import("../../proposals.js"));
}, 120_000);

const SESSION_PROJECT = randomUUID(); // the project the run session inherited
const NAMED_PROJECT = randomUUID(); // the project an op names
const RUN_SESSION = randomUUID();

async function filedInto(title: string): Promise<string[]> {
  const { rows } = await q<{ target_entity_id: string }>(
    `select r.target_entity_id from relations r join entities e on e.id = r.source_entity_id
      where e.title = $1 and r.type = 'belongs_to_project'`,
    [title]
  );
  // DISTINCT: entities.create files the record and the approval's own stamp
  // files it again. Production dedups on `relations_belongs_to_project_unique`
  // (a SQL migration, not in the Drizzle schema this PGlite DDL is built from),
  // so here the same edge lands twice. The question is WHICH projects.
  return [...new Set(rows.map((r) => r.target_entity_id))];
}

async function pendingGraph(
  titles: Array<{ title: string; projectId?: string }>,
  data: Record<string, unknown>
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, created_by, agent_user_id, subject_user_id, session_id)
     values ($1,'pending','capture.graph','entity',$2,$3::jsonb,$4,$4,$5,$6)`,
    [
      id,
      randomUUID(),
      JSON.stringify({
        operations: titles.map((t, i) => ({
          op: "create_entity",
          ref: `p${i}`,
          profileSlug: "person",
          properties: {},
          title: t.title,
          ...(t.projectId ? { projectId: t.projectId } : {}),
        })),
        source: "import",
        ...data,
      }),
      AGENT,
      USER,
      RUN_SESSION,
    ]
  );
  return id;
}

describe("approving a graph under a session that has a project", () => {
  beforeAll(async () => {
    await q(
      `insert into projects (id, user_id, name) values ($1,$2,'Synap'), ($3,$2,'Hashguard')`,
      [SESSION_PROJECT, USER, NAMED_PROJECT]
    );
    await q(
      `insert into focus_sessions (id, user_id, title, goal, project_id) values ($1,$2,'Import run','Import',$3)`,
      [RUN_SESSION, USER, SESSION_PROJECT]
    );
  });

  it("an explicit-only (import) graph files nothing into the session's project; an op that names one still files", async () => {
    const proposalId = await pendingGraph(
      [
        { title: "Loose import note" },
        { title: "Hashguard import note", projectId: NAMED_PROJECT },
      ],
      { projectPlacement: "explicit" }
    );
    const res = await approve(proposalId);
    expect(res.success).toBe(true);
    expect(await filedInto("Loose import note")).toEqual([]);
    expect(await filedInto("Hashguard import note")).toEqual([NAMED_PROJECT]);
  });

  it("an ordinary agent capture graph still files into the session's project", async () => {
    const proposalId = await pendingGraph([{ title: "Agent capture note" }], {
      source: "intelligence",
    });
    const res = await approve(proposalId);
    expect(res.success).toBe(true);
    expect(await filedInto("Agent capture note")).toEqual([SESSION_PROJECT]);
  });
});

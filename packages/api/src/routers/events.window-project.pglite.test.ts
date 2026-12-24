/**
 * `events.window({ projectId })` — what happened in a project (founder answer
 * "project-activity", 15 Dec 2026: "through the things filed in the
 * project"), on PGlite through the REAL procedure, the real project lens
 * (`projectLensWhere`, `belongs_to_project`), the real events floor and the
 * real `EventRepository` SQL. Nothing is stubbed between the rows and the
 * answer.
 *
 * Cast: A owns space WS and project P; B owns project PB (A cannot see it).
 *   R_FILED   a record filed into P                      → in
 *   R_LATER   a record filed into P only mid-test        → in once filed,
 *             with its events from BEFORE the filing (its past comes along)
 *   R_OUT     a record in WS, never filed                → out on its own
 *   S_P       a session of P: an event inside it about R_OUT, and an event
 *             about S_P itself                           → both in
 *   S_O       a session of no project, with an event     → out
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const Repo = actual.EventRepository as new (sql: unknown) => unknown;
  const repo = new Repo({
    unsafe: async (sql: string, params: unknown[]) =>
      (await client.query(sql, params)).rows,
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: repo,
    getEventRepository: () => repo,
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { EVENTS_SCOPE_MAX_IDS } from "@synap/database";
import "../access/grant-read.js";
import { eventsRouter } from "./events.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const A = randomUUID();
const B = randomUUID();
const WS = randomUUID();
const P = randomUUID();
const PB = randomUUID();
const P_BIG = randomUUID();
const TASK = randomUUID();
const R_FILED = randomUUID();
const R_LATER = randomUUID();
const R_OUT = randomUUID();
const S_P = randomUUID();
const S_O = randomUUID();

const E = {
  onFiled: randomUUID(),
  onLater: randomUUID(),
  onOut: randomUUID(),
  inSession: randomUUID(),
  aboutSession: randomUUID(),
  otherSession: randomUUID(),
};
const nameOf = new Map<string, string>(
  Object.entries(E).map(([k, v]) => [v, k])
);
const names = (rows: Array<{ id: string }>) =>
  rows.map((r) => nameOf.get(r.id) ?? r.id).sort();

const FROM = "2026-12-01T00:00:00.000Z";
const TO = "2026-12-15T00:00:00.000Z";
const caller = (userId: string) =>
  eventsRouter.createCaller({ authenticated: true, userId } as never);
const window = (userId: string, input: Record<string, unknown>) =>
  caller(userId).window({ from: FROM, to: TO, ...input } as never);

const file = (record: string, project: string) =>
  q(
    `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type) values ($1,$2,null,$3,$4,'belongs_to_project')`,
    [randomUUID(), A, record, project]
  );

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));

  for (const u of [A, B]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), u]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
    [WS, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, A]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1,$2,null,'P','active'),($3,$4,null,'PB','active'),($5,$2,null,'Big','active')`,
    [P, A, PB, B, P_BIG]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope) values ($1,'task','Task','kind','system','workspace')`,
    [TASK]
  );
  for (const id of [R_FILED, R_LATER, R_OUT]) {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version)
       values ($1,$2,$3,$4,'task','t','{}'::jsonb,1)`,
      [id, A, WS, TASK]
    );
  }
  await file(R_FILED, P);
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, goal, status, metadata, expected_outputs, created_at, updated_at, started_at)
     values ($1,$2,$3,$4,'In P','active','{}'::jsonb,'[]'::jsonb,now(),now(),now()),
            ($5,$2,$3,null,'Elsewhere','active','{}'::jsonb,'[]'::jsonb,now(),now(),now())`,
    [S_P, A, WS, P, S_O]
  );

  const ev = (
    id: string,
    at: string,
    subject: { type: string; id: string },
    sessionId: string | null = null
  ) =>
    q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, session_id)
       values ($1, $2, 'entity.update.completed', $3, $4, '{}'::jsonb, $5, $6, $7)`,
      [id, at, subject.id, subject.type, A, WS, sessionId]
    );
  await ev(E.onFiled, "2026-12-10T10:00:00Z", { type: "entity", id: R_FILED });
  // Before R_LATER is ever filed: its past.
  await ev(E.onLater, "2026-12-02T10:00:00Z", { type: "entity", id: R_LATER });
  await ev(E.onOut, "2026-12-10T11:00:00Z", { type: "entity", id: R_OUT });
  await ev(
    E.inSession,
    "2026-12-10T12:00:00Z",
    { type: "entity", id: R_OUT },
    S_P
  );
  await ev(E.aboutSession, "2026-12-10T13:00:00Z", {
    type: "focus_session",
    id: S_P,
  });
  await ev(
    E.otherSession,
    "2026-12-10T14:00:00Z",
    { type: "entity", id: R_OUT },
    S_O
  );
}, 120_000);

describe("events.window — a project reads what is filed in it", () => {
  it("its filed records, and what happened inside and about its sessions", async () => {
    const w = await window(A, { projectId: P });
    expect(names(w.items)).toEqual(
      ["aboutSession", "inSession", "onFiled"].sort()
    );
    expect(w).not.toHaveProperty("truncated");
  });

  it("a record filed later shows its past", async () => {
    await file(R_LATER, P);
    const w = await window(A, { projectId: P });
    expect(names(w.items)).toEqual(
      ["aboutSession", "inSession", "onFiled", "onLater"].sort()
    );
  });

  it("a project the viewer cannot see is not found, never an empty window", async () => {
    await expect(window(A, { projectId: PB })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("a project is a broad scope: a month at most unless narrowed", async () => {
    await expect(
      caller(A).window({
        from: "2026-10-01T00:00:00.000Z",
        to: TO,
        projectId: P,
      } as never)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("more records than one read names: the answer says its scope was cut", async () => {
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, version)
       select gen_random_uuid(), $1, $2, $3, 'task', 't', '{}'::jsonb, 1 from generate_series(1, $4::int)`,
      [A, WS, TASK, EVENTS_SCOPE_MAX_IDS + 1]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type)
       select gen_random_uuid(), $1, null, id, $2, 'belongs_to_project' from entities where title = 't' and id not in ($3, $4, $5)`,
      [A, P_BIG, R_FILED, R_LATER, R_OUT]
    );
    const w = await window(A, { projectId: P_BIG });
    expect(w.truncated).toBe("scope");
  });
});

describe("events.window — who acted", () => {
  it("an event that names its agent is the agent's, even when it never claims is_agent (the echo and the owed facts)", async () => {
    const AGENT = randomUUID();
    const named = randomUUID();
    const unnamed = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'agent')`, [
      AGENT,
      `${AGENT}@example.test`,
    ]);
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, agent_user_id)
       values ($1, '2026-12-11T10:00:00Z', 'entity.update.completed', $3, 'entity', '{}'::jsonb, $4, $5, $6),
              ($2, '2026-12-11T09:00:00Z', 'entity.update.completed', $3, 'entity', '{}'::jsonb, $4, $5, null)`,
      [named, unnamed, R_FILED, A, WS, AGENT]
    );
    const w = await window(A, {
      subjectIds: [R_FILED],
      subjectTypes: ["entity"],
    });
    const actorOf = (id: string) => w.items.find((i) => i.id === id)?.actor;
    expect(actorOf(named)).toEqual({ kind: "agent", id: AGENT });
    expect(actorOf(unnamed)).toEqual({ kind: "person", id: A });
  });
});

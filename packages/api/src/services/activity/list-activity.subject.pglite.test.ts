/**
 * `activity.list({ subject })` on PGlite — an object page's history line,
 * through the REAL door: only the acts ON that object (the proposals about it
 * and their decisions), on the same floor as every other filter, so another
 * person's acts it cannot see never come back.
 *
 * Fixture (USER is a member of W1 only; STRANGER of W2 only):
 *   E        the entity the line is about, in W1
 *   P_CREATE AGENT's create of E, USER approved it → proposal + decision rows
 *   P_EDIT   USER's own direct edit of E (an auto-approved receipt)
 *   P_REJ    AGENT's change to E that USER rejected → proposal + decision rows
 *   P_PEND   AGENT's change to E still waiting
 *   P_ELSE   an edit of ANOTHER entity → never a row of E
 *   P_W2     STRANGER's edit of E filed in W2, which USER cannot see
 *   P_MINE   STRANGER's PERSONAL (no space) edit of E → only theirs
 *   E_BODY / P_BODY  an entity created with a body document: its create is
 *            filed under the DOCUMENT's id, and E_BODY's `source_proposal_id`
 *            names it — still E_BODY's creation (`proposalSubjectCondition`)
 *   R_RUN, S_WORK  an automation run and a work session in W1: work ON
 *            things, never an act on one object
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  tables: [] as unknown[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { is } = await import("drizzle-orm");
  const { PgTable } = await import("drizzle-orm/pg-core");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const tables = Object.entries(actual).filter(([, v]) => is(v, PgTable));
  h.tables = tables.map(([, v]) => v);
  const pg = drizzle(client, { schema: Object.fromEntries(tables) as never });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import type { ActivityRow } from "@synap-core/types/activity";
import { activityRouter } from "../../routers/activity.js";

const USER = "user-1";
const STRANGER = "user-2";
const AGENT = "agent-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const def =
      c.primary && type === "uuid" ? " default gen_random_uuid()" : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  const schema = cfg.schema ? `"${cfg.schema}".` : "";
  return `create table if not exists ${schema}"${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const NOW = Date.now();
const ago = (mins: number) => new Date(NOW - mins * 60_000).toISOString();

const W1 = randomUUID();
const W2 = randomUUID();
const E = randomUUID();
const E_OTHER = randomUUID();
const E_BODY = randomUUID();
const D_BODY = randomUUID();
const P_CREATE = randomUUID();
const P_EDIT = randomUUID();
const P_REJ = randomUUID();
const P_PEND = randomUUID();
const P_ELSE = randomUUID();
const P_W2 = randomUUID();
const P_MINE = randomUUID();
const P_BODY = randomUUID();
const A1 = randomUUID();
const R_RUN = randomUUID();
const S_WORK = randomUUID();

const proposal = (p: {
  id: string;
  status: string;
  targetId: string;
  targetType?: string;
  proposalType?: string;
  at: string;
  agent?: string | null;
  by?: string;
  ws?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}) =>
  q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, agent_user_id, created_by, subject_user_id, reviewed_by, reviewed_at, created_at, updated_at)
     values ($1,$2,$3,$4,$5,'{}'::jsonb,$6,$7,$8,$8,$9,$10,$11,$11)`,
    [
      p.id,
      p.ws === undefined ? W1 : p.ws,
      p.targetType ?? "entity",
      p.targetId,
      p.proposalType ?? "update",
      p.status,
      p.agent === undefined ? AGENT : p.agent,
      p.by ?? USER,
      p.reviewedBy ?? null,
      p.reviewedAt ?? null,
      p.at,
    ]
  );

const ctx = (userId: string) =>
  ({ db: null, authenticated: true, userId }) as never;
const list = (
  input: Parameters<ReturnType<typeof activityRouter.createCaller>["list"]>[0],
  userId = USER
) => activityRouter.createCaller(ctx(userId)).list(input);
const ids = (rows: ActivityRow[]) => rows.map((r) => r.id);

beforeAll(async () => {
  for (const t of h.tables) {
    const cfg = getTableConfig(t as PgTable);
    if (cfg.schema)
      await h.client!.exec(`create schema if not exists "${cfg.schema}";`);
    await h.client!.exec(ddlFor(t as PgTable));
  }
  await q(
    `insert into workspaces (id, name) values ($1,'Sales'), ($2,'Theirs')`,
    [W1, W2]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id) values ($1,$2,$3), ($4,$5,$6)`,
    [randomUUID(), W1, USER, randomUUID(), W2, STRANGER]
  );
  await q(
    `insert into users (id, name, email, user_type, agent_metadata, created_by_user_id) values
      ($1,'Antoine','a@x.io','human',null,null),
      ($2,'Claude','agent@x.io','agent','{"agentType":"claude-code"}'::jsonb,$1),
      ($3,'Stranger','s@x.io','human',null,null)`,
    [USER, AGENT, STRANGER]
  );
  await q(
    `insert into entities (id, workspace_id, title, source_proposal_id) values
      ($1,$4,'Maison Delorme',$5), ($2,$4,'Elsewhere',null), ($3,$4,'With a body',$6)`,
    [E, E_OTHER, E_BODY, W1, P_CREATE, P_BODY]
  );

  await proposal({
    id: P_CREATE,
    status: "approved",
    targetId: E,
    proposalType: "create",
    at: ago(60),
    reviewedBy: USER,
    reviewedAt: ago(59),
  });
  await proposal({
    id: P_EDIT,
    status: "auto_approved",
    targetId: E,
    at: ago(30),
    agent: null,
  });
  await proposal({
    id: P_REJ,
    status: "rejected",
    targetId: E,
    at: ago(20),
    reviewedBy: USER,
    reviewedAt: ago(19),
  });
  await proposal({ id: P_PEND, status: "pending", targetId: E, at: ago(10) });
  await proposal({
    id: P_ELSE,
    status: "auto_approved",
    targetId: E_OTHER,
    at: ago(9),
  });
  await proposal({
    id: P_W2,
    status: "auto_approved",
    targetId: E,
    at: ago(8),
    agent: null,
    by: STRANGER,
    ws: W2,
  });
  await proposal({
    id: P_MINE,
    status: "auto_approved",
    targetId: E,
    at: ago(7),
    agent: null,
    by: STRANGER,
    ws: null,
  });
  // Filed under the body document's id, as the pending door keys it.
  await proposal({
    id: P_BODY,
    status: "auto_approved",
    targetId: D_BODY,
    targetType: "document",
    proposalType: "create",
    at: ago(40),
  });

  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, status) values ($1,$2,$3,'Enrich','event','active')`,
    [A1, W1, USER]
  );
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, status, started_at, completed_at) values ($1,$2,$3,'completed',$4,$4)`,
    [R_RUN, A1, W1, ago(5)]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, expected_outputs, metadata, origin, created_at, started_at, updated_at)
     values ($1,$2,$3,'Follow up the leads','active','[]'::jsonb,'{}'::jsonb,'human',$4,$4,$4)`,
    [S_WORK, USER, W1, ago(6)]
  );
});

describe("activity.list({ subject }) — the acts on one object", () => {
  it("returns only that object's acts, newest first: proposals and their decisions", async () => {
    const { items, nextCursor } = await list({
      subject: { kind: "entity", id: E },
      limit: 100,
    });
    expect(nextCursor).toBeNull();
    expect(ids(items)).toEqual([
      `proposal:${P_PEND}`,
      `decision:${P_REJ}`,
      `proposal:${P_REJ}`,
      `proposal:${P_EDIT}`,
      `decision:${P_CREATE}`,
      `proposal:${P_CREATE}`,
    ]);
    // Without the filter the same viewer sees the other object's act and the
    // work around it: the filter is what narrows.
    const all = ids((await list({ limit: 100 })).items);
    expect(all).toContain(`proposal:${P_ELSE}`);
    expect(all).toContain(`run:${R_RUN}`);
    expect(all).toContain(`session:${S_WORK}`);
  });

  it("never returns another person's act on it that the viewer cannot see", async () => {
    const mine = ids(
      (await list({ subject: { kind: "entity", id: E }, limit: 100 })).items
    );
    expect(mine).not.toContain(`proposal:${P_W2}`);
    expect(mine).not.toContain(`proposal:${P_MINE}`);
    // The stranger, on the same object: their own two acts, none of USER's.
    const theirs = ids(
      (await list({ subject: { kind: "entity", id: E }, limit: 100 }, STRANGER))
        .items
    );
    expect(theirs.sort()).toEqual(
      [`proposal:${P_W2}`, `proposal:${P_MINE}`].sort()
    );
  });

  it("counts the create filed under its body document's id (the one subject derivation)", async () => {
    const { items } = await list({
      subject: { kind: "entity", id: E_BODY },
      limit: 100,
    });
    expect(ids(items)).toEqual([`proposal:${P_BODY}`]);
  });

  it("pages the object's acts with the shared cursor, none skipped or repeated", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = await list({
        subject: { kind: "entity", id: E },
        limit: 2,
        cursor,
      });
      seen.push(...ids(page.items));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
  });

  it("an object with no acts is an empty page, never another object's", async () => {
    const { items, nextCursor } = await list({
      subject: { kind: "entity", id: randomUUID() },
    });
    expect(items).toEqual([]);
    expect(nextCursor).toBeNull();
  });
});

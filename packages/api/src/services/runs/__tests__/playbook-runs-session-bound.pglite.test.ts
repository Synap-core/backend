/**
 * A playbook's runs list counts EVERY run of it (intake follow-ups, session
 * d9cadfed): its `playbook_runs` rows AND a run session bound to it by
 * `playbook_id` with no ledger row (the import door's runs of the pod's
 * Import playbook). Before, such a run was in neither the playbook ledger nor
 * the session ledger (which lists only `work` sessions), while the process
 * read counted it.
 *
 * Through the REAL `listRuns` / `getRun` on PGlite (tables generated from the
 * Drizzle definitions). Rows rule out:
 *   - "ledger only" (the defect): the import run must be listed, under its
 *     session id, and `getRun` must open it on its own session's activity;
 *   - "every session with a playbook_id": a followed `work` session stays the
 *     session ledger's, an automation's session stays the automation's, a
 *     colleague's run session is not listed, a ledger run's session is not
 *     listed twice;
 *   - "any playbook": the flow filter holds.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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
  const d = await h.init();
  return { ...actual, db: d, getDb: async () => d };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { getRun, listRuns } from "../index.js";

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
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (type === "jsonb" && d && typeof d === "object" && !("queryChunks" in d)) {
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
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  const name = cfg.schema ? `"${cfg.schema}"."${cfg.name}"` : `"${cfg.name}"`;
  const pre = cfg.schema ? `create schema if not exists "${cfg.schema}"; ` : "";
  return `${pre}create table if not exists ${name} (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const COLLEAGUE = randomUUID();
const WS = randomUUID();
const PLAYBOOK = randomUUID();
const OTHER_PLAYBOOK = randomUUID();

let ledgerRun: string;
let ledgerSession: string;
let importRun: string;
let followed: string;
let automationSession: string;
let colleagues: string;
let otherPlaybookRun: string;

async function session(opts: {
  playbookId: string | null;
  metadata: Record<string, unknown>;
  origin?: string;
  userId?: string;
  startedHoursAgo?: number;
}): Promise<string> {
  const id = randomUUID();
  const room = randomUUID();
  await q(
    `insert into channels (id, context_object_type, context_object_id) values ($1, 'focus_session', $2)`,
    [room, id]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, origin, playbook_id, channel_id, metadata, started_at, updated_at)
     values ($1, $2, $3, 'g', 'active', $4, $5, $6, $7::jsonb, now() - make_interval(hours => $8::int), now())`,
    [
      id,
      opts.userId ?? OWNER,
      WS,
      opts.origin ?? "human",
      opts.playbookId,
      room,
      JSON.stringify(opts.metadata),
      opts.startedHoursAgo ?? 1,
    ]
  );
  return id;
}

beforeAll(async () => {
  await h.init();
  for (const table of Object.values(schema)) {
    try {
      getTableConfig(table as PgTable);
    } catch {
      continue;
    }
    await h.client!.exec(ddlFor(table as PgTable)).catch(() => undefined);
  }
  for (const [id, email] of [
    [OWNER, "o@x.test"],
    [COLLEAGUE, "c@x.test"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, 'U', 'human')`,
      [id, email]
    );
  }
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'W', $2)`, [
    WS,
    OWNER,
  ]);
  for (const [id, role] of [
    [OWNER, "owner"],
    [COLLEAGUE, "member"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), WS, id, role]
    );
  }
  await q(
    `insert into playbooks (id, name, workspace_id) values ($1, 'Import', null), ($2, 'Other', $3)`,
    [PLAYBOOK, OTHER_PLAYBOOK, WS]
  );

  // A dispatched run: its ledger row names its session.
  ledgerSession = await session({
    playbookId: PLAYBOOK,
    metadata: {},
    origin: "agent",
    startedHoursAgo: 3,
  });
  ledgerRun = randomUUID();
  await q(
    `insert into playbook_runs (id, playbook_id, workspace_id, session_id, status, started_at)
     values ($1, $2, $3, $4, 'running', now() - interval '3 hours')`,
    [ledgerRun, PLAYBOOK, WS, ledgerSession]
  );
  // The import door's run: bound by id, no ledger row.
  importRun = await session({
    playbookId: PLAYBOOK,
    metadata: { intake: { door: "import" } },
    startedHoursAgo: 2,
  });
  // A person's session that follows the playbook: `work`, the session ledger's.
  followed = await session({
    playbookId: PLAYBOOK,
    metadata: { followedVia: { at: "t" } },
  });
  // An automation's session: the automation ledger's.
  automationSession = await session({
    playbookId: PLAYBOOK,
    metadata: { automationRunId: randomUUID() },
    origin: "automation",
  });
  // A colleague's import run: not this reader's to see.
  colleagues = await session({
    playbookId: PLAYBOOK,
    metadata: { intake: { door: "import" } },
    userId: COLLEAGUE,
  });
  // Another playbook's bound run: outside the flow filter.
  otherPlaybookRun = await session({
    playbookId: OTHER_PLAYBOOK,
    metadata: { intake: { door: "import" } },
  });
});

describe("a playbook's runs list its bound run sessions", () => {
  it("lists the ledger run and the import run, nothing else, newest first", async () => {
    const runs = await listRuns({
      userId: OWNER,
      flowType: "playbook",
      flowId: PLAYBOOK,
    });
    expect(runs.map((r) => r.id)).toEqual([importRun, ledgerRun]);
    expect(runs[0]).toMatchObject({
      flowType: "playbook",
      flowId: PLAYBOOK,
      flowName: "Import",
      status: "running",
    });
    for (const id of [
      ledgerSession,
      followed,
      automationSession,
      colleagues,
      otherPlaybookRun,
    ]) {
      expect(runs.map((r) => r.id)).not.toContain(id);
    }
  });

  it("the session ledger keeps the followed session and never lists the import run", async () => {
    const sessions = (
      await listRuns({ userId: OWNER, flowType: "session" })
    ).map((r) => r.id);
    expect(sessions).toContain(followed);
    expect(sessions).not.toContain(importRun);
  });

  it("getRun opens the import run on its own session", async () => {
    const detail = await getRun({
      userId: OWNER,
      flowType: "playbook",
      id: importRun,
    });
    expect(detail?.run).toMatchObject({ id: importRun, flowType: "playbook" });
    expect(detail?.playbookDetail).toBeNull();
    expect(detail?.sessionActivity?.sessionId).toBe(importRun);
    expect(
      await getRun({ userId: COLLEAGUE, flowType: "playbook", id: importRun })
    ).toBeNull();
  });
});

/**
 * The runs feed's `lastActivityAt` reads the session's agent's own Working
 * clock (`readSessionAgentWorkAt` → `sessionLastAgentWorkSql`, the needs-you
 * rule's clock, the one the reapers read since W0-g), on PGlite. A lane that
 * only reports in its room never moves its session's `updated_at`: the feed
 * read it idle (diagnose's `idle` stall) while the reaper read it worked.
 *
 * Counts: its agent's evidence of work (an agent room post, turn, proposal or
 * event). Not: a person's post, the pod's notices (`bot`), a coordination post
 * another session sent (`sessionPost`). The clock is read APART from the
 * list: a failed clock read leaves `lastActivityAt` unmeasured (`null`),
 * never `updated_at` alone, and the list still renders.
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
import { listRuns } from "../index.js";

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
const WS = randomUUID();
const PLAYBOOK = randomUUID();
const MIN = 60_000;

/** An open session, last touched `updatedMinAgo` ago, with its own room. */
async function session(updatedMinAgo: number) {
  const id = randomUUID();
  const room = randomUUID();
  await q(
    `insert into channels (id, context_object_type, context_object_id) values ($1, 'focus_session', $2)`,
    [room, id]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, origin, channel_id, metadata, started_at, updated_at)
     values ($1, $2, $3, 'g', 'active', 'agent', $4, '{}'::jsonb, now() - interval '1 day', now() - make_interval(mins => $5::int))`,
    [id, OWNER, WS, room, updatedMinAgo]
  );
  return { id, room };
}

/** A post in `channelId`, `minAgo` ago. */
async function post(
  channelId: string,
  minAgo: number,
  authorType: string,
  metadata: Record<string, unknown> = {}
) {
  await q(
    `insert into messages (id, channel_id, content, author_type, metadata, timestamp)
     values ($1, $2, 'x', $3, $4::jsonb, now() - make_interval(mins => $5::int))`,
    [randomUUID(), channelId, authorType, JSON.stringify(metadata), minAgo]
  );
}

const minutesAgo = (d: Date | null) =>
  d === null ? null : Math.round((Date.now() - d.getTime()) / MIN);

let reporting: string;
let notAgent: string;
let touched: string;
let runId: string;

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
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'O', 'human')`,
    [OWNER]
  );
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'W', $2)`, [
    WS,
    OWNER,
  ]);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, OWNER]
  );

  // A lane that only reports in its room: touched 5 h ago, posted 10 min ago.
  const a = await session(300);
  await post(a.room, 10, "ai_agent");
  reporting = a.id;
  // A person's post, the pod's notice and a lead's coordination post: none
  // is this session's agent at work.
  const b = await session(300);
  await post(b.room, 15, "human");
  await post(b.room, 10, "bot");
  await post(b.room, 5, "ai_agent", {
    sessionPost: { intent: "fyi", from: { sessionId: randomUUID() } },
  });
  notAgent = b.id;
  // Touched more recently than its agent's last post: the touch wins.
  const c = await session(60);
  await post(c.room, 180, "ai_agent");
  touched = c.id;

  // A playbook run whose agent posted in its session's room 20 min ago.
  await q(
    `insert into playbooks (id, name, workspace_id) values ($1, 'Lane', $2)`,
    [PLAYBOOK, WS]
  );
  const e = await session(300);
  await post(e.room, 20, "ai_agent");
  runId = randomUUID();
  await q(
    `insert into playbook_runs (id, playbook_id, workspace_id, session_id, status, started_at)
     values ($1, $2, $3, $4, 'running', now() - interval '1 day')`,
    [runId, PLAYBOOK, WS, e.id]
  );
  await q(`update focus_sessions set playbook_id = $1 where id = $2`, [
    PLAYBOOK,
    e.id,
  ]);
});

const sessionRuns = async () =>
  new Map(
    (await listRuns({ userId: OWNER, flowType: "session" })).map((r) => [
      r.id,
      r,
    ])
  );

describe("lastActivityAt reads the agent's Working clock", () => {
  it("a session whose agent only reports in its room is active at its last post", async () => {
    const at = (await sessionRuns()).get(reporting)?.lastActivityAt ?? null;
    expect(at).toBeInstanceOf(Date);
    expect(minutesAgo(at)).toBe(10);
  });

  it("a person's post, a notice and another session's coordination post are not its agent at work", async () => {
    const runs = await sessionRuns();
    expect(minutesAgo(runs.get(notAgent)?.lastActivityAt ?? null)).toBe(300);
    // The later of the two: here the touch.
    expect(minutesAgo(runs.get(touched)?.lastActivityAt ?? null)).toBe(60);
  });

  it("a playbook run reads its session's clock the same way", async () => {
    const runs = await listRuns({ userId: OWNER, flowType: "playbook" });
    const run = runs.find((r) => r.id === runId);
    expect(run).toBeDefined();
    expect(minutesAgo(run!.lastActivityAt)).toBe(20);
  });

  it("a FAILED clock read leaves lastActivityAt unmeasured, and the list still renders", async () => {
    await h.client!.exec(`alter table chat_turns rename to chat_turns_gone`);
    try {
      const runs = await sessionRuns();
      expect(runs.get(reporting)).toBeDefined();
      expect(runs.get(reporting)?.lastActivityAt).toBeNull();
      expect(runs.get(touched)?.lastActivityAt).toBeNull();
    } finally {
      await h.client!.exec(`alter table chat_turns_gone rename to chat_turns`);
    }
  });
});

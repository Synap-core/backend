/**
 * The lean and brief reads read only the packet sections their answer keeps
 * (`LEAN_PACKET_SECTIONS`, `BRIEF_PACKET_SECTIONS`); the full read reads every
 * section, as before. WHY: lean and brief built the whole packet (about 30
 * reads) and trimmed it afterwards, so they saved no database time while
 * `synap_get_session` was the pod's costliest agent tool (22 Dec 2026: 595
 * calls in 30 min, 2.06 s mean, Postgres saturated).
 *
 * Three facts, each on the real packet over PGlite:
 *  - lean and brief ANSWER exactly what they answered when built from every
 *    section (same rows, same clock);
 *  - they run fewer reads (statements sent to the database, and named readers
 *    of sections they drop are never called);
 *  - the full read calls every reader and carries no "not read" section.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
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
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

// Named section readers, spied and passed through: three sections lean and
// brief drop, two that lean keeps (gates is dropped by brief).
const { spy } = vi.hoisted(() => ({
  spy: (m: Record<string, unknown>, name: string) => ({
    ...m,
    [name]: vi.fn(m[name] as (...a: unknown[]) => unknown),
  }),
}));
vi.mock("../session-notify.js", async (o) =>
  spy(await o<Record<string, unknown>>(), "readSessionMuted")
);
vi.mock("../rerun-session.js", async (o) =>
  spy(await o<Record<string, unknown>>(), "assessRerunAvailability")
);
vi.mock("../../agent-dispatch/session-external-agent.js", async (o) =>
  spy(await o<Record<string, unknown>>(), "readSessionExternalAgent")
);
vi.mock("../session-gates.js", async (o) =>
  spy(await o<Record<string, unknown>>(), "readSessionGates")
);
vi.mock("../room-messages.js", async (o) =>
  spy(await o<Record<string, unknown>>(), "readSessionRoom")
);

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db, focusSessions, eq } from "@synap/database";
import {
  PACKET_SECTION_NOT_READ,
  projectContinuationPacket,
} from "../continuation-packet.js";
import { projectLeanContinuation, readLeanSession } from "../session-lean.js";
import { projectSessionBrief, readSessionBrief } from "../session-brief.js";
import { readSessionMuted } from "../session-notify.js";
import { assessRerunAvailability } from "../rerun-session.js";
import { readSessionExternalAgent } from "../../agent-dispatch/session-external-agent.js";
import { readSessionGates } from "../session-gates.js";
import { readSessionRoom } from "../room-messages.js";

const OWNER = "user-owner";
const MINE = randomUUID();
const CH = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
/**
 * The answer with every untrusted-content fence's nonce made one value: `fenceUntrustedData`
 * draws a fresh random nonce on each build (so a fenced text cannot close its own fence), and
 * two builds of the same rows are equal everywhere else. Without it the lean row compared two
 * random nonces and failed on the unchanged code (draft tests, 22 Dec 2026).
 */
function sameFences<T>(answer: T): T {
  return JSON.parse(
    JSON.stringify(answer).replace(
      /(UNTRUSTED CONTENT|between the) [0-9a-f]{12}/g,
      "$1 <nonce>"
    )
  ) as T;
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

async function rowOf(id: string) {
  const [row] = await db
    .select()
    .from(focusSessions)
    .where(eq(focusSessions.id, id));
  return row!;
}

/** Statements sent to the database while `fn` runs. */
async function statementsOf<T>(fn: () => Promise<T>) {
  const counter = vi.spyOn(h.client!, "query");
  try {
    const value = await fn();
    return { value, statements: counter.mock.calls.length };
  } finally {
    counter.mockRestore();
  }
}

const READERS = {
  readSessionMuted,
  assessRerunAvailability,
  readSessionExternalAgent,
  readSessionGates,
  readSessionRoom,
};
const calls = () =>
  Object.fromEntries(
    Object.entries(READERS).map(([k, f]) => [k, vi.mocked(f).mock.calls.length])
  );

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, created_at, updated_at)
     values ($1, $2, null, 'ai_thread', now(), now())`,
    [CH, OWNER]
  );
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, project_id, title, goal, status, expected_outputs, metadata, origin, channel_id, created_at, updated_at, started_at)
     values ($1, $2, null, null, 'Mine', 'Ship it', 'active', $3::jsonb, '{}'::jsonb, 'human', $4, now(), now(), now())`,
    [
      MINE,
      OWNER,
      JSON.stringify([
        { label: "Write the handler", kind: "task", key: "handler" },
        {
          label: "Approve the plan",
          kind: "decision",
          key: "plan",
          owner: "human",
        },
      ]),
      CH,
    ]
  );
  for (let i = 0; i < 5; i++) {
    await q(
      `insert into messages (id, channel_id, role, author_type, user_id, content, timestamp, ephemeral, hash, previous_hash)
       values ($1, $2, 'user', 'human', $3, $4, $5, false, 'h', '')`,
      [
        randomUUID(),
        CH,
        OWNER,
        `message ${i}`,
        minutesAgo(60 - i).toISOString(),
      ]
    );
  }
  await q(
    `insert into proposals (id, target_type, target_id, proposal_type, data, status, session_id, created_by, reviewed_by, reviewed_at, created_at, updated_at)
     values ($1, 'focus_session', $2, 'dev.deploy_approval', $3::jsonb, 'approved', $5, $4, $4, now(), now(), now())`,
    [
      randomUUID(),
      MINE,
      JSON.stringify({
        sessionId: MINE,
        repo: "synap-backend",
        branch: "perf/x",
        commitSha: "a0a0a0a0a0a0",
        gateReport: { passed: true },
        targetHost: "pod-prod",
        deployCommand: "git push origin a0a0a0a0a0a0:main",
        step: "push",
      }),
      OWNER,
      // The session as its own parameter: target_id is text and session_id
      // a uuid, and one parameter cannot be deduced as both.
      MINE,
    ]
  );
});

beforeEach(() => {
  // One clock for every build in a test: `live.measuredAt` and every window
  // read off `now` are then equal between two builds of the same rows.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
  for (const f of Object.values(READERS)) vi.mocked(f).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("full detail reads every section, as before", () => {
  it("calls every named reader once and carries no section left unread", async () => {
    const full = await projectContinuationPacket(await rowOf(MINE), {
      database: db,
      userId: OWNER,
    });
    expect(calls()).toEqual({
      readSessionMuted: 1,
      assessRerunAvailability: 1,
      readSessionExternalAgent: 1,
      readSessionGates: 1,
      readSessionRoom: 1,
    });
    expect(JSON.stringify(full)).not.toContain(PACKET_SECTION_NOT_READ);
  });
});

describe("lean reads only what it answers", () => {
  it("answers exactly what the packet built from every section projects", async () => {
    const row = await rowOf(MINE);
    const before = projectLeanContinuation(
      await projectContinuationPacket(row, {
        database: db,
        userId: OWNER,
        ownerDeploys: "own",
      })
    );
    const lean = await readLeanSession(row, { userId: OWNER, database: db });
    expect(sameFences(lean.continuation)).toEqual(sameFences(before));
    expect(JSON.stringify(lean)).not.toContain(PACKET_SECTION_NOT_READ);
    // Not vacuous: the fixture fills what lean keeps.
    expect(lean.continuation.room.status).toBe("ok");
    expect(lean.continuation.gates.status).toBe("ok");
  });

  it("runs fewer reads than the full build, and none of the dropped readers", async () => {
    const row = await rowOf(MINE);
    const all = await statementsOf(() =>
      projectContinuationPacket(row, {
        database: db,
        userId: OWNER,
        ownerDeploys: "own",
      })
    );
    for (const f of Object.values(READERS)) vi.mocked(f).mockClear();
    const lean = await statementsOf(() =>
      readLeanSession(row, { userId: OWNER, database: db })
    );
    expect(calls()).toEqual({
      readSessionMuted: 0,
      assessRerunAvailability: 0,
      readSessionExternalAgent: 0,
      readSessionGates: 1,
      readSessionRoom: 1,
    });
    console.log(
      `packet statements: every section ${all.statements}, lean ${lean.statements} (lean also reads its outcomes)`
    );
    expect(all.statements).toBeGreaterThan(0);
    expect(lean.statements).toBeLessThan(all.statements);
  });
});

describe("brief reads only what it answers", () => {
  it("answers exactly what the packet built from every section projects", async () => {
    const row = await rowOf(MINE);
    const before = projectSessionBrief(
      row,
      await projectContinuationPacket(row, {
        database: db,
        userId: OWNER,
        ownerDeploys: "own",
      })
    );
    const brief = await readSessionBrief(row, { userId: OWNER, database: db });
    expect(sameFences(brief)).toEqual(sameFences(before));
    expect(JSON.stringify(brief)).not.toContain(PACKET_SECTION_NOT_READ);
    expect(brief.handoff.status).toBe("ok");
  });

  it("runs fewer reads than the full build, and none of the dropped readers", async () => {
    const row = await rowOf(MINE);
    const all = await statementsOf(() =>
      projectContinuationPacket(row, {
        database: db,
        userId: OWNER,
        ownerDeploys: "own",
      })
    );
    for (const f of Object.values(READERS)) vi.mocked(f).mockClear();
    const brief = await statementsOf(() =>
      readSessionBrief(row, { userId: OWNER, database: db })
    );
    expect(calls()).toEqual({
      readSessionMuted: 0,
      assessRerunAvailability: 0,
      readSessionExternalAgent: 0,
      readSessionGates: 0,
      readSessionRoom: 1,
    });
    expect(brief.statements).toBeLessThan(all.statements);
  });
});

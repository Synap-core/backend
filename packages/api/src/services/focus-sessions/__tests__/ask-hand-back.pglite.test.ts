/**
 * THE HAND-BACK on an ask (decision 79eb0b7b, D1) — end to end through the
 * REAL doors on PGlite, the twin of `ask-looked-at.pglite.test.ts`.
 *
 * WRITE: the MCP `synap_update_session` handler → `expectedOutputWireSchema`
 * (the ONE ask schema: `did` one line, `show` 1-3 refs, the agent's `title`
 * stripped) → `updateFocusSession` → the ref floor
 * (`findUnreachableOutputRefs`, now covering `ask.show`) → the row.
 * READ: the tRPC `focusSessions.owed` door → `listOwedSlots` → `show` named
 * through the READER's access floor (`looked-at.ts`), like `lookedAt`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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

vi.mock("../needs-you-raised.js", async () => ({
  ...(await import("../../../__tests__/needs-you-inline.js")).needsYouInline(),
}));
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});

const { permSpy } = vi.hoisted(() => ({
  permSpy: vi.fn(
    async (_args: Record<string, unknown>) => ({}) as Record<string, unknown>
  ),
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: permSpy,
  proposedMessageFor: (_t: unknown, fallback: string) => fallback,
}));
vi.mock("../ensure-session-channel.js", () => ({
  ensureSessionChannel: vi.fn(async () => null),
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../block-guidelines.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  guidanceForBlockedSlots: vi.fn(async () => undefined),
}));

vi.mock("../notify-needs-you.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySessionNeedsYou: vi.fn(async () => undefined),
}));
vi.mock("../../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../../middleware/audit-log.js", async () => {
  const { t } = await import("../../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sessionHandlers } from "../../../routers/mcp/handlers/session.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";
import type { Context } from "../../../types/context.js";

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
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = "user-1";
const OTHER = "user-2";
const AGENT = randomUUID();

async function seedSession(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, agent_ids, started_at, updated_at)
     values ($1, $2, 'Vendor pick', 'Pick a vendor', 'active', 'human',
             '[]'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}', now(), now())`,
    [id, USER]
  );
  return id;
}

async function seedEntity(owner: string, title: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, created_at, updated_at)
     values ($1, $2, 'note', $3, now(), now())`,
    [id, owner, title]
  );
  return id;
}

async function seedDocument(owner: string, title: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, title, type, storage_key, mime_type, created_at, updated_at)
     values ($1, $2, $3, 'markdown', $4, 'text/markdown', now(), now())`,
    [id, owner, title, `k/${id}`]
  );
  return id;
}

/** The agent hands back through the MCP door: what it did, what to look at. */
async function handBack(sessionId: string, show: unknown[]) {
  const res = await sessionHandlers.synap_update_session!({
    toolName: "synap_update_session",
    userId: USER,
    agentUserId: AGENT,
    apiKeyScopes: ["mcp.write"],
    args: {
      sessionId,
      expectedOutputs: [
        {
          kind: "decision",
          label: "Readable at 34 px",
          owner: "human",
          blockedReason: "decision",
          why: "Readability at 34 px is a judgement, not a measure.",
          unblocks: "The redraw of the states that do not hold",
          ask: {
            mode: "confirm",
            prompt: "Are the seven states readable at 34 px?",
            yes: { label: "Yes", recommended: true },
            did: "Drew the seven states side by side at 104 and 34 px.",
            show,
          },
        },
      ],
    },
  } as never);
  return JSON.parse((res.content[0] as { text: string }).text) as Record<
    string,
    unknown
  >;
}

const storedAsk = async (sessionId: string) =>
  (
    await q<{
      expected_outputs: Array<{ ask?: { did?: string; show?: unknown[] } }>;
    }>(`select expected_outputs from focus_sessions where id = $1`, [sessionId])
  ).rows[0]!.expected_outputs[0]?.ask;

const owedRead = async (userId: string) =>
  focusSessionsRouter
    .createCaller({ authenticated: true, userId } as unknown as Context)
    .owed({ limit: 50 });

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
  await h.client!.exec(`
    insert into users (id, email, user_type) values
      ('${USER}', 'u1@x.test', 'human'), ('${OTHER}', 'u2@x.test', 'human');
    insert into users (id, email, user_type, created_by_user_id)
      values ('${AGENT}', 'a@x.test', 'agent', '${USER}');
  `);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    "delete from focus_sessions; delete from entities; delete from documents;"
  );
  permSpy.mockClear();
  permSpy.mockImplementation(async () => ({}));
});

describe("an ask carries a hand-back: did + show", () => {
  it("arrives on the owed read, each ref titled by the pod, never by the agent", async () => {
    const sessionId = await seedSession();
    const sheet = await seedEntity(USER, "Contact sheet");
    const page = await seedDocument(USER, "Test page");

    const res = await handBack(sessionId, [
      { kind: "entity", id: sheet, title: "SPOOFED BY THE AGENT" },
      { kind: "document", id: page },
    ]);
    expect(res.error, JSON.stringify(res)).toBeUndefined();

    const stored = await storedAsk(sessionId);
    expect(stored?.did).toBe(
      "Drew the seven states side by side at 104 and 34 px."
    );
    expect(stored?.show).toEqual([
      { kind: "entity", id: sheet },
      { kind: "document", id: page },
    ]);

    const owed = (await owedRead(USER)).filter(
      (s) => s.sessionId === sessionId
    );
    expect(owed).toHaveLength(1);
    expect(owed[0]!.ask?.did).toBe(
      "Drew the seven states side by side at 104 and 34 px."
    );
    expect(owed[0]!.ask?.show).toEqual([
      { kind: "entity", id: sheet, title: "Contact sheet" },
      { kind: "document", id: page, title: "Test page" },
    ]);
  });

  it("a ref the reader can no longer see is dropped on the read", async () => {
    const sessionId = await seedSession();
    const sheet = await seedEntity(USER, "Contact sheet");
    const page = await seedDocument(USER, "Test page");
    await handBack(sessionId, [
      { kind: "entity", id: sheet },
      { kind: "document", id: page },
    ]);
    await q(`update entities set user_id = $1 where id = $2`, [OTHER, sheet]);
    const owed = (await owedRead(USER)).find((s) => s.sessionId === sessionId);
    expect(owed!.ask?.show).toEqual([
      { kind: "document", id: page, title: "Test page" },
    ]);
  });

  it("refuses a ref to show that the agent's principal cannot see, and stores nothing", async () => {
    const sessionId = await seedSession();
    const foreign = await seedEntity(OTHER, "Someone else's picture");
    const res = await handBack(sessionId, [{ kind: "entity", id: foreign }]);
    expect(JSON.stringify(res)).toMatch(/cannot see/);
    expect(JSON.stringify(res)).toMatch(/what to look at/);
    expect(await storedAsk(sessionId)).toBeUndefined();
  });

  it("refuses a fourth ref at the parse (1 to 3, never clipped)", async () => {
    const sessionId = await seedSession();
    const ids = await Promise.all(
      Array.from({ length: 4 }, (_, i) => seedEntity(USER, `E${i}`))
    );
    const res = await handBack(
      sessionId,
      ids.map((id) => ({ kind: "entity", id }))
    );
    expect(String(res.error ?? "")).toMatch(/show/);
    expect(await storedAsk(sessionId)).toBeUndefined();
    const ok = await handBack(
      sessionId,
      ids.slice(0, 3).map((id) => ({ kind: "entity", id }))
    );
    expect(ok.error).toBeUndefined();
    expect((await storedAsk(sessionId))?.show).toHaveLength(3);
  });
});

/**
 * A session's work type through the REAL doors, on PGlite with every
 * @synap/database table (decision 8c4193a7, amending 6b4012f0): a session
 * with no playbook is general work until it declares a code deliverable; the
 * pull request an agent records AFTER the start, through
 * `synap_update_session` `outcomes`, makes `synap_get_session`'s `work` read
 * `code` (the value a computer's worker launches the run with).
 *
 * Real: the MCP handlers `synap_update_session` and `synap_get_session`
 * (detail lean), `updateFocusSession` writing the slot, and the ONE work read
 * (`work-fit.ts`). Stubbed: the governance membrane (granted: its own
 * suite), side-effect events, and the update reply's nudge read.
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
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitSideEffects: async () => undefined };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logRequested: async () => undefined,
}));
vi.mock("../../../services/focus-sessions/session-nudges.js", () => ({
  loadSessionNudges: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

// `update-session` FIRST (as in session-update-outcomes-no-session-id): loaded
// through the handler instead, its later `import()` of permission-check would
// resolve to the ORIGINAL gate.
await import("../../../services/focus-sessions/update-session.js");
const { sessionHandlers } = await import("../handlers/session.js");

const USER = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const asText = (res: unknown) => {
  const block = (res as { content: Array<{ type: string; text: string }> })
    .content[0];
  if (!block || block.type !== "text") throw new Error("expected text");
  return JSON.parse(block.text) as Record<string, unknown>;
};

const workOf = async (sessionId: string) =>
  (
    asText(
      await sessionHandlers.synap_get_session!({
        toolName: "synap_get_session",
        args: { sessionId, detail: "lean" },
        userId: USER,
        apiKeyScopes: ["mcp.read"],
      } as never)
    ).session as { work?: unknown }
  ).work;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

describe("a session's work type through synap_update_session and synap_get_session", () => {
  it("no playbook: general work at start; the pull request recorded after the start makes it code", async () => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, title, goal, status, expected_outputs, criteria, agent_ids, metadata, origin, created_at, updated_at, started_at)
       values ($1, $2, 'Ad-hoc', 'Fix the import', 'active', '[]'::jsonb, '[]'::jsonb, '{}', '{}'::jsonb, 'human', now(), now(), now())`,
      [id, USER]
    );
    expect(await workOf(id)).toBe("work-folder");

    const out = asText(
      await sessionHandlers.synap_update_session!({
        toolName: "synap_update_session",
        args: {
          sessionId: id,
          outcomes: [
            {
              key: "pr-backend-1",
              kind: "pull_request",
              label: "backend#1",
              ref: { url: "https://github.com/Synap-core/backend/pull/1" },
            },
          ],
        },
        userId: USER,
        apiKeyScopes: ["mcp.write", "mcp.read"],
        workspaceAccessible: false,
        caller: {} as never,
        lensCaller: {} as never,
      } as never)
    );
    expect(out.status).toBe("updated");
    expect(await workOf(id)).toBe("code");
  });
});

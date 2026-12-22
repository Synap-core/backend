/**
 * `intelligence.runCommand` opens its thread WITH the pod's default agent, so
 * the prompt it posts starts an AI turn.
 *
 * `sendMessage` treats a THREAD as an AI channel only when `assignedAgentId`
 * (or the legacy `senderAgentId`) is set. The thread used to be inserted with
 * neither: the command's prompt was posted and no AI turn ever started.
 *
 * Real: `runCommand`, the access layer, the channel insert on PGlite.
 * Stubbed: `db`/`getDb` → PGlite; the audit log; read-only guard; the channels
 * router's `sendMessage` (captures what it is called with and the stored
 * thread at that moment, so the test needs no AI stack).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ channelId: string; assignedAgentId: string | null }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("./channels.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    channelsRouter: {
      createCaller: () => ({
        sendMessage: async (input: { channelId: string }) => {
          const { rows } = await h.client!.query<{ a: string | null }>(
            `select assigned_agent_id as a from channels where id = $1`,
            [input.channelId]
          );
          h.sent.push({
            channelId: input.channelId,
            assignedAgentId: rows[0]?.a ?? null,
          });
          return { success: true };
        },
      }),
    },
  };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { intelligenceRouter } from "./intelligence.js";

const ALICE = randomUUID();
const WA = randomUUID();
const K = randomUUID();
const ORCHESTRATOR = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = () =>
  intelligenceRouter.createCaller({
    authenticated: true,
    userId: ALICE,
    workspaceId: WA,
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into workspaces (id, name, owner_id) values ($1,'A',$2)`, [
    WA,
    ALICE,
  ]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [WA, ALICE]
  );
  await q(
    `insert into agents (id, name, agent_slug, active) values ($1,'Synap AI','orchestrator',true)`,
    [ORCHESTRATOR]
  );
  await q(
    `insert into intelligence_commands (id, workspace_id, created_by, title, prompt_template, shared_scope)
     values ($1,$2,$3,'Summary','Summarise the week.','workspace')`,
    [K, WA, ALICE]
  );
});

describe("intelligence.runCommand — the thread it opens can answer", () => {
  it("assigns the default agent to the thread, so sendMessage's AI-channel gate is true for it", async () => {
    const res = await caller().runCommand({ commandId: K });

    const { rows } = await q<{ a: string | null }>(
      `select assigned_agent_id as a from channels where id = $1`,
      [res.threadId]
    );
    expect(rows[0]?.a).toBe(ORCHESTRATOR);
    // The prompt is posted into a thread that already carries its agent.
    expect(h.sent).toEqual([
      { channelId: res.threadId, assignedAgentId: ORCHESTRATOR },
    ]);
  });
});

/**
 * `GET /computers/me/wakes` — what ONE poll costs, every door real (the
 * roster, the handed read, the runners, the work fit), on PGlite with every
 * @synap/database table. The route's behaviour is pinned with those doors
 * stubbed in `computer-wakes.pglite.test.ts`; this file counts the
 * statements a real poll sends (rules/read-performance, review of #1761).
 *
 * Pinned:
 *   - the installed agent templates are read ONCE per poll (the roster's wake
 *     rule, what each agent may be handed and the runners' reopen door all
 *     read them; before the review, each read its own copy);
 *   - the work fit reads no host computer: every agent in the answer runs on
 *     the calling computer, whose metadata the route already holds;
 *   - the answer is still the real one: the agent nothing runs, with the
 *     session handed to it.
 * The statement count is printed, so the PR's before / after numbers come
 * from this test on both trees.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual, getDb: async () => holder.db };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { OpenAPIHono } from "@hono/zod-openapi";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { PULL_LIVE_WINDOW_MS } from "../../../services/agent-presence.js";
import { registerComputerWakesRoutes } from "./computer-wakes.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const DEVBOX = randomUUID();
/** DEVBOX's own key: the waker's poll is made with it. */
const KEY = randomUUID();
/** On DEVBOX; its worker last served it hours ago: nothing runs it. */
const CODEX = randomUUID();
const HANDED = randomUUID();

let client: PGlite;
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) await client.exec(pgliteTableDdl(t));
  holder.db = drizzle(client, { schema });

  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_metadata)
     values ($1, 'd@x.test', 'devbox', 'agent', 'machine', $2, '{"wakesAgents": true}'::jsonb)`,
    [DEVBOX, OWNER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id)
     values ($1, 'c@x.test', 'Codex', 'agent', 'codex', $2, $3)`,
    [CODEX, OWNER, DEVBOX]
  );
  await q(
    `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, created_at)
     values ($1, $2, 'user_pat', $3, true, now())`,
    [KEY, DEVBOX, OWNER]
  );
  await q(
    `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_label, worker_served_at, created_at)
     values ($1, $2, 'hub_inbound', $3, true, $4, 'devbox', $4, now())`,
    [randomUUID(), CODEX, OWNER, ago(PULL_LIVE_WINDOW_MS + 3_600_000)]
  );
  // An installed template whose metadata carries a whole catalog baseline:
  // the bag a poll must not drag through the event loop.
  await q(
    `insert into agent_templates (id, slug, name, harness, aliases, worker, metadata)
     values ($1, 'other-program', 'Other program', 'other-program', '[]'::jsonb, false, $2::jsonb)`,
    [
      randomUUID(),
      JSON.stringify({
        marketSource: {
          packageSlug: "other-program",
          packageVersion: "1.2.3",
          baseline: { body: "x".repeat(10_000) },
        },
      }),
    ]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status, origin, agent_ids, expected_outputs, metadata, started_at, created_at, updated_at)
     values ($1, $2, 'Fix the build', 'Fix it', 'active', 'user', array[$3]::text[], '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
    [HANDED, OWNER, CODEX]
  );
  // A run of it ended: the runners' read draws its reopen door.
  await q(
    `insert into session_runners (session_id, client_key, user_id, agent_user_id, api_key_id, harness, conversation_id, process_key, state, state_since, state_reported_at, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, $5, 'codex', 'conv-1', '', 'ended', now() - interval '1 hour', now() - interval '1 hour', now() - interval '2 hours', now() - interval '1 hour')`,
    [
      HANDED,
      `key:${randomUUID()}|conv:codex:conv-1`,
      OWNER,
      CODEX,
      randomUUID(),
    ]
  );
});

function poll() {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("agentUserId", DEVBOX);
    c.set("apiKeyId", KEY);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerComputerWakesRoutes(app as unknown as HubHono);
  return app.request("/computers/me/wakes", {
    headers: { "x-synap-runner": `synap-waker/${CLI_MIN_VERSION}` },
  });
}

describe("GET /computers/me/wakes — what one poll reads", () => {
  it("reads the templates once and no host computer; the answer is the real one", async () => {
    const original = client.query.bind(client);
    const sqls: string[] = [];
    client.query = ((...args: Parameters<typeof original>) => {
      sqls.push(String(args[0]));
      return original(...args);
    }) as typeof client.query;
    let res: Response;
    try {
      res = await poll();
    } finally {
      client.query = original;
    }
    const templateReads = sqls.filter((x) => /from "agent_templates"/.test(x));
    console.info(
      `[wakes poll cost] ${sqls.length} statements; agent_templates reads ${templateReads.length}`
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      agents: Array<{
        agentUserId: string;
        sessions: Array<{ id: string; running: boolean }>;
      }>;
    };
    expect(body.agents).toEqual([
      expect.objectContaining({
        agentUserId: CODEX,
        // `handedAt` is the session's start (now() in the fixture); nothing
        // came in for the agent since (`signalAt`, finding f426e7ef).
        sessions: [
          {
            id: HANDED,
            running: false,
            handedAt: expect.any(String),
            signalAt: null,
          },
        ],
      }),
    ]);
    expect(templateReads).toHaveLength(1);
    // The work fit's host read selects `takes` from users by id: the
    // calling computer is already in hand, so it never runs.
    expect(sqls.filter((x) => /'takes'/.test(x))).toEqual([]);
  });
});

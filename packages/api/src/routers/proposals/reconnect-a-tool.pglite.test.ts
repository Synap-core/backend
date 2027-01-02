/**
 * A tool connected again through an agent, start to end: the agent of a person
 * who may write asks for a new address, the request waits, the person approves
 * it, and the tool is theirs at a new address.
 *
 * Real: the tables, the gate, the tools router, the approve door, the review
 * ladder, the executor, and the route that receives. Stood in for: the event
 * log, the audit log and the presence proof.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { runWithActingAgent } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { capabilityContainersRouter } from "../capability-containers.js";
import { proposalsRouter } from "../proposals.js";
import { toolsRouter } from "../tools.js";
import {
  registerInboundWebhookHandlers,
  webhooksInboundRouter,
} from "../webhooks-inbound.js";

// Ada connected the tool and left. Bea edits in the space and has an agent.
const [ADA, BEA, AGENT, OWNER] = Array.from({ length: 4 }, () =>
  randomUUID()
) as [string, string, string, string];
const [SPACE, TOOL, CAPABILITY] = Array.from({ length: 3 }, () =>
  randomUUID()
) as [string, string, string];
const OLD = "old-address";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  process.env.PUBLIC_URL = "https://pod.example.test";
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // What a stored delivery conflicts on, as its migration declares it.
  const index = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../database/migrations/0500_inbound_deliveries_source.sql"
    ),
    "utf8"
  ).match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"[\s\S]*?;/
  );
  await h.client!.exec(index![0]);
  for (const [id, name, type, of] of [
    [ADA, "Ada", "human", null],
    [BEA, "Bea", "human", null],
    [OWNER, "Cy", "human", null],
    [AGENT, "Bea's agent", "agent", BEA],
  ])
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $2, $3, $4, $5)`,
      [id, `${id}@x.test`, name, type, of]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [BEA, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), SPACE, user, role]
    );
  await q(
    `insert into tools (id, created_by, workspace_id, name, kind, metadata) values ($1, $2, $3, 'postiz', 'api', $4::jsonb)`,
    [TOOL, ADA, SPACE, JSON.stringify({ postiz: { webhook: { token: OLD } } })]
  );
  await q(
    `insert into capabilities (id, created_by, workspace_id, name) values ($1, $2, $3, 'Postiz')`,
    [CAPABILITY, ADA, SPACE]
  );
  await q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values ($1, $2, 'tool', $3, 'capability', $4, 'member_of')`,
    [randomUUID(), ADA, TOOL, CAPABILITY]
  );
  registerInboundWebhookHandlers();
}, 120_000);

const ctx = async () =>
  ({
    db: await h.init(),
    authenticated: true,
    userId: BEA,
    workspaceId: SPACE,
  }) as never;
const tool = async () =>
  (
    await q<{ created_by: string; token: string }>(
      `select created_by, metadata #>> '{postiz,webhook,token}' as token from tools where id = $1`,
      [TOOL]
    )
  )[0]!;
/** What the tool's page says of its webhook. */
const page = async () =>
  (
    await capabilityContainersRouter
      .createCaller(await ctx())
      .get({ id: CAPABILITY })
  ).webhook;
const deliver = (token: string) =>
  webhooksInboundRouter.request(`/postiz/${token}`, {
    method: "POST",
    body: JSON.stringify([{ id: "post-1", state: "PUBLISHED" }]),
  });

describe("a person's agent reconnects a tool", () => {
  it("asks, the person approves, and the tool is theirs at a new address", async () => {
    expect(await page()).toMatchObject({ connectedBy: "Ada", held: "away" });

    const caller = toolsRouter.createCaller(await ctx());
    const asked = await runWithActingAgent(AGENT, () =>
      caller.provisionWebhook({ id: TOOL, rotate: true })
    );
    expect(asked).toMatchObject({ status: "proposed" });
    const { proposalId } = asked as { proposalId: string };
    expect(await tool()).toEqual({ created_by: ADA, token: OLD });
    expect(
      await q(
        `select target_type, proposal_type, target_id from proposals where id = $1`,
        [proposalId]
      )
    ).toEqual([
      {
        target_type: "tool",
        proposal_type: "provisionWebhook",
        target_id: TOOL,
      },
    ]);

    await proposalsRouter.createCaller(await ctx()).approve({ proposalId });
    expect(
      await q(`select status from proposals where id = $1`, [proposalId])
    ).toEqual([{ status: "approved" }]);
    const now = await tool();
    expect(now.created_by).toBe(BEA);
    expect(now.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The request never keeps the address.
    expect(JSON.stringify(await q(`select * from proposals`))).not.toContain(
      now.token
    );

    expect(await page()).toBeNull();
    expect((await deliver(OLD)).status).toBe(404);
    expect((await deliver(now.token)).status).toBe(200);
    // It is Bea's now, and its act ran: it looked for the post among hers.
    expect(
      await q(`select user_id, last_error from inbound_deliveries`)
    ).toEqual([
      {
        user_id: BEA,
        last_error: "1 published post(s) match no post in the pod",
      },
    ]);
  });
});

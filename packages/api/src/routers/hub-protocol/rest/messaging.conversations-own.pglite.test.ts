/**
 * GET /messaging/conversations?entityId= — the conversations with a record are
 * the caller's OWN (founder decision eff3f76e, 2026-12-26): reading the record
 * opens none of them.
 *
 * Through the REAL route on PGlite; the connector is a spy that records which
 * account each live read runs as. Rows hold:
 *   - its owner and its roster get the conversation; reading the record gives
 *     nobody else any;
 *   - the provider is read as the caller's own account only.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The account of each live read the route asked the connector for. */
  readAs: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../connectors/index.js", () => ({
  getMessagingConnector: async () => ({
    getConversations: async (accountId: string) => {
      h.readAs.push(accountId);
      return {
        items: [
          {
            externalThreadId: "thread-lea",
            provider: "linkedin",
            participantName: "Lea Lead",
            participantExternalId: "ACoAAA",
            lastMessageAt: "2026-12-01T10:00:00.000Z",
            lastMessagePreview: `live, as ${accountId}`,
            unread: false,
          },
        ],
      };
    },
  }),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerMessagingRoutes } from "./messaging.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = "owner-mc";
const MATE = "mate-mc"; // a member of the space, reads the record
const WATCHER = "watcher-mc"; // on the conversation's roster, no account
const WS = randomUUID();
const PERSON = randomUUID();
const CHANNEL = randomUUID();
const OWNER_ACCOUNT = "acc-owner";
const MATE_ACCOUNT = "acc-mate";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function conversationsFor(userId: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerMessagingRoutes(app);
  const res = await app.request(`/messaging/conversations?entityId=${PERSON}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    conversations: Array<{ channelId: string; lastMessagePreview: string }>;
  };
  return body.conversations;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [OWNER, MATE, WATCHER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@x`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), u]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), WS, u]
    );
  }
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'CRM', '{}'::jsonb)`,
    [WS, OWNER]
  );
  // A record OF the space: every member reads it.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
     values ($1, $2, $3, 'person', 'Lea Lead', '{}'::jsonb, '{}'::jsonb)`,
    [PERSON, OWNER, WS]
  );
  for (const [user, account] of [
    [OWNER, OWNER_ACCOUNT],
    [MATE, MATE_ACCOUNT],
  ])
    await q(
      `insert into messaging_accounts (id, user_id, provider, external_id, status) values ($1, $2, 'linkedin', $3, 'connected')`,
      [randomUUID(), user, account]
    );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, context_object_type, context_object_id,
       external_id, external_channel_id, external_source, metadata)
     values ($1, $2, $3, 'external', 'active', 'entity', $4, 'thread-lea', 'thread-lea', 'linkedin', $5::jsonb)`,
    [
      CHANNEL,
      OWNER,
      WS,
      PERSON,
      JSON.stringify({
        accountId: OWNER_ACCOUNT,
        lastMessagePreview: "stored preview",
      }),
    ]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
    [randomUUID(), CHANNEL, WATCHER]
  );
});

beforeEach(() => {
  h.readAs.length = 0;
});

describe("GET /messaging/conversations?entityId=", () => {
  it("its owner gets the conversation, read live as their account", async () => {
    expect(await conversationsFor(OWNER)).toMatchObject([
      { channelId: CHANNEL, lastMessagePreview: `live, as ${OWNER_ACCOUNT}` },
    ]);
    expect(h.readAs).toEqual([OWNER_ACCOUNT]);
  });

  it("a colleague who reads the record gets none, and no account is read", async () => {
    expect(await conversationsFor(MATE)).toEqual([]);
    expect(h.readAs).toEqual([]);
  });

  it("somebody on its roster gets what the pod stored, never a read as the owner", async () => {
    expect(await conversationsFor(WATCHER)).toMatchObject([
      { channelId: CHANNEL, lastMessagePreview: "stored preview" },
    ]);
    expect(h.readAs).toEqual([]);
  });
});

/**
 * The outgoing queue is served to, and acknowledged by, a key whose person is a
 * pod admin. Who manages a space serves that space's rows, and none in no
 * space. Any other key gets one refusal. The real routes, on PGlite.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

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

// The queue is written inside the database package, with its own client.
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { DiscordConnector } from "../../../connectors/DiscordConnector.js";
import { ProtonConnector } from "../../../connectors/ProtonConnector.js";
import { registerChannelEgressRoutes } from "./channel-egress.js";
import type { HubHono, HubVariables } from "./_shared.js";

const POD_ADMIN = randomUUID();
const BRIDGE_AGENT = randomUUID();
const MEMBER_AGENT = randomUUID();
const MANAGER = randomUUID(); // admin of SPACE
const NAMED = randomUUID(); // owns SPACE by name, with no seat
const MEMBER = randomUUID(); // editor of SPACE, no more
const POD = randomUUID();
const SPACE = randomUUID();
const OTHER = randomUUID();
const ROW = { space: randomUUID(), other: randomUUID(), none: randomUUID() };
type Row = keyof typeof ROW;
const ROWS = Object.keys(ROW) as Row[];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

type Key = { userId: string; agentUserId?: string; boundTo?: string };
function ask(key: Key, path: string, body?: unknown) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", key.userId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    if (key.agentUserId) c.set("agentUserId", key.agentUserId);
    if (key.boundTo) c.set("keyWorkspaceId", key.boundTo);
    await next();
  });
  registerChannelEgressRoutes(app);
  return app.request(path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}
/** The rows the key is served, by name; or its refusal. */
async function served(key: Key): Promise<Row[] | number> {
  const res = await ask(key, "/channel-egress/pending?externalSource=proton");
  if (res.status !== 200) return res.status;
  const { items } = (await res.json()) as { items: Array<{ id: string }> };
  const ids = items.map((item) => item.id);
  return ROWS.filter((name) => ids.includes(ROW[name]));
}
const ackId = async (key: Key, id: string) =>
  (await ask(key, `/channel-egress/${id}/ack`, { status: "delivered" })).status;
const ack = (key: Key, row: Row) => ackId(key, ROW[row]);
const delivered = async () =>
  (
    await q<{ id: string }>(
      `select id from channel_egress where status = 'delivered'`
    )
  ).map((row) => row.id);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [POD_ADMIN, MANAGER, NAMED, MEMBER])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id)
     values ($1, 'bridge@example.test', 'agent', $2), ($3, 'helper@example.test', 'agent', $4)`,
    [BRIDGE_AGENT, POD_ADMIN, MEMBER_AGENT, MEMBER]
  );
  for (const [id, owner, slug] of [
    [POD, POD_ADMIN, "pod-admin"],
    [SPACE, NAMED, null],
    [OTHER, POD_ADMIN, null],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'S', $2, $3, '{}'::jsonb)`,
      [id, owner, slug]
    );
  for (const [space, user, role] of [
    [POD, POD_ADMIN, "owner"],
    [SPACE, MANAGER, "admin"],
    [SPACE, MEMBER, "editor"],
    [OTHER, MANAGER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), space, user, role]
    );
}, 120_000);

beforeEach(async () => {
  await q(`delete from channel_egress`);
  for (const [id, space] of [
    [ROW.space, SPACE],
    [ROW.other, OTHER],
    [ROW.none, null],
  ])
    await q(
      `insert into channel_egress (id, external_source, external_id, kind, payload, status, attempts, workspace_id, created_at)
       values ($1, 'proton', 'x', 'post_message', '{"content":"private"}'::jsonb, 'pending', 0, $2, now())`,
      [id, space]
    );
});

const POD_ADMIN_KEYS: Array<[string, Key]> = [
  ["a pod admin's key", { userId: POD_ADMIN }],
  [
    "the bridge's agent key, whose person is a pod admin",
    { userId: POD_ADMIN, agentUserId: BRIDGE_AGENT },
  ],
  [
    "a key the agent of a pod admin holds itself",
    { userId: BRIDGE_AGENT, agentUserId: BRIDGE_AGENT },
  ],
];
describe.each(POD_ADMIN_KEYS)("%s", (_who, key) => {
  it("is served every row, and acknowledges them", async () => {
    expect(await served(key)).toEqual(ROWS);
    for (const row of ROWS) expect(await ack(key, row)).toBe(200);
    expect(await delivered()).toHaveLength(3);
  });
});

it("a pod admin's key bound to a space serves that space and the rows in none", async () => {
  const key = { userId: POD_ADMIN, boundTo: SPACE };
  expect(await served(key)).toEqual(["space", "none"]);
  expect(await ack(key, "other")).toBe(404);
});

describe.each([
  ["an admin of a space", MANAGER],
  ["the person a space is named after", NAMED],
])("%s", (_who, userId) => {
  it("is served that space's rows, and acknowledges those only", async () => {
    expect(await served({ userId })).toEqual(["space"]);
    expect(await ack({ userId }, "other")).toBe(404);
    expect(await ack({ userId }, "none")).toBe(404);
    expect(await ack({ userId }, "space")).toBe(200);
    expect(await delivered()).toEqual([ROW.space]);
  });

  it("with a key bound to another space, serves nothing", async () => {
    expect(await served({ userId, boundTo: OTHER })).toEqual([]);
    expect(await ack({ userId, boundTo: OTHER }, "other")).toBe(404);
  });
});

const REFUSED_KEYS: Array<[string, Key]> = [
  ["a member's key", { userId: MEMBER }],
  ["a member's key bound to their space", { userId: MEMBER, boundTo: SPACE }],
  [
    "a key the agent of a member holds itself",
    { userId: MEMBER_AGENT, agentUserId: MEMBER_AGENT },
  ],
  ["a key of no person of the pod", { userId: "system" }],
];
describe.each(REFUSED_KEYS)("%s", (_who, key) => {
  it("is refused, whatever the row, and changes nothing", async () => {
    expect(await served(key)).toBe(403);
    const refusal = await ask(
      key,
      "/channel-egress/pending?externalSource=proton"
    );
    expect(await refusal.json()).toEqual({
      error: expect.stringContaining("use the key of a pod admin"),
    });
    for (const row of ROWS) expect(await ack(key, row)).toBe(403);
    expect(await ackId(key, randomUUID())).toBe(403);
    expect(await delivered()).toEqual([]);
  });
});

describe.each([
  ["discord", () => new DiscordConnector()],
  ["proton", () => new ProtonConnector()],
] as const)("a message sent on %s", (source, connector) => {
  const thread = (space: string | null) =>
    `${source}-${space ?? "none"}@example.test`;
  beforeAll(async () => {
    for (const space of [SPACE, null])
      await q(
        `insert into channels (id, user_id, workspace_id, channel_type, status, external_source, external_id, metadata)
         values ($1, $2, $3, 'external', 'active', $4, $5, '{}'::jsonb)`,
        [randomUUID(), POD_ADMIN, space, source, thread(space)]
      );
  });
  /** How many of the messages just sent this key is served. */
  const waitingFor = async (key: Key) => {
    const res = await ask(
      key,
      `/channel-egress/pending?externalSource=${source}`
    );
    const { items } = (await res.json()) as {
      items: Array<{ externalId: string }>;
    };
    return items.filter((item) => item.externalId.startsWith(source)).length;
  };

  it("in a space's conversation, reaches the bridge of who manages the space", async () => {
    await connector().sendMessage("", thread(SPACE), "Hello");
    expect(await waitingFor({ userId: MANAGER })).toBe(1);
    expect(await waitingFor({ userId: POD_ADMIN })).toBe(1);
    expect(await waitingFor({ userId: POD_ADMIN, boundTo: SPACE })).toBe(1);
    expect(await waitingFor({ userId: POD_ADMIN, boundTo: OTHER })).toBe(0);
  });

  it("in a conversation of no space, reaches a pod admin's bridge only", async () => {
    await connector().sendMessage("", thread(null), "Hello");
    expect(await waitingFor({ userId: MANAGER })).toBe(0);
    expect(await waitingFor({ userId: POD_ADMIN })).toBe(1);
  });
});

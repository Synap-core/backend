/**
 * `POST /channels` as the Discord and Telegram bridges call it, and the card of
 * a channel, on the real routes over PGlite tables: the first link, the same
 * message again, a move by its owner, a thread in a room. And who may not: every
 * refusal is one sentence, and changes nothing.
 */
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
// The role of a channel is written inside the database package, with its own client.
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerChannelsRoutes } from "./channels.js";
import type { HubHono, HubVariables } from "./_shared.js";

const BRIDGE = "person-of-the-bridge-key";
const OTHER = "somebody-else";
const CRM = randomUUID();
const OPS = randomUUID();
const LOOKS = randomUUID(); // the bridge's person may only view here
const THEIRS = randomUUID(); // only the other one is in it
const CLIENT = randomUUID();
const HIDDEN = randomUUID();
const REFUSED = {
  error: "This channel cannot be linked here with your access.",
};
const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

function app(userId: string, boundTo?: string) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", userId);
    if (boundTo) {
      c.set("keyType", "service");
      c.set("keyWorkspaceId", boundTo);
    }
    await next();
  });
  registerChannelsRoutes(hub);
  return hub;
}
async function link(
  body: Record<string, unknown>,
  userId = BRIDGE,
  boundTo?: string
) {
  const res = await app(userId, boundTo).request("/channels", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      externalSource: "discord",
      externalChannelId: "1100",
      workspaceId: CRM,
      ...body,
    }),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const card = async (id: string, userId = BRIDGE) =>
  (await app(userId).request(`/channels/${id}/context-card`)).json() as any;
const channelsNow = () =>
  q(
    `select id, user_id, workspace_id, context_object_id, parent_channel_id, branch_purpose, metadata from channels order by external_id`
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The index the real table has: the door's insert names it.
  await h.client!.exec(
    `create unique index channels_ext_uniq on channels (external_source, external_id) where external_id is not null`
  );
}, 120_000);
beforeEach(async () => {
  await h.client!.exec(
    `delete from channels; delete from automations; delete from playbooks; delete from entities; delete from workspace_members; delete from workspaces; delete from users;`
  );
  for (const id of [BRIDGE, OTHER])
    await q(
      `insert into users (id, email, name, user_type) values ($1,$1,$1,'human')`,
      [id]
    );
  for (const id of [CRM, OPS, LOOKS, THEIRS])
    await q(`insert into workspaces (id, name, owner_id) values ($1,'S',$2)`, [
      id,
      OTHER,
    ]);
  for (const [space, user, role] of [
    [CRM, BRIDGE, "editor"],
    [OPS, BRIDGE, "owner"],
    [LOOKS, BRIDGE, "viewer"],
    [CRM, OTHER, "owner"],
    [THEIRS, OTHER, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, user, role]
    );
  for (const [id, title, space, user] of [
    [CLIENT, "Brume Studio", CRM, OTHER],
    [HIDDEN, "Secret client", THEIRS, OTHER],
  ])
    await q(
      `insert into entities (id, title, type, workspace_id, user_id, properties) values ($1,$2,'project',$3,$4,'{}')`,
      [id, title, space, user]
    );
});

describe("as the bridges call it", () => {
  const first = () =>
    link({
      title: "#brume",
      contextObjectId: CLIENT,
      contextObjectType: "entity",
      metadata: { guildId: "77" },
    });

  it("the first link, then the same channel again: one channel, still linked", async () => {
    const made = await first();
    expect(made).toMatchObject({
      status: 200,
      body: { created: true, linked: true },
    });
    const again = await link({ metadata: { mirrors: ["telegram"] } });
    expect(again).toMatchObject({
      status: 200,
      body: { channelId: made.body.channelId, linked: true },
    });
    const all = await channelsNow();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      user_id: BRIDGE,
      workspace_id: CRM,
      context_object_id: CLIENT,
      metadata: { guildId: "77", mirrors: ["telegram"] },
    });
    expect((await card(made.body.channelId)).linkedEntity).toMatchObject({
      title: "Brume Studio",
    });
  });

  it("its owner links it again to another space", async () => {
    await first();
    expect((await link({ workspaceId: OPS, relink: true })).status).toBe(200);
    expect((await channelsNow())[0]).toMatchObject({ workspace_id: OPS });
  });

  it("with a service key bound to the space: linked there, and nowhere else", async () => {
    expect((await link({}, BRIDGE, CRM)).status).toBe(200);
    expect(
      (await link({ workspaceId: OPS, relink: true }, BRIDGE, CRM)).status
    ).toBe(403);
    expect(await channelsNow()).toMatchObject([{ workspace_id: CRM }]);
  });

  it("a client that still waits for its approval is linked by its id", async () => {
    const waiting = randomUUID();
    expect(
      await link({ contextObjectId: waiting, contextObjectType: "entity" })
    ).toMatchObject({ status: 200, body: { linked: true } });
  });

  it("a thread in a room keeps its parent and its role", async () => {
    const room = await first();
    const thread = await link({
      externalChannelId: "2200",
      parentChannelId: room.body.channelId,
      branchPurpose: "team",
    });
    expect(thread.status).toBe(200);
    expect((await channelsNow())[1]).toMatchObject({
      parent_channel_id: room.body.channelId,
      branch_purpose: "team",
    });
  });
});

describe("refused in one sentence, and nothing changed", () => {
  const refused = async (body: Record<string, unknown>, userId = BRIDGE) => {
    const before = await channelsNow();
    expect(await link(body, userId)).toEqual({ status: 403, body: REFUSED });
    expect(await channelsNow()).toEqual(before);
  };

  it.each([false, true])(
    "somebody else's channel, relink %s",
    async (relink) => {
      expect((await link({}, OTHER)).status).toBe(200);
      await refused({ relink, metadata: { mine: true } });
      await refused({ relink, workspaceId: OPS });
    }
  );

  it("a space they may only view, for a new channel and for their own", async () => {
    await refused({ workspaceId: LOOKS });
    await link({});
    await refused({ workspaceId: LOOKS, relink: true });
  });

  it("their own channel, in a space they may no longer write in", async () => {
    await link({});
    await q(
      `update workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2`,
      [CRM, BRIDGE]
    );
    await refused({ workspaceId: OPS, relink: true });
  });

  it("an item they cannot read, and a room they cannot see", async () => {
    await refused({ contextObjectId: HIDDEN, contextObjectType: "entity" });
    const theirs = await link(
      { externalChannelId: "3300", workspaceId: THEIRS },
      OTHER
    );
    await refused({ parentChannelId: theirs.body.channelId });
    await refused({ parentChannelId: "not-an-id" });
  });
});

it("the card of a channel says nothing of an item its reader cannot read", async () => {
  const { body } = await link({});
  await q(
    `update channels set context_object_type = 'entity', context_object_id = $2 where id = $1`,
    [body.channelId, HIDDEN]
  );
  const seen = await card(body.channelId);
  expect(seen.channel.id).toBe(body.channelId);
  expect(seen.linkedEntity).toBeNull();
  expect(JSON.stringify(seen)).not.toContain("Secret client");
});

it("nor names an automation or a playbook of a space its reader is not in", async () => {
  const { body } = await link({});
  for (const [space, name] of [
    [CRM, "of the space"],
    [THEIRS, "of another space"],
  ]) {
    await q(
      `insert into automations (id, name, created_by, workspace_id, trigger_type, trigger_config, status) values ($1,$2,$3,$4,'event',$5::jsonb,'active')`,
      [
        randomUUID(),
        `Automation ${name}`,
        OTHER,
        space,
        JSON.stringify({ channelId: body.channelId }),
      ]
    );
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status) values ($1,$2,$3,$4,'active')`,
      [randomUUID(), `Playbook ${name}`, OTHER, space]
    );
  }
  const names = async () => {
    const seen = await card(body.channelId);
    return [...seen.automations, ...seen.playbooks].map(
      (x: { name: string }) => x.name
    );
  };
  expect(await names()).toEqual([
    "Automation of the space",
    "Playbook of the space",
  ]);
  // Their personal channel: in no space, so nothing narrows it but the reader.
  await q(`update channels set workspace_id = null where id = $1`, [
    body.channelId,
  ]);
  expect(JSON.stringify(await names())).not.toContain("another space");
});

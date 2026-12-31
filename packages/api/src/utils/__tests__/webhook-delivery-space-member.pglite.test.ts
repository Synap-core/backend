/**
 * What a space's webhook sends to the member who set it up, whatever their
 * role: what they may read themselves, and nothing else. Both producers run on
 * PGlite with the REAL read rules of records and channels; pg-boss is a
 * recorder, so what is enqueued is what leaves.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ subscriptionId?: string }>,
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
const boss = {
  send: async (_q: string, data: { subscriptionId?: string }) => {
    h.sent.push(data);
    return "job";
  },
};
vi.mock("@synap/events", () => ({ getBoss: () => boss }));

import { handleWebhookDelivery } from "@synap/jobs/workers/webhook-worker.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { deliverWebhooksForEvent } from "../webhook-delivery.js";

const OWNER = randomUUID();
const VIEWER = randomUUID();
const LEFT = randomUUID(); // was a member, is not any more
const SPACE = randomUUID();
const OTHER = randomUUID(); // the owner's other space
const RECORD = randomUUID();
const ELSEWHERE = randomUUID();
const ROOM = randomUUID(); // a session's room, the viewer is not on its list
const HOOK = {
  viewer: randomUUID(),
  left: randomUUID(),
  owner: randomUUID(),
  podAdmin: randomUUID(),
};
const EVENT = "entity.update.completed";
const NAME = Object.fromEntries(
  Object.entries(HOOK).map(([name, id]) => [id, name])
);
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const reached = () => h.sent.map((d) => NAME[d.subscriptionId!]).sort();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, VIEWER, LEFT])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  for (const id of [SPACE, OTHER])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [id, id.slice(0, 6), OWNER]
    );
  for (const [space, user, role] of [
    [SPACE, OWNER, "owner"],
    [OTHER, OWNER, "owner"],
    [SPACE, VIEWER, "viewer"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, user, role]
    );
  for (const [id, space] of [
    [RECORD, SPACE],
    [ELSEWHERE, OTHER],
  ])
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data) values ($1,$2,$3,'note','n','{}'::jsonb,'{}'::jsonb)`,
      [id, OWNER, space]
    );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title, context_object_type, context_object_id, ai_reaction_mode)
     values ($1,$2,$3,'group','workspace','active','room','focus_session',$4,'when_confident')`,
    [ROOM, OWNER, SPACE, randomUUID()]
  );
  await q(
    `insert into channel_members (channel_id, member_id, member_kind, role) values ($1,$2,'human','member')`,
    [ROOM, OWNER]
  );
  for (const [id, user] of [
    [HOOK.viewer, VIEWER],
    [HOOK.left, LEFT],
    [HOOK.owner, OWNER],
    // As `adminCreateForWorkspace` writes it.
    [HOOK.podAdmin, "pod-admin"],
  ])
    await q(
      `insert into webhook_subscriptions (id, user_id, workspace_id, direction, name, url, event_types, secret, active, retry_config)
       values ($1,$2,$3,'outbound','s','https://hook.example/x',$4,'sec',true,'{"maxRetries":0}'::jsonb)`,
      [id, user, SPACE, `{${EVENT},chat:message}`]
    );
});
beforeEach(() => {
  h.sent.length = 0;
});

/** The domain-event reactor's job: something `who` did in the space. */
const did = (who: string) =>
  handleWebhookDelivery(
    {
      id: randomUUID(),
      name: "webhook-delivery",
      expireInSeconds: 60,
      data: {
        eventType: EVENT,
        subjectId: RECORD,
        userId: who,
        workspaceId: SPACE,
        data: {},
      },
    } as never,
    boss as never
  );

describe("what leaves through a space's webhook, by who set it up", () => {
  it("a record of the space changes: to every member who may read it", async () => {
    await deliverWebhooksForEvent(
      EVENT,
      {},
      { kind: "entity", entityId: RECORD }
    );
    expect(reached()).toEqual(["owner", "viewer"]);
  });

  it("a record of another space changes: to nobody here", async () => {
    await deliverWebhooksForEvent(
      EVENT,
      {},
      { kind: "entity", entityId: ELSEWHERE }
    );
    expect(reached()).toEqual([]);
  });

  it("a message in a session's room: not to a member who is not in it", async () => {
    await deliverWebhooksForEvent(
      "chat:message",
      {},
      { kind: "channel", channelId: ROOM, trusted: true, actorUserId: OWNER }
    );
    expect(reached()).toEqual(["owner"]);
  });

  it("what a person did in the space: to that person's own webhook alone", async () => {
    await did(OWNER);
    expect(reached()).toEqual(["owner"]);
    h.sent.length = 0;
    await did(VIEWER);
    expect(reached()).toEqual(["viewer"]);
  });
});

/**
 * POST /threads with an outside id another conversation already holds: the
 * thread is answered only to someone who may read it. Real route, real read
 * floor, on PGlite with the partial unique index the collision comes from.
 *
 * Does NOT cover: the fast path (the caller's own row), owner-filtered in the
 * query itself.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const h = vi.hoisted(() => ({ db: undefined as unknown as object }));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: new Proxy({}, { get: (_t, p) => Reflect.get(h.db, p) }),
}));

const { registerThreadsRoutes } = await import("./threads.js");

const ME = randomUUID();
const OTHER = randomUUID();
const WS = randomUUID();
let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  await client.exec(
    `create unique index channels_external_source_id_unique on channels (external_source, external_id) where external_id is not null`
  );
  h.db = drizzle(client, { schema }) as unknown as object;
  await client.query(`insert into users (id) values ($1), ($2)`, [ME, OTHER]);
  await client.query(
    `insert into pod_members (id, user_id) values (gen_random_uuid(), $1), (gen_random_uuid(), $2)`,
    [ME, OTHER]
  );
  await client.query(
    `insert into workspaces (id, owner_id, name) values ($1, $2, 'Shared')`,
    [WS, OTHER]
  );
  await client.query(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'editor')`,
    [WS, ME]
  );
});

async function theirs(channelType: string, externalId: string) {
  const id = randomUUID();
  await client.query(
    `insert into channels (id, user_id, workspace_id, channel_type, title, external_source, external_id)
     values ($1, $2, $3, $4, 'Their title', 'open-webui', $5)`,
    [id, OTHER, WS, channelType, externalId]
  );
  return id;
}

function create(
  externalId: string,
  externalSource = "open-webui",
  userId = ME
) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    const vars = {
      userId,
      scopes: ["hub-protocol.write"],
      apiKeyId: "key-1",
      keyType: "hub_inbound",
    };
    for (const [k, v] of Object.entries(vars)) c.set(k as never, v as never);
    await next();
  });
  registerThreadsRoutes(app as never);
  return app.request("/threads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      userId,
      workspaceId: WS,
      externalSource,
      externalId,
    }),
  });
}

describe("POST /threads on an outside id already held", () => {
  it("names nothing of a conversation the caller may not read", async () => {
    const id = await theirs("personal", "chat-private");
    const res = await create("chat-private");
    const body = await res.text();
    expect(res.status).toBe(403);
    expect(body).not.toContain(id);
    expect(body).not.toContain("Their title");
  });

  it("answers the existing thread to someone who may read it", async () => {
    const id = await theirs("group", "chat-shared");
    const res = await create("chat-shared");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, reused: true });
  });
});

describe("POST /threads on a key of the pod's mailbox", () => {
  const KEY = "client@example.com";
  const kept = async () =>
    (
      await client.query(
        `select user_id from channels where external_id = $1`,
        [KEY]
      )
    ).rows;

  it("a member holds none; a pod admin does", async () => {
    const POD = randomUUID();
    await client.query(
      `insert into workspaces (id, owner_id, name, system_slug) values ($1, $2, 'Pod', 'pod-admin')`,
      [POD, OTHER]
    );
    for (const space of [POD, WS])
      await client.query(
        `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
        [space, OTHER]
      );
    expect((await create(KEY, "proton")).status).toBe(403);
    expect(await kept()).toEqual([]);
    expect((await create(KEY, "proton", OTHER)).status).toBe(200);
    expect(await kept()).toEqual([{ user_id: OTHER }]);
  });

  it("a member holds a key of another service", async () => {
    expect((await create("chat-mine")).status).toBe(200);
  });
});

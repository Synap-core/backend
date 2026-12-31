/**
 * Identity resolve answers what the person may read. Both doors (Hub REST
 * `POST /identity/resolve`, MCP `synap_resolve_identity`), the real resolver
 * and read floor on PGlite: a signal held by a record the person may not read
 * answers, field by field, what a signal nobody holds answers.
 *
 * Does NOT cover: response time; the create, capture and upsert doors.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const h = vi.hoisted(() => ({ db: undefined as unknown as object }));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: new Proxy({}, { get: (_t, p) => Reflect.get(h.db, p) }),
}));

// The entity read floor, as the api registers it.
await import("./object-room-floors.js");
const { registerIdentityRoutes } =
  await import("../routers/hub-protocol/rest/identity.js");
const { entityHandlers } = await import("../routers/mcp/handlers/entity.js");
const { resolveIdentity } = await import("@synap/database");

const ME = randomUUID();
const OTHER = randomUUID();
let client: PGlite;
let mine: string;
let theirs: string;

async function person(
  owner: string,
  title: string,
  signals: [string, string][]
) {
  const id = randomUUID();
  await client.query(
    `insert into entities (id, user_id, type, title, created_at) values ($1, $2, 'person', $3, now())`,
    [id, owner, title]
  );
  for (const [type, value] of signals) {
    await client.query(
      `insert into entity_identity_signals (id, entity_id, signal_type, signal_value) values (gen_random_uuid(), $1, $2, $3)`,
      [id, type, value]
    );
  }
  return id;
}

beforeAll(async () => {
  client = new PGlite();
  await client.exec(pgliteAllTablesDdl());
  h.db = drizzle(client, { schema }) as unknown as object;
  await client.query(`insert into users (id) values ($1), ($2)`, [ME, OTHER]);
  await client.query(
    `insert into pod_members (id, user_id) values (gen_random_uuid(), $1), (gen_random_uuid(), $2)`,
    [ME, OTHER]
  );
  theirs = await person(OTHER, "Held Elsewhere", [
    ["email", "held@example.com"],
  ]);
  mine = await person(ME, "Robin Ashgrove", [["github_username", "robin"]]);
});

type Body = { title?: string; signals: Record<string, string> };

async function rest(body: Body) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    const vars = {
      userId: ME,
      scopes: ["hub-protocol.read"],
      apiKeyId: "key-1",
      keyType: "hub_inbound",
    };
    for (const [k, v] of Object.entries(vars)) c.set(k as never, v as never);
    await next();
  });
  registerIdentityRoutes(app as never);
  const res = await app.request("/identity/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kindSlug: "person", ...body }),
  });
  return { status: res.status, answer: await res.json() };
}

async function mcp(body: Body) {
  const result = (await entityHandlers.synap_resolve_identity({
    toolName: "synap_resolve_identity",
    args: { kindSlug: "person", ...body },
    userId: ME,
    apiKeyScopes: ["mcp.read"],
  } as never)) as { content: Array<{ text: string }> };
  return { status: 200, answer: JSON.parse(result.content[0]!.text) };
}

describe.each([
  ["REST", rest],
  ["MCP", mcp],
])("identity resolve, %s", (_door, ask) => {
  it.each([undefined, "Robin Ashgrove", "Held Elsewhere"])(
    "a signal on a record I may not read answers as one nobody holds (title %s)",
    async (title) => {
      const held = await ask({ title, signals: { email: "held@example.com" } });
      const free = await ask({ title, signals: { email: "free@example.com" } });
      expect(held).toEqual(free);
      expect(JSON.stringify(held)).not.toContain(theirs);
    }
  );

  it("still answers my own record, alone or beside such a signal", async () => {
    const both: Record<string, string>[] = [
      { github: "robin" },
      { email: "held@example.com", github: "robin" },
    ];
    for (const signals of both) {
      const { answer } = await ask({ signals });
      expect(answer).toMatchObject({
        match: "strong",
        entityId: mine,
        entityTitle: "Robin Ashgrove",
      });
    }
  });
});

describe("resolveIdentity, an agent", () => {
  const AGENT = randomUUID();
  const STRAY = randomUUID();

  beforeAll(async () => {
    await client.query(
      `insert into users (id, user_type, created_by_user_id) values ($1,'agent',$2), ($3,'agent',null)`,
      [AGENT, ME, STRAY]
    );
  });

  const match = async (userId: string, type: string, value: string) =>
    (
      await resolveIdentity(h.db as never, {
        userId,
        signals: [{ type, value }],
      })
    ).entity?.id;

  it("matches what its person reads, and nothing of another's", async () => {
    expect(await match(AGENT, "github_username", "robin")).toBe(mine);
    expect(await match(AGENT, "email", "held@example.com")).toBeUndefined();
  });

  it("with no person behind it, matches nothing", async () => {
    expect(await match(STRAY, "github_username", "robin")).toBeUndefined();
  });
});

/**
 * A space automation of ANOTHER person does not start on a link whose end is a
 * record in no space that person cannot read. Through the real
 * `handleAutomationTriggerMatch` on PGlite; only the queue and the process
 * engine are stubbed, and the entity floor is a stand-in (the owner reads).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ queue: string; automationId: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});
vi.mock("@synap/events", () => ({
  getBoss: () => ({
    send: async (queue: string, payload: { automationId: string }) => {
      h.sent.push({ queue, automationId: payload.automationId });
      return "job-id";
    },
  }),
}));
vi.mock("../../utils/process-sync.js", () => ({
  syncProcessOnEvent: async () => undefined,
}));

import { is, SQL, sql as drizzleSql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { registerObjectRoomFloor } from "@synap/database/channel-visibility";
import { handleAutomationTriggerMatch } from "../automation-trigger-matcher.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function sqlDefault(d: unknown): string {
  if (is(d, SQL)) {
    return (d as SQL).queryChunks
      .map((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.join("") : "";
      })
      .join("");
  }
  if (typeof d === "string") return `'${d.replace(/'/g, "''")}'`;
  if (typeof d === "number" || typeof d === "boolean") return String(d);
  if (d && typeof d === "object") return `'${JSON.stringify(d)}'::jsonb`;
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]")
      ? t
      : BASIC.test(t)
        ? t.replace(/\(.*\)/, "")
        : "text";
    const def =
      !c.hasDefault ||
      (c.default !== null &&
        typeof c.default === "object" &&
        !is(c.default, SQL) &&
        !/^json/.test(type))
        ? ""
        : sqlDefault(c.default);
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def ? ` default ${def}` : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const W = randomUUID();
const ME = randomUUID();
const MATE = randomUUID();
const CLIENT = randomUUID();
const MINE = randomUUID();
const IN_SPACE = randomUUID();
let mine = "";
let theirs = "";

async function automation(createdBy: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status, success_count, failure_count, run_count, version, metadata, state)
     values ($1, $2, $3, $4, 'event', $5::jsonb, '{"nodes":[],"edges":[]}'::jsonb, 'active', 0, 0, 0, 1, '{}'::jsonb, '{}'::jsonb)`,
    [
      id,
      W,
      createdBy,
      `a-${id}`,
      JSON.stringify({ eventPattern: "relation.create.completed" }),
    ]
  );
  return id;
}

const linked = (sourceEntityId: string) =>
  handleAutomationTriggerMatch({
    data: {
      eventType: "relation.create.completed",
      subjectId: randomUUID(),
      userId: ME,
      workspaceId: W,
      eventId: randomUUID(),
      data: {
        workspaceId: W,
        fromEntityId: sourceEntityId,
        toEntityId: CLIENT,
        relationType: "relates_to",
      },
    } as never,
  });

const fired = () => h.sent.map((s) => s.automationId).sort();

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
  // The exactly-once key (migration 0202): a NULL space is one space in it.
  await h.client!.exec(
    "create unique index automation_claims_uniq on automation_claims (coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), namespace, claim_key)"
  );
  registerObjectRoomFloor(
    "entity",
    (userId, objectId) =>
      drizzleSql`exists (select 1 from entities x where x.id = ${objectId} and x.user_id = ${userId})`
  );
  for (const id of [ME, MATE]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@example.test`]
    );
  }
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'W', '{}'::jsonb)`,
    [W, ME]
  );
  for (const [id, role] of [
    [ME, "owner"],
    [MATE, "editor"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), W, id, role]
    );
  }
  for (const [id, ws] of [
    [CLIENT, W],
    [MINE, null],
    [IN_SPACE, W],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, type) values ($1, $2, $3, 'r', 'note')`,
      [id, ME, ws]
    );
  }
  mine = await automation(ME);
  theirs = await automation(MATE);
}, 120_000);

beforeEach(() => {
  h.sent.length = 0;
});

describe("a relation event naming my own record", () => {
  it("starts my automation and not my teammate's", async () => {
    await linked(MINE);
    expect(fired()).toEqual([mine]);
  });

  it("CONTROL: a link between records in the space starts both", async () => {
    await linked(IN_SPACE);
    expect(fired()).toEqual([mine, theirs].sort());
  });
});

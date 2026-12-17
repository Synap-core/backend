/**
 * A message counts ONCE in the rule dry run, on both sides of the W-b deploy.
 *
 * Since W-b (durable events) a message is TWO `events` rows: its
 * `message.received` / `message.sent` fact (`delivery: "log"`) and, owed in
 * the same transaction `delivery: "full"`, the physical
 * `external_message.received.completed` / `channel_message.created.completed`
 * fact. Before it, only the `message.*` row. The replay maps `message.*` onto
 * the physical type, so reading both counted every new message twice.
 *
 * Through the REAL `runRuleDryRun` on PGlite (the SQL prefilter and the
 * in-memory match): a window holding both rows of one message counts 1; a
 * window holding only an old `message.*` row counts 1; a window spanning the
 * deploy counts each message once.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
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

import { is, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { runRuleDryRun, type RuleDryRunMatch } from "./dry-run.js";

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

const WS = "22222222-2222-4222-8222-222222222222";
const PERSON = "44444444-4444-4444-8444-444444444444";
const CHANNEL = "88888888-8888-4888-8888-888888888888";
const DAY = 86_400_000;

async function eventRow(p: {
  type: string;
  subjectId: string;
  subjectType: string;
  data: Record<string, unknown>;
  at: Date;
}): Promise<void> {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, source)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'api')`,
    [
      randomUUID(),
      p.at.toISOString(),
      p.type,
      p.subjectId,
      p.subjectType,
      JSON.stringify(p.data),
      PERSON,
      WS,
    ]
  );
}

/** One inbound message as `inbound-recorder.ts` writes it since W-b: BOTH rows. */
async function inboundSinceWb(at: Date): Promise<void> {
  const rowId = randomUUID();
  await eventRow({
    type: "message.received",
    subjectId: CHANNEL,
    subjectType: "channel",
    data: {
      authorType: "external",
      direction: "inbound",
      externalSource: "discord",
      threadId: "thread-1",
      channelId: CHANNEL,
      messageId: rowId,
    },
    at,
  });
  await eventRow({
    type: "external_message.received.completed",
    subjectId: CHANNEL,
    subjectType: "external_message",
    data: {
      channelId: CHANNEL,
      provider: "discord",
      threadId: "thread-1",
      // The PROVIDER's id: nothing ties it to the pod's row id above.
      messageId: `discord-${rowId}`,
      participantName: "Ada",
      content: "hello",
    },
    at,
  });
}

/** One inbound message from before W-b: only its `message.received` row. */
async function inboundBeforeWb(at: Date): Promise<void> {
  await eventRow({
    type: "message.received",
    subjectId: CHANNEL,
    subjectType: "channel",
    data: {
      authorType: "external",
      externalSource: "discord",
      threadId: "thread-1",
      channelId: CHANNEL,
      messageId: randomUUID(),
    },
    at,
  });
}

/** One in-pod user message as `send-message.ts` writes it since W-b: BOTH rows. */
async function inPodSinceWb(at: Date): Promise<void> {
  const rowId = randomUUID();
  await eventRow({
    type: "message.sent",
    subjectId: CHANNEL,
    subjectType: "channel",
    data: {
      authorType: "human",
      role: "user",
      channelId: CHANNEL,
      messageId: rowId,
    },
    at,
  });
  await eventRow({
    type: "channel_message.created.completed",
    subjectId: rowId,
    subjectType: "channel_message",
    data: { channelId: CHANNEL, messageRole: "user" },
    at,
  });
}

const replay = (eventPattern: string, windowDays: number) =>
  runRuleDryRun({
    userId: PERSON,
    triggerType: "event",
    triggerConfig: { eventPattern },
    windowDays,
  }) as Promise<RuleDryRunMatch>;

const INBOUND = "external_message.received.completed";
const IN_POD = "channel_message.created.completed";

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec("delete from events; delete from users;");
  await q(
    `insert into users (id, email, user_type) values ($1, 'p@x.test', 'human')`,
    [PERSON]
  );
});

describe("rule dry run × one message, two rows (W-b)", () => {
  it("a window holding both rows of one inbound message counts it once", async () => {
    await inboundSinceWb(new Date(Date.now() - DAY));
    const result = await replay(INBOUND, 7);
    expect(result.status).toBe("ok");
    expect(result.matchingEventCount).toBe(1);
    expect(result.samples.map((s) => s.storedType)).toEqual([
      "message.received",
    ]);
  });

  it("a window holding both rows of one in-pod message counts it once", async () => {
    await inPodSinceWb(new Date(Date.now() - DAY));
    const result = await replay(IN_POD, 7);
    expect(result.matchingEventCount).toBe(1);
  });

  it("a window holding only an old message.* row still counts it", async () => {
    await inboundBeforeWb(new Date(Date.now() - 20 * DAY));
    const result = await replay(INBOUND, 30);
    expect(result.matchingEventCount).toBe(1);
  });

  it("a window spanning the deploy counts each message once", async () => {
    await inboundBeforeWb(new Date(Date.now() - 20 * DAY));
    await inboundSinceWb(new Date(Date.now() - DAY));
    await inboundSinceWb(new Date(Date.now() - 2 * DAY));
    expect((await replay(INBOUND, 30)).matchingEventCount).toBe(3);
    // The narrower window sees only the two since the deploy.
    expect((await replay(INBOUND, 7)).matchingEventCount).toBe(2);
  });
});

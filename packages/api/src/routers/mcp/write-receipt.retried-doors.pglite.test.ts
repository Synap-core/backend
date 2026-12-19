/**
 * A retried write still yields ONE result, now that the per-door dedup is gone
 * (plan 7684aee5 A, PR 4: capture's text-mode day key, remember_fact,
 * create_document, create_entity, post_message and `entities.updateMany` each
 * kept their own lookup; the one write wrapper holds the retry).
 *
 * REACHABILITY, not shape: the REAL door service (`postChannelMessage`,
 * inserting into a real `messages` table on PGlite) runs under the REAL
 * wrapper (`runToolWithWriteReceipt`, the dispatcher seam) over the REAL
 * `write_receipts` table (0531 + 0543). Counting rows, not handler calls.
 *
 * Negative control: in `write-requests.ts` drop the running marker (the twin
 * runs twice: test 1 reads 2 rows), or make `postChannelMessage` ignore the
 * explicit key (test 2 reads 2 rows).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { readFileSync } = await import("node:fs");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  for (const m of [
    "0531_write_receipts.sql",
    "0543_write_receipts_operations.sql",
  ])
    await client.exec(
      readFileSync(
        new URL(`../../../../database/migrations/${m}`, import.meta.url),
        "utf8"
      )
    );
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("../../services/messaging/notify-room-post.js", () => ({
  notifyRoomPost: async () => undefined,
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async () => undefined,
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { runToolWithWriteReceipt } from "./write-receipt.js";
import { postChannelMessage } from "../../services/messaging/post-message.js";
import { resetWriteRequestsForTests } from "../../services/write-receipts/write-requests.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    return `"${c.name}" ${type}${key}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const USER = "retry-user";
const CHANNEL = randomUUID();

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    USER,
    `${USER}@x`,
  ]);
  await q(
    `insert into channels (id, user_id, channel_type, status, metadata) values ($1, $2, 'ai_thread', 'active', '{}'::jsonb)`,
    [CHANNEL, USER]
  );
});

beforeEach(async () => {
  await q(`DELETE FROM write_receipts`);
  await q(`DELETE FROM messages`);
  resetWriteRequestsForTests();
});

const messageCount = async () =>
  (await q<{ n: number }>(`select count(*)::int n from messages`)).rows[0]!.n;

const text = (r: CallToolResult) =>
  JSON.parse((r.content[0] as { text: string }).text) as Record<
    string,
    unknown
  >;

const callOf = (args: Record<string, unknown>) => ({
  toolName: "synap_post_message",
  args,
  userId: USER,
  readOnly: false,
});

/** The REAL door service as the tool's handler; `hold` parks it before the write. */
const realPost =
  (args: Record<string, unknown>, hold?: Promise<void>) =>
  async (): Promise<CallToolResult> => {
    if (hold) await hold;
    const r = await postChannelMessage({
      channelId: CHANNEL,
      userId: USER,
      content: String(args.content),
      ...(typeof args.idempotencyKey === "string"
        ? { idempotencyKey: args.idempotencyKey }
        : {}),
    });
    return { content: [{ type: "text", text: JSON.stringify(r) }] };
  };

describe("a retried post_message still yields one message, with no door-level dedup", () => {
  it("a twin of a post still running is told in_progress and writes no second row", async () => {
    const args = { channelId: CHANNEL, content: "Standup: no blockers" };
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const first = runToolWithWriteReceipt(callOf(args), realPost(args, held));
    const twin = await runToolWithWriteReceipt(callOf(args), realPost(args));
    expect(twin.isError).toBeFalsy();
    expect(text(twin)).toMatchObject({ outcome: "in_progress" });
    release();
    const done = text(await first);
    expect(done).toMatchObject({ ackState: "applied" });
    expect(await messageCount()).toBe(1);
  });

  it("an explicit key pins the post: the retry replays the first answer, still one row", async () => {
    const args = {
      channelId: CHANNEL,
      content: "Ship it",
      idempotencyKey: "post-key-0001",
    };
    const first = text(
      await runToolWithWriteReceipt(callOf(args), realPost(args))
    );
    await q(
      `UPDATE write_receipts SET created_at = now() - interval '11 minutes'`
    );
    const retry = text(
      await runToolWithWriteReceipt(callOf(args), realPost(args))
    );
    expect(retry).toMatchObject({
      messageId: first.messageId,
      writeAck: "duplicate-ignored",
    });
    expect(await messageCount()).toBe(1);
  });

  it("the door keeps no content lookup: a delivered repeat of the same text is a new post", async () => {
    const args = { channelId: CHANNEL, content: "Done." };
    await runToolWithWriteReceipt(callOf(args), realPost(args));
    await runToolWithWriteReceipt(callOf(args), realPost(args));
    expect(await messageCount()).toBe(2);
  });
});

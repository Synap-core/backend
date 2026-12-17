/**
 * A REOPENED turn starts its clock again (finding 6a5973e9): the chat-turn
 * reaper fails a running turn by its START (30 minutes), so a failed turn
 * reopened for a retry long after its first start must not be reaped mid-run.
 * On PGlite, through the real `reopenChatTurn` and the real reaper.
 *   - "reopen keeps the first start" → the reopened turn is reaped at once
 *   - "the reaper ignores reopened turns" → the stale running turn stays
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client);
  const mocked = { ...actual, getDb: async () => db };
  Object.defineProperty(mocked, "db", { get: () => db, enumerable: true });
  return mocked;
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { chatTurns } from "@synap/database/schema";
import { reapStuckChatTurns } from "@synap/jobs/workers/chat-turn-reaper.js";
import { reopenChatTurn } from "./chat-turn-store.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A turn in `status`, started `minutesAgo` ago. */
async function turn(status: string, minutesAgo: number): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into chat_turns (id, channel_id, user_id, request_id, user_message_id, assistant_message_id, status, cancel_requested, started_at, updated_at, completed_at, error)
     values ($1, $2, 'u1', $3, $4, $5, $6, false,
             now() - ($7::int * interval '1 minute'),
             now() - ($7::int * interval '1 minute'),
             now() - ($7::int * interval '1 minute'), 'is_unreachable')`,
    [
      id,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      status,
      minutesAgo,
    ]
  );
  return id;
}

const statusOf = async (id: string) =>
  (
    await q<{ status: string }>(`select status from chat_turns where id = $1`, [
      id,
    ])
  ).rows[0]!.status;

beforeAll(async () => {
  await h.client!.exec(ddlFor(chatTurns));
});

describe("a reopened turn starts its clock again (finding 6a5973e9)", () => {
  it("a failed turn first started 40 minutes ago, reopened now, survives the 30-minute reaper", async () => {
    const retried = await turn("failed", 40);
    // Control: a turn left running since 40 minutes ago is reaped.
    const stale = await turn("running", 40);

    expect(await reopenChatTurn(retried)).toBe(true);
    const { reaped } = await reapStuckChatTurns({ olderThanMinutes: 30 });

    expect(reaped).toEqual([stale]);
    expect(await statusOf(retried)).toBe("running");
    expect(await statusOf(stale)).toBe("failed");
  });
});

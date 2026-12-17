/**
 * The chat-turn reaper's bound, on PGlite through its REAL WHERE clause
 * (finding 6a5973e9): a running turn nobody answers reads as "an agent is
 * working" on every surface (session liveness), so a dead one is failed after
 * the window (30 minutes by default; it was 2 hours). Each case sits where
 * the plausible wrong rules disagree:
 *   - a 2-hour window             → ruled out by the 31-minute turn
 *   - "any running turn"          → ruled out by the 29-minute turn
 *   - keyed off `updated_at`      → ruled out by the old turn freshly touched
 *   - "any old turn"              → ruled out by the old completed turn
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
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
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { chatTurns } from "@synap/database/schema";
import {
  DEFAULT_CHAT_TURN_STUCK_MINUTES,
  reapStuckChatTurns,
} from "../chat-turn-reaper.js";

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

/** A turn started `minutesAgo` ago, last touched `touchedAgo` ago. */
async function turn(
  status: string,
  minutesAgo: number,
  touchedAgo = minutesAgo
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into chat_turns (id, channel_id, user_id, request_id, user_message_id, assistant_message_id, status, cancel_requested, started_at, updated_at)
     values ($1, $2, 'u1', $3, $4, $5, $6, false,
             now() - ($7::int * interval '1 minute'),
             now() - ($8::int * interval '1 minute'))`,
    [
      id,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      status,
      minutesAgo,
      touchedAgo,
    ]
  );
  return id;
}

async function statusOf(
  id: string
): Promise<{ status: string; error: string | null }> {
  const { rows } = await q<{ status: string; error: string | null }>(
    `select status, error from chat_turns where id = $1`,
    [id]
  );
  return rows[0]!;
}

beforeAll(async () => {
  await h.client!.exec(ddlFor(chatTurns));
});

beforeEach(async () => {
  await h.client!.exec(`delete from chat_turns`);
  delete process.env.CHAT_TURN_STUCK_HOURS;
});

describe("chat-turn reaper: the 30-minute bound (finding 6a5973e9)", () => {
  it("defaults to 30 minutes", () => {
    expect(DEFAULT_CHAT_TURN_STUCK_MINUTES).toBe(30);
  });

  it("fails a running turn past the window, keeps one inside it", async () => {
    const dead = await turn("running", 31);
    const young = await turn("running", 29);

    const { reaped, olderThanMinutes } = await reapStuckChatTurns();

    expect(olderThanMinutes).toBe(30);
    expect(reaped).toEqual([dead]);
    expect(await statusOf(dead)).toEqual({
      status: "failed",
      error: "stuck_timeout",
    });
    expect((await statusOf(young)).status).toBe("running");
  });

  it("keys on when the turn STARTED, not when it was last touched", async () => {
    const touched = await turn("running", 31, 0);

    const { reaped } = await reapStuckChatTurns();

    expect(reaped).toEqual([touched]);
  });

  it("never rewrites a finished turn, however old", async () => {
    const done = await turn("completed", 300);
    const failed = await turn("failed", 300);

    const { reaped } = await reapStuckChatTurns();

    expect(reaped).toEqual([]);
    expect((await statusOf(done)).status).toBe("completed");
    expect((await statusOf(failed)).status).toBe("failed");
  });
});

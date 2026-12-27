/**
 * A stop asked through any process aborts the turn running here, pushed: on
 * PGlite (LISTEN/NOTIFY is real), through the real stop door and the real
 * listener. The stop door never calls the abort itself in these tests, so only
 * the NOTIFY (or the net) can deliver it.
 *
 * Negative control: drop the `pg_notify` from `requestChatTurnCancellation`
 * and the first case goes red (the net's check is a minute away in it).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    listen: (
      channel: string,
      cb: (payload: string) => void
    ) => Promise<() => Promise<void>>;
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

import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { chatTurns } from "@synap/database/schema";
import type { NotifySource } from "@synap/events";
import {
  activateChatTurn,
  completeActiveChatTurn,
} from "./chat-turn-runtime.js";
import { requestChatTurnCancellation } from "./chat-turn-store.js";
import { startChatTurnStopListener } from "./chat-turn-stop-listener.js";

const MINUTE = 60_000;
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const pgliteSource: NotifySource = {
  listen: async (channel, onNotify, onListen) => {
    const unlisten = await h.client!.listen(channel, onNotify);
    onListen?.();
    return { unlisten };
  },
  notify: async (channel, payload) => {
    await q("select pg_notify($1, $2)", [channel, payload]);
  },
};

async function runningTurn(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into chat_turns (id, channel_id, user_id, request_id, user_message_id, assistant_message_id, status, cancel_requested, started_at, updated_at)
     values ($1, $2, 'u1', $3, $4, $5, 'running', false, now(), now())`,
    [id, randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteTableDdl(chatTurns));
}, 60_000);

let listener: { stop: () => Promise<void> } | null = null;
const active: string[] = [];
const run = (id: string) => {
  active.push(id);
  return activateChatTurn(id);
};
afterEach(async () => {
  await listener?.stop();
  listener = null;
  for (const id of active.splice(0)) completeActiveChatTurn(id);
});

describe("a stop reaches the process that runs the turn", () => {
  it("the stop's NOTIFY aborts that turn, and only that one", async () => {
    listener = await startChatTurnStopListener({
      source: pgliteSource,
      checkMs: MINUTE,
    });
    const id = await runningTurn();
    const stopped = run(id);
    const other = run(await runningTurn());

    expect(
      await requestChatTurnCancellation({ turnId: id, userId: "u1" })
    ).toMatchObject({ id, cancelRequested: true });
    await vi.waitFor(() => expect(stopped.signal.aborted).toBe(true));
    expect(other.signal.aborted).toBe(false);
  });

  it("another person's stop is refused and aborts nothing", async () => {
    listener = await startChatTurnStopListener({
      source: pgliteSource,
      checkMs: 20,
    });
    const id = await runningTurn();
    const turn = run(id);
    expect(
      await requestChatTurnCancellation({ turnId: id, userId: "u2" })
    ).toBeUndefined();
    await new Promise((r) => setTimeout(r, 80));
    expect(turn.signal.aborted).toBe(false);
  });

  it("a stop asked while nothing listened is found at the LISTEN, and by the net", async () => {
    const before = await runningTurn();
    const atListen = run(before);
    await requestChatTurnCancellation({ turnId: before, userId: "u1" });
    listener = await startChatTurnStopListener({
      source: pgliteSource,
      checkMs: 20,
    });
    await vi.waitFor(() => expect(atListen.signal.aborted).toBe(true));

    // Written with no NOTIFY: only the net can see it.
    const silent = await runningTurn();
    const byNet = run(silent);
    await q("update chat_turns set cancel_requested = true where id = $1", [
      silent,
    ]);
    await vi.waitFor(() => expect(byNet.signal.aborted).toBe(true));
  });
});

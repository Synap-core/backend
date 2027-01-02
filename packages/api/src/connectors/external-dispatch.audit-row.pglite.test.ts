/**
 * A completed external send leaves its one row in `events`, and an outbound
 * webhook that lists its type hears it.
 *
 * Real door code end to end: `sendExternalMessage` → `recordExternalAction` →
 * the event outbox and its delivery, on PGlite. Only the connector, the worker
 * lookup and the job queue are stubbed. Revert that turns the webhook half red:
 * give `*.send.completed` `reach: "log"`.
 *
 * From 31 Jul to 2 Nov 2026 this row was never written: the outbound door
 * stamps `source: "external-dispatch"`, which `SynapEventSchema` did not
 * accept, so every append was a ZodError, logged and swallowed after the send
 * had gone ("recordExternalAction failed after a completed … audit row
 * missing", 21 times in 6 h on the founder's pod). What read those rows read
 * nothing: `diagnose(correlationId)` and a stage worker's daily send ceiling
 * (`countWorkerIrreversibleSentToday`, by `events.source` and session).
 */

import { describe, it, expect, vi, beforeAll } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));
const sendMessage = vi.fn(async () => undefined);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: await import("@synap/database/schema"),
  });
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The REAL repository on this PGlite: the delivery appends through it.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await client.query(text, params)).rows,
    }),
    // No send in this file is a stage worker's (the ceiling has its own test).
    workerAutomationOfSession: async () => null,
  };
});

vi.mock("./index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMessagingConnector: async () => ({
    sendMessage,
    requiresAccount: () => false,
  }),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { WORKER_SEND_EVENT_SOURCE } from "@synap/database";
import {
  sendExternalMessage,
  recordExternalAction,
  triggerProviderAction,
} from "./external-dispatch.js";
import { runAsCheck } from "../services/capabilities/check-scope.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const OUTBOX_DDL = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0502_event_outbox.sql"
  ),
  "utf8"
);

interface EventRow {
  type: string;
  source: string;
  user_id: string;
  correlation_id: string | null;
  session_id: string | null;
  workspace_id: string | null;
  data: { status?: string; target?: string };
}
const rowsFor = async (correlationId: string): Promise<EventRow[]> =>
  (
    await h.client!.query<EventRow>(
      `select * from events where correlation_id = $1`,
      [correlationId]
    )
  ).rows;

const SESSION = "11111111-1111-4111-8111-111111111111";
// `events.correlation_id` is a uuid: the door mints one per call.
const PROVIDER_CALL = "33333333-3333-4333-8333-333333333333";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";

/** Every job a delivery queued. */
const jobs: Array<{ queue: string; data: { eventType?: string } }> = [];
const webhooksFor = (type: string) =>
  jobs.filter(
    (j) => j.queue === "webhook-delivery" && j.data.eventType === type
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(OUTBOX_DDL);
  await h.client!.query(
    `insert into webhook_subscriptions (id, user_id, name, url, event_types, active, direction)
     values (gen_random_uuid(), 'owner-1', 'My CRM', 'https://hook.test', '{messaging.send.completed}', true, 'outbound')`
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (queue: string, data: { eventType?: string }) => {
      jobs.push({ queue, data });
      return "job";
    },
  };
}, 120_000);

describe("a completed external send writes its audit row", () => {
  it("sendExternalMessage: one `.send.completed` row, source external-dispatch, with the session", async () => {
    const out = await sendExternalMessage({
      threadId: "thread-1",
      accountId: "acc-1",
      body: "hello",
      userId: "owner-1",
      workspaceId: WORKSPACE,
      sessionId: SESSION,
    });
    expect(out.success).toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(out.correlationId).toBeTruthy();

    const rows = await rowsFor(out.correlationId!);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      type: "messaging.send.completed",
      user_id: "owner-1",
      workspace_id: WORKSPACE,
      session_id: SESSION,
    });
    expect(row!.data).toMatchObject({ status: "sent", target: "thread-1" });
    // What the worker send ceiling counts by: the same source and session.
    expect(row!.source).toBe(WORKER_SEND_EVENT_SOURCE);
    expect(webhooksFor("messaging.send.completed")).toHaveLength(1);
  });

  it("recordExternalAction (the door triggerProviderAction calls) appends, never throws", async () => {
    await expect(
      recordExternalAction({
        channel: "nango",
        action: "action",
        userId: "owner-1",
        correlationId: PROVIDER_CALL,
        target: "github:POST /repos/x/issues",
        status: "sent",
        data: { method: "POST" },
      })
    ).resolves.toBeUndefined();
    const rows = await rowsFor(PROVIDER_CALL);
    expect(rows.map((r) => [r.type, r.source])).toEqual([
      ["nango.action.completed", WORKER_SEND_EVENT_SOURCE],
    ]);
    expect(webhooksFor("nango.action.completed")).toHaveLength(1);
  });
});

describe("a provider call made by a criterion's check", () => {
  it("leaves its row, and no webhook hears it", async () => {
    const heard = jobs.length;
    const correlationId = "44444444-4444-4444-8444-444444444444";
    await runAsCheck(() =>
      recordExternalAction({
        channel: "nango",
        action: "action",
        userId: "owner-1",
        correlationId,
        target: "github:GET /repos/x/pulls/1",
        status: "sent",
        data: { method: "GET" },
      })
    );
    expect((await rowsFor(correlationId)).map((r) => r.type)).toEqual([
      "nango.action.completed",
    ]);
    expect(jobs).toHaveLength(heard);
  });

  it("a tool server is not called, whatever the method says", async () => {
    await h.client!.query(
      `insert into tools (id, name, kind, credential_ref, config, approved, created_by, created_at, updated_at)
       values (gen_random_uuid(), 'acme_tools', 'mcp', 'mcp://acme', '{}'::jsonb, true, 'owner-1', now(), now())`
    );
    const call = () =>
      triggerProviderAction({
        userId: "owner-1",
        provider: "acme_tools",
        method: "GET",
        path: "remove_item",
        alreadyApproved: true,
      });
    await expect(runAsCheck(call)).rejects.toThrow("only reads");
    // By itself it reaches the server's own rules (none is registered here).
    expect((await call()).success).toBe(false);
  });
});

/**
 * A retried MCP write returns the first call's reply (findings 6e63ad4a,
 * 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c).
 *
 * The defect: a tool call wrote on the pod while the agent saw a failure (a
 * client timeout shorter than a slow door, a 503 after the handler wrote); the
 * agent called again and a second row landed. Only seven tools deduped in their
 * own door.
 *
 * Driven through the REAL dispatcher (`executeMCPToolViaHubProtocol`), the
 * one seam every tool call goes through, over the REAL `write_receipts` table
 * (migrations 0531 + 0543) on PGlite. The representative create tool is
 * `synap_create_document`: `synap_capture` is a guarded write tool now
 * (`services/write-receipts/write-requests.ts`), checked separately below. The handlers are stubs that count their runs and
 * mint a new id each run; the session resolver and the hub caller factory are
 * stubbed (no session is resolved, the stub handlers never call the hub).
 *
 * Negative controls (each turns a test red):
 *  - in `adapter.ts`, call `executeToolCall` directly instead of through
 *    `runToolWithWriteReceipt`: the create-type retry runs twice;
 *  - drop a tool's `repeatable` in `tools/index.ts` (or post_message's `triggerAI`
 *    one): the repeatable calls run once;
 *  - in `write-receipt.ts`, make `createsByName` return true for every tool:
 *    the update without a key is deduped;
 *  - in `write-receipt.ts`, pass the explicit window for a derived key: the
 *    11-minute-old derived receipt still dedupes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    runs: {} as Record<string, number>,
    failNext: false,
    /** A stub handler: counts its runs, mints a new id per run. */
    stub(tool: string) {
      return async () => {
        state.runs[tool] = (state.runs[tool] ?? 0) + 1;
        if (state.failNext) {
          state.failNext = false;
          return {
            isError: true,
            content: [{ type: "text" as const, text: "failed" }],
          };
        }
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                id: `${tool}-${state.runs[tool]}`,
                writeAck: "applied",
              }),
            },
          ],
        };
      };
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { readFileSync } = await import("node:fs");
  const client = new PGlite();
  // 0531 makes the table; 0543 adds the operation columns the store reads.
  for (const m of [
    "0531_write_receipts.sql",
    "0543_write_receipts_operations.sql",
  ])
    await client.exec(
      readFileSync(
        new URL(`../../../../../database/migrations/${m}`, import.meta.url),
        "utf8"
      )
    );
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

vi.mock("../handlers/shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../handlers/shared.js")>()),
  resolveSessionHandle: vi.fn(async () => undefined),
  createHubProtocolCaller: vi.fn(async () => ({})),
}));
vi.mock("../handlers/capture.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureHandlers: { synap_capture: h.stub("synap_capture") },
}));
vi.mock("../handlers/build.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  buildHandlers: { synap_post_message: h.stub("synap_post_message") },
}));
vi.mock("../handlers/entity.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  entityHandlers: {
    synap_create_document: h.stub("synap_create_document"),
    synap_update_entity: h.stub("synap_update_entity"),
    synap_update_entities: h.stub("synap_update_entities"),
    synap_request_upload: h.stub("synap_request_upload"),
  },
}));
vi.mock("../handlers/read.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readHandlers: { synap_get_entity: h.stub("synap_get_entity") },
}));

const { executeMCPToolViaHubProtocol } = await import("../adapter.js");
const { runToolWithWriteReceipt } = await import("../write-receipt.js");

const USER = "user-1";

async function call(tool: string, args: Record<string, unknown>) {
  const result = await executeMCPToolViaHubProtocol(tool, args, USER, [
    "mcp.write",
  ]);
  const text = (result.content as Array<{ type: string; text: string }>)[0]
    .text;
  // An error reply is plain text ("failed"), not JSON.
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    payload = { text };
  }
  return { result, payload };
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeEach(async () => {
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  h.runs = {};
  h.failNext = false;
});

describe("MCP write receipts through the dispatcher", () => {
  it("a create-type tool called twice with identical args runs once; the retry carries the first id and writeAck duplicate-ignored", async () => {
    const args = { text: "Met Alice about the Q3 plan" };
    const first = await call("synap_create_document", args);
    const retry = await call("synap_create_document", { ...args });

    expect(h.runs.synap_create_document).toBe(1);
    expect(first.payload).toMatchObject({
      id: "synap_create_document-1",
      writeAck: "applied",
    });
    expect(retry.payload).toMatchObject({
      id: "synap_create_document-1",
      writeAck: "duplicate-ignored",
    });
    expect(retry.result.isError).toBeFalsy();
  });

  it("a guarded write tool (capture) is not on this path: a delivered capture repeated is a new write (no answer delivered means not done yet)", async () => {
    // `synap_capture` goes through `write-requests.ts` (plan 7684aee5 A): an
    // identical call collapses only while the first runs or its answer was
    // never delivered, never on a 10-minute content window.
    await call("synap_capture", { text: "standup notes" });
    await call("synap_capture", { text: "standup notes" });
    expect(h.runs.synap_capture).toBe(2);
    const { rows } = await q(`SELECT id FROM write_receipts`);
    expect(rows).toHaveLength(0);
  });

  it("different args are a different write", async () => {
    await call("synap_create_document", { text: "one" });
    await call("synap_create_document", { text: "two" });
    expect(h.runs.synap_create_document).toBe(2);
  });

  it("a post is deduped, but a post that triggers the AI is repeatable", async () => {
    await call("synap_post_message", { channelId: "c1", content: "hi" });
    await call("synap_post_message", { channelId: "c1", content: "hi" });
    expect(h.runs.synap_post_message).toBe(1);

    const ai = { channelId: "c1", content: "answer me", triggerAI: true };
    await call("synap_post_message", ai);
    await call("synap_post_message", ai);
    expect(h.runs.synap_post_message).toBe(3);
  });

  it("a tool in the repeatable set runs twice", async () => {
    const args = { filename: "a.pdf", mimeType: "application/pdf", size: 10 };
    await call("synap_request_upload", args);
    await call("synap_request_upload", args);
    expect(h.runs.synap_request_upload).toBe(2);
  });

  it("an update with no key is not deduped; with an explicit key it is", async () => {
    const args = { entityId: "e1", title: "Renamed" };
    await call("synap_update_entity", args);
    await call("synap_update_entity", args);
    expect(h.runs.synap_update_entity).toBe(2);

    const keyed = { updates: [{ id: "e1" }], idempotencyKey: "agent-key-1" };
    await call("synap_update_entities", keyed);
    const retry = await call("synap_update_entities", keyed);
    expect(h.runs.synap_update_entities).toBe(1);
    expect(retry.payload.writeAck).toBe("duplicate-ignored");
  });

  it("a read-only tool is never guarded", async () => {
    await call("synap_get_entity", { entityId: "e1" });
    await call("synap_get_entity", { entityId: "e1" });
    expect(h.runs.synap_get_entity).toBe(2);
    const { rows } = await q(`SELECT id FROM write_receipts`);
    expect(rows).toHaveLength(0);
  });

  it("an error reply is not kept: the retry runs again", async () => {
    h.failNext = true;
    const failed = await call("synap_create_document", { text: "x" });
    expect(failed.result.isError).toBe(true);
    const retry = await call("synap_create_document", { text: "x" });
    expect(retry.payload.writeAck).toBe("applied");
    expect(h.runs.synap_create_document).toBe(2);
  });

  it("a derived key dedupes for 10 minutes only; an explicit key for a day", async () => {
    await call("synap_create_document", { text: "standup notes" });
    await call("synap_post_message", {
      channelId: "c1",
      content: "same",
      idempotencyKey: "explicit-1",
    });
    await q(
      `UPDATE write_receipts SET created_at = now() - interval '11 minutes'`
    );

    await call("synap_create_document", { text: "standup notes" });
    expect(h.runs.synap_create_document).toBe(2);

    const again = await call("synap_post_message", {
      channelId: "c1",
      content: "same",
      idempotencyKey: "explicit-1",
    });
    expect(h.runs.synap_post_message).toBe(1);
    expect(again.payload.writeAck).toBe("duplicate-ignored");
  });
});

describe("a twin of a call still running", () => {
  it("gets a non-error in_progress result and never runs the write", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    let started!: () => void;
    const startedP = new Promise<void>((r) => (started = r));
    let runs = 0;
    const run = async (): Promise<CallToolResult> => {
      runs += 1;
      started();
      await gate;
      return { content: [{ type: "text", text: '{"id":"x-1"}' }] };
    };
    const c = {
      toolName: "synap_create_view",
      args: { name: "Board" },
      userId: USER,
      readOnly: false,
    };

    const firstP = runToolWithWriteReceipt(c, run, { inFlightWaitMs: 50 });
    await startedP;
    const twin = await runToolWithWriteReceipt(c, run, { inFlightWaitMs: 50 });
    expect(twin.isError).toBeFalsy();
    const body = JSON.parse(
      (twin.content as Array<{ type: string; text: string }>)[0].text
    );
    expect(body.outcome).toBe("in_progress");
    expect(typeof body.idempotencyKey).toBe("string");
    expect(runs).toBe(1);

    finish();
    await firstP;
    const retry = await runToolWithWriteReceipt(c, run, { inFlightWaitMs: 50 });
    expect(
      JSON.parse(
        (retry.content as Array<{ type: string; text: string }>)[0].text
      )
    ).toEqual({ id: "x-1", writeAck: "duplicate-ignored" });
    expect(runs).toBe(1);
  });
});

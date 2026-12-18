/**
 * Every MCP write tool runs under the one write wrapper (plan 7684aee5 A,
 * PR 3; findings 6e63ad4a, 71358e8e, 3cbfd0fa, d2f8e2bf, 7c00a6d3, 26aa479c).
 *
 * The defect: a tool call wrote on the pod while the agent saw a failure (a
 * client timeout shorter than a slow door, a 503 after the handler wrote); the
 * agent called again and a second row landed.
 *
 * The rule (decision A1 35237861): NO ANSWER DELIVERED MEANS NOT DONE YET. A
 * twin of a call still running is told `in_progress` and never runs; a
 * delivered call repeated is a new call (no 10-minute content window any
 * more); an explicit `idempotencyKey` pins a call for a day.
 *
 * Driven through the REAL dispatcher (`executeMCPToolViaHubProtocol`), the
 * one seam every tool call goes through, over the REAL `write_receipts` table
 * (migrations 0531 + 0543) on PGlite. The handlers are stubs that count their
 * runs and mint a new id each run; the session resolver and the hub caller
 * factory are stubbed (no session is resolved, the stub handlers never call
 * the hub).
 *
 * Negative controls (each turns a test red):
 *  - in `adapter.ts`, call `executeToolCall` directly instead of through
 *    `runToolWithWriteReceipt`: the keyed retry and the twin run twice;
 *  - in `define-tool.ts`, make `toolGuardedWrite` return null for a write
 *    tool without a `guardedWrite`: every collapse below goes red;
 *  - drop post_message's `repeatable`: the AI-triggering twin is held.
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
const { toolGuardedWrite } = await import("../define-tool.js");
const { resetWriteRequestsForTests } =
  await import("../../../services/write-receipts/write-requests.js");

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
  resetWriteRequestsForTests();
});

describe("every MCP write tool, under the write wrapper", () => {
  it("every write tool is guarded; a read, an unknown name and the dispatcher are not", () => {
    expect(toolGuardedWrite("synap_create_document")).toBe("internal");
    expect(toolGuardedWrite("synap_update_entity")).toBe("internal");
    expect(toolGuardedWrite("synap_capture")).toBe("internal");
    expect(toolGuardedWrite("synap_run_capability")).toBe("external");
    expect(toolGuardedWrite("synap_get_entity")).toBeNull();
    expect(toolGuardedWrite("synap_call_tool")).toBeNull();
    expect(toolGuardedWrite("synap_no_such_tool")).toBeNull();
  });

  it("a delivered call repeated is a new call, and the normal path keeps no row", async () => {
    const args = { text: "Met Alice about the Q3 plan" };
    const first = await call("synap_create_document", args);
    const again = await call("synap_create_document", { ...args });
    expect(h.runs.synap_create_document).toBe(2);
    expect(first.payload).toMatchObject({ id: "synap_create_document-1" });
    expect(again.payload).toMatchObject({
      id: "synap_create_document-2",
      writeAck: "applied",
    });
    const { rows } = await q(`SELECT id FROM write_receipts`);
    expect(rows).toHaveLength(0);
  });

  it("an explicit key pins a call for a day; the same key with other arguments is refused", async () => {
    const keyed = { updates: [{ id: "e1" }], idempotencyKey: "agent-key-1" };
    await call("synap_update_entities", keyed);
    await q(
      `UPDATE write_receipts SET created_at = now() - interval '11 minutes'`
    );
    const retry = await call("synap_update_entities", keyed);
    expect(h.runs.synap_update_entities).toBe(1);
    expect(retry.payload.writeAck).toBe("duplicate-ignored");
    expect(retry.payload.id).toBe("synap_update_entities-1");

    const reused = await call("synap_update_entities", {
      updates: [{ id: "e2" }],
      idempotencyKey: "agent-key-1",
    });
    expect(reused.result.isError).toBe(true);
    expect(String(reused.payload.text)).toContain("NOTHING WAS CHANGED");
    expect(h.runs.synap_update_entities).toBe(1);
  });

  it("a keyed call whose reply was an error is not kept: the retry runs again", async () => {
    h.failNext = true;
    const keyed = { text: "x", idempotencyKey: "agent-key-2" };
    const failed = await call("synap_create_document", keyed);
    expect(failed.result.isError).toBe(true);
    const retry = await call("synap_create_document", keyed);
    expect(retry.payload.writeAck).toBe("applied");
    expect(h.runs.synap_create_document).toBe(2);
  });

  it("a read-only tool is never guarded", async () => {
    await call("synap_get_entity", { entityId: "e1" });
    await call("synap_get_entity", { entityId: "e1" });
    expect(h.runs.synap_get_entity).toBe(2);
    const { rows } = await q(`SELECT id FROM write_receipts`);
    expect(rows).toHaveLength(0);
  });
});

/** A run held until `finish()`, counting its runs. */
function heldRun(id: string) {
  let finish!: () => void;
  const gate = new Promise<void>((r) => (finish = r));
  let started!: () => void;
  const startedP = new Promise<void>((r) => (started = r));
  const state = { runs: 0 };
  const run = async (): Promise<CallToolResult> => {
    state.runs += 1;
    started();
    await gate;
    return { content: [{ type: "text", text: JSON.stringify({ id }) }] };
  };
  return { run, state, finish, started: startedP };
}

function text(result: CallToolResult): Record<string, unknown> {
  return JSON.parse(
    (result.content as Array<{ type: string; text: string }>)[0]!.text
  ) as Record<string, unknown>;
}

describe("a twin of a call still running", () => {
  it("gets a non-error in_progress result with its operation and never runs the write; once delivered, a repeat runs", async () => {
    const held = heldRun("x-1");
    const c = {
      toolName: "synap_create_view",
      args: { name: "Board" },
      userId: USER,
      readOnly: false,
    };
    const firstP = runToolWithWriteReceipt(c, held.run);
    await held.started;
    const twin = await runToolWithWriteReceipt(c, held.run);
    expect(twin.isError).toBeFalsy();
    expect(text(twin)).toMatchObject({ outcome: "in_progress" });
    expect(typeof text(twin).operationId).toBe("string");
    expect(held.state.runs).toBe(1);

    held.finish();
    expect(text(await firstP)).toEqual({ id: "x-1" });
    await runToolWithWriteReceipt(c, held.run);
    expect(held.state.runs).toBe(2);
  });

  it("a repeatable call (a post that triggers the AI) is never held by its twin; a plain post is", async () => {
    const ai = heldRun("turn");
    const aiCall = {
      toolName: "synap_post_message",
      args: { channelId: "c1", content: "answer me", triggerAI: true },
      userId: USER,
      readOnly: false,
    };
    const firstAi = runToolWithWriteReceipt(aiCall, ai.run);
    await ai.started;
    const secondAi = runToolWithWriteReceipt(aiCall, ai.run);
    await sleep(20);
    expect(ai.state.runs).toBe(2);
    ai.finish();
    await Promise.all([firstAi, secondAi]);

    const plain = heldRun("post");
    const postCall = { ...aiCall, args: { channelId: "c1", content: "hi" } };
    const firstPost = runToolWithWriteReceipt(postCall, plain.run);
    await plain.started;
    const twin = await runToolWithWriteReceipt(postCall, plain.run);
    expect(text(twin)).toMatchObject({ outcome: "in_progress" });
    expect(plain.state.runs).toBe(1);
    plain.finish();
    await firstPost;
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

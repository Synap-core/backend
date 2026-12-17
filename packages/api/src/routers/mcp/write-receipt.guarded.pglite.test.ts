/**
 * The MCP half of the guarded write doors: `synap_capture` and
 * `synap_run_capability` go through `runWriteRequest` from the ONE dispatcher
 * seam (`runToolWithWriteReceipt`), with the MCP answers (`mcpWriteCodec`).
 * Over the REAL `write_receipts` table (0531 + 0543) on PGlite.
 *
 * Negative controls (`negctl/feat/idempotent-write-requests`):
 *  - drop `guardedWrite` from `synap_capture`'s definition: the twin is
 *    collapsed by the old receipt only after a 10 s wait, and no call ever
 *    answers `pending`;
 *  - drop the running marker in `write-requests.ts`: the twin runs twice.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { readFileSync } = await import("node:fs");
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
  return { ...actual, db: drizzle(client) };
});

import { runToolWithWriteReceipt } from "./write-receipt.js";
import { runGuarded } from "../../middleware/hub-request-guard.js";
import { resetWriteRequestsForTests } from "../../services/write-receipts/write-requests.js";

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

const text = (r: CallToolResult) =>
  JSON.parse((r.content[0] as { text: string }).text) as Record<
    string,
    unknown
  >;

const call = (args: Record<string, unknown>) => ({
  toolName: "synap_capture",
  args,
  userId: "user-1",
  agentUserId: "agent-1",
  readOnly: false,
});

beforeEach(async () => {
  await import("@synap/database");
  await h.client!.exec(`DELETE FROM "write_receipts"`);
  resetWriteRequestsForTests();
});

describe("guarded MCP write tools", () => {
  it("a twin of a running capture answers in_progress at once, with its operation; one write", async () => {
    const held = gate();
    let runs = 0;
    const run = async (): Promise<CallToolResult> => {
      runs += 1;
      await held.opened;
      return {
        content: [
          { type: "text", text: JSON.stringify({ status: "applied" }) },
        ],
      };
    };
    const first = runToolWithWriteReceipt(call({ text: "a note" }), run);
    const twin = await runToolWithWriteReceipt(call({ text: "a note" }), run);
    expect(twin.isError).toBeUndefined();
    expect(text(twin)).toMatchObject({ outcome: "in_progress" });
    expect(typeof text(twin).operationId).toBe("string");
    held.open();
    expect(text(await first)).toEqual({ status: "applied" });
    expect(runs).toBe(1);
  });

  it("a capture still running at the end of its budget answers pending with an operationId; the retry returns its reply marked duplicate-ignored", async () => {
    process.env.SYNAP_HUB_REQUEST_TIMEOUT_MS = "5000";
    const held = gate();
    let runs = 0;
    const run = async (): Promise<CallToolResult> => {
      runs += 1;
      await held.opened;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: "applied", id: "e-1" }),
          },
        ],
      };
    };
    const pending = await runGuarded<CallToolResult>(
      { key: null, route: "test", exemption: null, clientDeadlineMs: 1_600 },
      () => runToolWithWriteReceipt(call({ text: "a note" }), run),
      {
        timedOut: () => ({ isError: true, content: [] }),
        busy: () => ({ isError: true, content: [] }),
      }
    );
    delete process.env.SYNAP_HUB_REQUEST_TIMEOUT_MS;
    const body = text(pending);
    expect(body.outcome).toBe("pending");
    expect(body.writeAck).toBe("pending");
    expect(String(body.message)).toContain("synap_get_operation");

    held.open();
    for (let i = 0; i < 100; i++) {
      const { rows } = await h.client!.query<{ status: string }>(
        `select status from write_receipts where operation_id = $1`,
        [body.operationId]
      );
      if (rows[0]?.status === "written") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 20));

    const retry = await runToolWithWriteReceipt(call({ text: "a note" }), run);
    expect(text(retry)).toEqual({
      status: "applied",
      id: "e-1",
      writeAck: "duplicate-ignored",
    });
    expect(runs).toBe(1);
  });

  it("the undeclared idempotencyKey pins a capture; reused with other arguments it is refused, nothing written", async () => {
    let runs = 0;
    const run = async (): Promise<CallToolResult> => {
      runs += 1;
      return {
        content: [
          { type: "text", text: JSON.stringify({ status: "applied" }) },
        ],
      };
    };
    await runToolWithWriteReceipt(
      call({ text: "a note", idempotencyKey: "agent-key-0001" }),
      run
    );
    const reused = await runToolWithWriteReceipt(
      call({ text: "another note", idempotencyKey: "agent-key-0001" }),
      run
    );
    expect(reused.isError).toBe(true);
    expect((reused.content[0] as { text: string }).text).toContain(
      "NOTHING WAS CHANGED"
    );
    expect(runs).toBe(1);
  });
});

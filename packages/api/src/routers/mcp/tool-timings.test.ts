/**
 * MCP tool timings (0570): every tools/call that `withToolCallLog` wraps is
 * recorded once per call, under the tool it RAN (the inner tool of
 * `synap_call_tool`), failed unless it ended `ok`; and the flusher writes
 * the per-tool sums, keeping them for the next flush when a write fails; a
 * name the tool registry does not know is counted under `(unknown)`; a flush
 * asked while one is in flight (SIGTERM) also writes what came after it.
 * The upsert that adds across flushes and processes is proven on PGlite in
 * `@synap/database` utils/perf-report.pglite.test.ts.
 */
import { describe, it, expect } from "vitest";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { PerfToolCounter, type PerfToolRow } from "@synap/database";
import { withToolCallLog } from "./tool-call-log.js";
import { createToolTimings, UNKNOWN_TOOL } from "./tool-timings.js";

type Req = { params: { name: string } };

function recorder() {
  const calls: Array<{ tool: string; failed: boolean }> = [];
  return {
    calls,
    record: (tool: string, _ms: number, failed: boolean) => {
      calls.push({ tool, failed });
    },
  };
}

describe("withToolCallLog feeds the tool timings", () => {
  it("records each call once under the tool it ran, failed unless ok", async () => {
    const r = recorder();
    const ok = withToolCallLog<Req, unknown, { isError?: boolean }>(
      async (_req, _extra, line) => {
        line.tool = "synap_find";
        line.via = "synap_call_tool";
        return {};
      },
      {},
      r
    );
    const toolError = withToolCallLog<Req, unknown, { isError?: boolean }>(
      async () => ({ isError: true }),
      {},
      r
    );
    const thrown = withToolCallLog<Req, unknown, { isError?: boolean }>(
      async () => {
        throw new McpError(-32000, "boom");
      },
      {},
      r
    );

    await ok({ params: { name: "synap_call_tool" } }, undefined);
    await toolError({ params: { name: "synap_ask" } }, undefined);
    await expect(
      thrown({ params: { name: "synap_get_entity" } }, undefined)
    ).rejects.toThrow("boom");

    expect(r.calls).toEqual([
      { tool: "synap_find", failed: false },
      { tool: "synap_ask", failed: true },
      { tool: "synap_get_entity", failed: true },
    ]);
  });
});

describe("createToolTimings", () => {
  it("flushes the per-tool sums, and keeps them for the next flush when a write fails", async () => {
    const written: PerfToolRow[][] = [];
    let fail = true;
    const timings = createToolTimings({
      counter: new PerfToolCounter(),
      flush: async (rows) => {
        if (fail) throw new Error("db down");
        written.push(rows);
      },
      intervalMs: 3_600_000,
    });
    timings.record("synap_ask", 100, false);
    timings.record("synap_ask", 50, true);
    timings.stop();

    expect(await timings.flushNow()).toBe(0);
    expect(written).toEqual([]);

    fail = false;
    expect(await timings.flushNow()).toBe(1);
    expect(written[0]).toEqual([
      expect.objectContaining({
        tool: "synap_ask",
        calls: 2,
        failures: 1,
        totalMs: 150,
        maxMs: 100,
      }),
    ]);
    // Drained: nothing written twice.
    expect(await timings.flushNow()).toBe(0);
  });

  it("counts a name the registry does not know under (unknown), a known one under its own", async () => {
    const written: PerfToolRow[][] = [];
    const timings = createToolTimings({
      counter: new PerfToolCounter(),
      flush: async (rows) => {
        written.push(rows);
      },
      intervalMs: 3_600_000,
    });
    timings.record("synap_ask", 10, false);
    timings.record("drop_table_users", 10, false);
    timings.record("x".repeat(500), 10, false);
    timings.stop();
    await timings.flushNow();
    expect(written[0]!.map((r) => [r.tool, r.calls]).sort()).toEqual([
      [UNKNOWN_TOOL, 2],
      ["synap_ask", 1],
    ]);
  });

  it("a flush asked while one is in flight also writes the calls recorded after it started", async () => {
    const written: PerfToolRow[][] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const timings = createToolTimings({
      counter: new PerfToolCounter(),
      flush: async (rows) => {
        written.push(rows);
        if (written.length === 1) await gate;
      },
      intervalMs: 3_600_000,
    });
    timings.record("synap_ask", 10, false);
    timings.stop();
    const first = timings.flushNow(); // in flight, held by the gate
    timings.record("synap_find", 20, false); // after the first drain
    const onShutdown = timings.flushNow();
    release();
    await first;
    await onShutdown;
    expect(written.map((rows) => rows.map((r) => r.tool))).toEqual([
      ["synap_ask"],
      ["synap_find"],
    ]);
  });
});

/**
 * A run that did nothing posts no summary (L1 wave, 21 Dec 2026).
 *
 * Before: every completed run posted "✅ <name> ran — n steps" into its room,
 * also a run that only read, branched and stopped. On the founder's pod that
 * was 11,660 of 14,759 completed runs in 24 h, and run summaries were 14,883 of
 * its 15,330 messages.
 *
 * Driven through the REAL `postRunSummary` door; only its reads are stubbed.
 * The observable is the claim-and-insert transaction: a quiet run never opens
 * it. Failures narrate whatever their steps were.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  Automation,
  AutomationRun,
  AutomationStepRun,
  Channel,
} from "@synap/database/schema";

const h = vi.hoisted(() => ({
  run: null as unknown,
  /** The previous settled run, read by the `changes` gate. */
  previous: null as unknown,
  /** The `where` of that second read. */
  previousWhere: null as unknown,
  reads: 0,
  automation: null as unknown,
  steps: [] as unknown[],
  transaction: null as unknown as (...args: unknown[]) => Promise<unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        // First read: the run itself. A second read is the `changes` gate
        // peeking the previous settled run.
        automationRuns: {
          findFirst: async (query: { where?: unknown }) => {
            if (h.reads++ === 0) return h.run;
            h.previousWhere = query.where;
            return h.previous;
          },
        },
        automations: { findFirst: async () => h.automation },
        automationStepRuns: { findMany: async () => h.steps },
      },
      transaction: (...args: unknown[]) => h.transaction(...args),
    },
  };
});

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { ChannelRepository } from "@synap/database";
import {
  postRunSummary,
  ranWithoutEffect,
} from "../../utils/post-run-summary.js";

const FLOW = {
  nodes: [
    { id: "t", type: "trigger" },
    { id: "route", type: "switch" },
    { id: "wait", type: "delay" },
    { id: "read", type: "entity_read" },
    { id: "write", type: "output" },
    { id: "call", type: "fetch" },
    { id: "each", type: "loop" },
  ],
  edges: [],
};

const step = (
  nodeId: string,
  status: AutomationStepRun["status"]
): Pick<AutomationStepRun, "nodeId" | "status"> => ({ nodeId, status });

describe("ranWithoutEffect", () => {
  it("a run that read, branched or waited, and skipped the rest, did nothing", () => {
    expect(
      ranWithoutEffect(
        [
          step("route", "completed"),
          step("wait", "completed"),
          step("read", "completed"),
          step("write", "skipped"),
          step("call", "skipped"),
        ],
        FLOW
      )
    ).toBe(true);
    expect(ranWithoutEffect([], FLOW)).toBe(true);
  });

  it("a loop is an effect: its body runs inside it and is then recorded skipped", () => {
    expect(
      ranWithoutEffect(
        [step("each", "completed"), step("write", "skipped")],
        FLOW
      )
    ).toBe(false);
  });

  it("a step that writes or reaches outside, once completed, is an effect", () => {
    expect(
      ranWithoutEffect(
        [step("route", "completed"), step("write", "completed")],
        FLOW
      )
    ).toBe(false);
    expect(ranWithoutEffect([step("call", "completed")], FLOW)).toBe(false);
  });

  it("an unclear run is narrated: a node the flow no longer has, or a step not settled", () => {
    expect(ranWithoutEffect([step("gone", "completed")], FLOW)).toBe(false);
    expect(ranWithoutEffect([step("route", "completed")], null)).toBe(false);
    expect(ranWithoutEffect([step("route", "failed")], FLOW)).toBe(false);
    expect(ranWithoutEffect([step("route", "running")], FLOW)).toBe(false);
  });
});

describe("postRunSummary: a run that did nothing posts nothing", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    h.transaction = vi.fn(async () => undefined);
    h.previous = null;
    h.reads = 0;
    vi.spyOn(
      ChannelRepository.prototype,
      "ensureAutomationRunChannel"
    ).mockResolvedValue({ id: "room-1" } as Channel);
    h.automation = {
      id: "auto-1",
      name: "A pull request moves its change",
      createdBy: "owner-1",
      triggerConfig: null,
      metadata: {},
      flowDefinition: FLOW,
    } as unknown as Automation;
  });

  const runWith = (
    status: AutomationRun["status"],
    definitionSnapshot: unknown = null
  ): AutomationRun =>
    ({
      definitionSnapshot,
      id: "run-1",
      automationId: "auto-1",
      status,
      summaryMessageId: null,
      stepsCompleted: 1,
      stepsFailed: status === "failed" ? 1 : 0,
      startedAt: new Date("2026-12-21T01:00:00Z"),
      completedAt: new Date("2026-12-21T01:00:01Z"),
      subjectEntityId: null,
      workspaceId: "ws-1",
      triggerPayload: {},
    }) as unknown as AutomationRun;

  it("a completed run that only branched and skipped the rest: no message", async () => {
    h.run = runWith("completed");
    h.steps = [step("route", "completed"), step("write", "skipped")];
    await postRunSummary("run-1");
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("a completed run that wrote: its summary is posted", async () => {
    h.run = runWith("completed");
    h.steps = [step("route", "completed"), step("write", "completed")];
    await postRunSummary("run-1");
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("a loop whose body wrote is narrated (the body's rows are skipped)", async () => {
    h.run = runWith("completed");
    h.steps = [step("each", "completed"), step("write", "skipped")];
    await postRunSummary("run-1");
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("classifies against the flow that RAN: a node since retyped to a switch still wrote", async () => {
    // Live flow: "write" is now a switch. The run's snapshot: it was an output.
    (h.automation as Automation).flowDefinition = {
      nodes: [{ id: "write", type: "switch" }],
      edges: [],
    } as never;
    h.run = runWith("completed", {
      version: 1,
      flowDefinition: { nodes: [{ id: "write", type: "output" }], edges: [] },
    });
    h.steps = [step("write", "completed")];
    await postRunSummary("run-1");
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("changes mode: the first success after a failure is narrated even when it did nothing", async () => {
    (h.automation as Automation).metadata = {
      narrationMode: "changes",
    } as never;
    h.run = runWith("completed");
    h.previous = { status: "failed" };
    h.steps = [step("route", "completed"), step("write", "skipped")];
    await postRunSummary("run-1");
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("default mode: the first success after a failure is narrated even when it did nothing", async () => {
    h.run = runWith("completed");
    h.previous = { status: "failed" };
    h.steps = [step("route", "completed"), step("write", "skipped")];
    await postRunSummary("run-1");
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("a recovery says so, in its text, with or without an effect; a plain success does not", async () => {
    const posted: string[] = [];
    h.transaction = (async (write: (tx: unknown) => Promise<unknown>) =>
      write({
        update: () => ({
          set: () => ({
            where: () => ({ returning: async () => [{ id: "run-1" }] }),
          }),
        }),
        insert: () => ({
          values: async (v: { content: string }) => void posted.push(v.content),
        }),
      })) as never;
    for (const [previous, node] of [
      ["failed", "route"],
      ["failed", "write"],
      ["completed", "write"],
    ] as const) {
      h.reads = 0;
      h.previous = { status: previous };
      h.run = runWith("completed");
      h.steps = [step(node, "completed")];
      await postRunSummary("run-1");
    }
    expect(posted).toHaveLength(3);
    expect(posted[0]).toContain(" recovered — ");
    expect(posted[1]).toContain(" recovered — ");
    expect(posted[2]).toContain(" ran — ");
  });

  it("looks past a cancelled run for the one that says whether it recovered", async () => {
    h.run = runWith("completed");
    h.steps = [step("write", "completed")];
    await postRunSummary("run-1");
    expect(new PgDialect().sqlToQuery(h.previousWhere as SQL).params).toContain(
      "cancelled"
    );
  });

  it("default mode: a success that did nothing after a success stays quiet", async () => {
    h.run = runWith("completed");
    h.previous = { status: "completed" };
    h.steps = [step("route", "completed"), step("write", "skipped")];
    await postRunSummary("run-1");
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it("a failed run is narrated even when it wrote nothing", async () => {
    h.run = runWith("failed");
    h.steps = [step("route", "failed")];
    await postRunSummary("run-1");
    expect(h.transaction).toHaveBeenCalledTimes(1);
  });

  it("tells the channel that triggered it no error text and no record's name; its owner's feed keeps both", async () => {
    const posted: string[] = [];
    h.transaction = (async (write: (tx: unknown) => Promise<unknown>) =>
      write({
        update: () => ({
          set: () => ({
            where: () => ({ returning: async () => [{ id: "run-1" }] }),
          }),
        }),
        insert: () => ({
          values: async (v: unknown) => void posted.push(JSON.stringify(v)),
        }),
      })) as never;
    const post = async (channelId?: string) => {
      h.reads = 0;
      (h.automation as Automation).triggerConfig = (
        channelId ? { channelId } : null
      ) as never;
      h.run = { ...runWith("failed"), errorMessage: "Dupin has no address" };
      h.steps = [
        {
          ...step("write", "completed"),
          output: { status: "created", entityId: "e-1", title: "Dupin" },
        },
        { ...step("call", "failed"), errorMessage: "Dupin has no address" },
      ];
      await postRunSummary("run-1");
    };
    await post("shared-room");
    await post();
    expect(posted).toHaveLength(2);
    expect(posted[0]).toContain("failed at step");
    expect(posted[0]).not.toContain("Dupin");
    expect(posted[1]).toContain("Dupin has no address");
  });
});

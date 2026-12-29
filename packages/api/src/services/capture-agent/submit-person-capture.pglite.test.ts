/**
 * submitPersonCapture on PGlite: the words are stored FIRST and ONCE, the plan
 * waits as a proposal, and every way structuring can fail keeps the words with
 * the degraded marker (real reason) the sweep reads.
 *
 * Real: `stageIntakeSource`, `markIntakeSourceDegraded`, the documents table,
 * the sweep's reason list. Stubbed: the structurer (the IS boundary, injected
 * as `structure`), `submitCaptureGraph` (its own suites own the proposal; here
 * we pin THAT it is called, with the stored source id, and nothing is
 * applied), `@synap/storage`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/storage", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storage: {
    buildPath: () => "unused",
    upload: async () => ({ url: "mem://x", path: "x", size: 0 }),
    downloadBuffer: async () => Buffer.from(""),
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: { documents: actual.documents as never },
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});

const submitCaptureGraph = vi.hoisted(() => vi.fn());
vi.mock("./submit-capture-graph.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  submitCaptureGraph,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { documents, documentVersions } from "@synap/database";
import { AI_UNAVAILABLE_DEGRADED_REASONS } from "./capture-degraded-guidance.js";
import {
  PersonCaptureNotStoredError,
  submitPersonCapture,
} from "./submit-person-capture.js";

const USER = "user-a";
const TEXT = "met Dana about the lease, follow up Friday";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
const ddlFor = (table: PgTable) => {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
};
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const sources = async () =>
  (
    await q<{ id: string; metadata: { intakeSource: Record<string, any> } }>(
      `select id, metadata from documents where metadata ? 'intakeSource'`
    )
  ).rows;

const PLAN = {
  proposals: [{ tempId: "e1", profileSlug: "note", title: "Dana lease" }],
  relations: [],
  sessionId: "11111111-1111-4111-8111-111111111111",
};

const run = (structure: (i: any) => Promise<unknown>, over = {}) =>
  submitPersonCapture({
    userId: USER,
    workspaceId: null,
    input: { text: TEXT },
    structure,
    ...over,
  });

describe("submitPersonCapture", () => {
  beforeAll(async () => {
    for (const t of [documents, documentVersions])
      await h.client!.exec(ddlFor(t));
  });
  beforeEach(async () => {
    await q(`delete from documents`);
    submitCaptureGraph.mockReset();
    submitCaptureGraph.mockResolvedValue({
      proposalId: "p1",
      applied: false,
      scope: { sessionId: PLAN.sessionId },
      writeReceipt: { state: "pending" },
    });
  });

  it("stores the words once, before structuring, hands the row to the structurer and files ONE waiting proposal", async () => {
    let storedWhenStructuring = 0;
    const structure = vi.fn(async (_i: any) => {
      storedWhenStructuring = (await sources()).length;
      return { ...PLAN };
    });
    const out = await run(structure);
    expect(storedWhenStructuring).toBe(1); // stored FIRST
    const rows = await sources();
    expect(rows).toHaveLength(1); // exactly once
    expect(structure.mock.calls[0]![0].sourceDocumentId).toBe(rows[0]!.id);
    expect(rows[0]!.metadata.intakeSource.degraded).toBeUndefined();
    expect(out.kind).toBe("filed");
    expect(submitCaptureGraph).toHaveBeenCalledTimes(1);
    const filed = submitCaptureGraph.mock.calls[0]![0];
    expect(filed.sourceDocumentIds).toEqual([rows[0]!.id]);
    // The pod files; it never applies: no agent key, so a pending proposal.
    expect(filed.agentUserId).toBeUndefined();
    expect(out.kind === "filed" && out.graph.applied).toBe(false);
  });

  it("credits empty (structurer answers degraded): kept as typed, marker carries the real reason, the sweep can pick it", async () => {
    const out = await run(async () => ({
      degraded: true,
      degradedReason: "credits_empty",
      degradedDetail: {
        failureClass: "credits_empty",
        cause: "http",
        attempts: 1,
      },
      proposals: [{ tempId: "e1", profileSlug: "note", title: "x" }],
    }));
    expect(out.kind).toBe("not_filed");
    expect(out.kind === "not_filed" && out.ai?.kind).toBe("credits_empty");
    expect(submitCaptureGraph).not.toHaveBeenCalled();
    const rows = await sources();
    expect(rows).toHaveLength(1);
    const marker = rows[0]!.metadata.intakeSource.degraded;
    expect(marker.reason).toBe("credits_empty");
    expect(marker.agentUserId).toBeNull();
    expect(AI_UNAVAILABLE_DEGRADED_REASONS).toContain(marker.reason);
  });

  it("paused AI and out-of-credits stay distinct", async () => {
    const paused = await run(async () => ({
      degraded: true,
      degradedReason: "llm_budget_exceeded",
    }));
    expect(paused.kind === "not_filed" && paused.ai?.kind).toBe(
      "budget_paused"
    );
  });

  it("rate limit (the structurer throws): words kept, marked for the sweep, answer says why", async () => {
    const error = new TRPCError({
      code: "TOO_MANY_REQUESTS",
      message: "Please wait 30 seconds.",
    });
    const out = await run(async () => {
      throw error;
    });
    expect(out.kind).toBe("structure_failed");
    if (out.kind !== "structure_failed") return;
    expect(out.error).toBe(error);
    expect(out.ai.kind).toBe("unknown");
    expect(out.ai.message).toContain("30 seconds");
    const [row] = await sources();
    expect(row!.id).toBe(out.sourceDocumentId);
    expect(AI_UNAVAILABLE_DEGRADED_REASONS).toContain(
      row!.metadata.intakeSource.degraded.reason
    );
    expect(submitCaptureGraph).not.toHaveBeenCalled();
  });

  it("timeout and a plain throw: words kept, marker is the transient reason", async () => {
    for (const err of [new Error("structure timeout"), new Error("boom")]) {
      await q(`delete from documents`);
      const out = await run(async () => {
        throw err;
      });
      expect(out.kind).toBe("structure_failed");
      const rows = await sources();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.metadata.intakeSource.degraded.reason).toBe(
        "is_invalid_response"
      );
    }
  });

  it("an out-of-credits refusal thrown by the structurer keeps the words with that state", async () => {
    const out = await run(async () => {
      throw Object.assign(new Error("402"), {
        status: 402,
        failure: { code: "credits_empty", action: "top_up" },
      });
    });
    expect(out.kind).toBe("structure_failed");
    if (out.kind !== "structure_failed") return;
    expect(out.ai.kind).toBe("credits_empty");
    expect((await sources())[0]!.metadata.intakeSource.degraded.reason).toBe(
      "credits_empty"
    );
  });

  it("storage failing THROWS and structuring never runs (never claims kept)", async () => {
    const structure = vi.fn(async (_i: any) => PLAN);
    await expect(
      run(structure, { database: {} as never })
    ).rejects.toBeInstanceOf(PersonCaptureNotStoredError);
    expect(structure).not.toHaveBeenCalled();
    expect(submitCaptureGraph).not.toHaveBeenCalled();
  });

  it("a plan that cannot be filed: the words stay, marked for the sweep, and the outcome never reads as lost", async () => {
    submitCaptureGraph.mockRejectedValueOnce(new Error("db down"));
    const out = await run(async () => ({ ...PLAN }));
    const rows = await sources();
    expect(rows).toHaveLength(1);
    expect(out).toMatchObject({
      kind: "filing_failed",
      sourceDocumentId: rows[0]!.id,
    });
    expect(rows[0]!.metadata.intakeSource.degraded).toMatchObject({
      reason: "is_invalid_response",
      failureClass: "filing_failed",
    });
  });

  it("a question from the structurer files nothing and leaves the words stored once", async () => {
    const out = await run(async () => ({
      proposals: [],
      relations: [],
      followUp: "Which Dana?",
      sessionId: PLAN.sessionId,
    }));
    expect(out.kind === "not_filed" && out.ai).toBeNull();
    expect(submitCaptureGraph).not.toHaveBeenCalled();
    expect(await sources()).toHaveLength(1);
  });
});

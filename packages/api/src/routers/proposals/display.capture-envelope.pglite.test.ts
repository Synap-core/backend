/**
 * READ time — a capture graph's review lists no envelope key as a change.
 * The row is the pod's real `import.graph` capture (proposal 73537ae8, 29 Nov
 * 2026): its review listed "Homes", "Bindings" and "GraphSource" as fields
 * under the graph. A composite's content IS its `operations`, drawn whole as
 * `review.graph`; the rest of its envelope is transport. Through the real
 * `enrichProposalsForDisplay` on PGlite. A flat entity create still lists its
 * own properties: only the composite's envelope is dropped.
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
  return { ...actual, db: drizzle(client) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { enrichProposalsForDisplay } from "./display.js";

const VIEWER = "viewer-1";
const OTHER = "other-1";
const WS_SEEN = randomUUID();
const WS_HIDDEN = randomUUID();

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
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into workspaces (id, name, owner_id) values ($1,'Foundation',$3),($2,'Hidden WS',$4)`,
    [WS_SEEN, WS_HIDDEN, VIEWER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS_SEEN, VIEWER]
  );
});

function row(proposalType: string, data: Record<string, unknown>) {
  const now = new Date();
  return {
    id: randomUUID(),
    status: "pending",
    proposalType,
    targetType: "entity",
    targetId: randomUUID(),
    data,
    workspaceId: WS_SEEN,
    projectId: null,
    threadId: null,
    sessionId: null,
    correlationId: null,
    agentUserId: null,
    subjectUserId: VIEWER,
    createdBy: VIEWER,
    reviewedBy: null,
    createdAt: now,
    updatedAt: now,
  } as never;
}

type Review = {
  changes: Array<{ path: string; after?: unknown }>;
  graph?: { entities: Array<{ title: string; propertyCount: number }> };
};
async function reviewOf(r: never): Promise<Review> {
  const [out] = await enrichProposalsForDisplay([r], VIEWER);
  return (out as unknown as { review: Review }).review;
}

const DECISION = {
  summary: "Pod admin keeps session pages",
  rationale: "Every /open link lands there",
  alternatives: "Send them to the app",
  decisionStatus: "accepted",
};

describe("a capture graph lists no envelope key as a change", () => {
  it("the capture envelope (homes, bindings, graphSource…) is not a change; its records are in the graph", async () => {
    const review = await reviewOf(
      row("import.graph", {
        homes: { podWide: 1, byProject: {}, multiHome: false, byWorkspace: {} },
        source: "agent",
        summary: "Founder decisions",
        bindings: [],
        operations: [
          {
            op: "create_entity",
            ref: "e0",
            title: "Pod admin keeps session and goal pages",
            profileSlug: "decision",
            properties: DECISION,
          },
        ],
        graphSource: "capture",
        // No `correlationId` / `requestedEventId`: a correlation id makes the
        // page read the event store, which is not on PGlite (and both are
        // already infra keys of the flat walk).
        sessionSource: "derived",
        duplicateCheck: { status: "clear", subject: "entity", candidates: [] },
        idempotencyKey: "k-1",
        // A loop's own facts ride the same envelope (`filedByPod.data`).
        replanOf: randomUUID(),
      })
    );
    expect(review.changes).toEqual([]);
    expect(review.graph?.entities).toEqual([
      expect.objectContaining({
        title: "Pod admin keeps session and goal pages",
        propertyCount: 4,
      }),
    ]);
  });

  it("a flat entity create still lists its own properties", async () => {
    const review = await reviewOf(
      row("entity.create", {
        targetType: "entity",
        changeType: "create",
        data: {
          title: "Pod admin keeps session and goal pages",
          profileSlug: "decision",
          properties: DECISION,
        },
      })
    );
    expect(review.graph).toBeUndefined();
    expect(review.changes.map((c) => c.path)).toEqual(
      expect.arrayContaining([
        "properties.summary",
        "properties.rationale",
        "properties.alternatives",
        "properties.decisionStatus",
      ])
    );
  });
});

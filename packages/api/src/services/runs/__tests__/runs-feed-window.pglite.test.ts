/**
 * THE RUNS FEED WINDOW — the events-backed feeds (direct capability runs,
 * refused agent writes) read the last `RUNS_FEED_WINDOW_MS` (30 days, founder
 * decision 3ecea0df) and no further, through `readEvents`; `since` widens it.
 * The floor is `since ?? now - window` on EVERY page: a page cursor is only an
 * upper bound, so paging neither skips nor adds events.
 *
 * Real SQL on PGlite (as the session-lens sibling): each assertion is about
 * which rows the engine returns. The `events` table is a plain table here, so
 * this proves the predicate, never the chunk pruning.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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
import {
  proposals,
  events,
  workspaces,
  workspaceMembers,
  apiKeys,
  podMembers,
  users,
  projectMembers,
  boxRuns,
  hostJobs,
} from "@synap/database/schema";
import {
  getRun,
  listRuns,
  listRunsPage,
  RUNS_FEED_WINDOW_MS,
} from "../index.js";
import { DAY_MS } from "@synap-core/types/time";
import {
  AGENT_WRITE_EVENT_KIND,
  REFUSED_OUTCOME,
} from "../../../lib/run-event-kinds.js";

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

/** Minimal DDL derived from the REAL Drizzle table config — never hand-written,
 *  so a schema column this reader depends on cannot go missing from the fixture
 *  while the test still passes. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const raw = c.getSQLType();
    const isArray = raw.endsWith("[]");
    const base = raw.replace(/\[\]$/, "").replace(/\(.*\)/, "");
    const type =
      /^(text|uuid|jsonb|boolean|integer|timestamp with time zone|timestamp)$/.test(
        base
      )
        ? base
        : "text";
    let def = "";
    if (c.hasDefault) {
      const d = c.default;
      if (isArray) def = " default '{}'";
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (typeof d === "string")
        def = ` default '${d.replace(/'/g, "''")}'`;
      else if (d && typeof d === "object" && !("queryChunks" in d))
        def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
      else if (type === "uuid") def = " default gen_random_uuid()";
      else if (type.startsWith("timestamp")) def = " default now()";
    }
    return `"${c.name}" ${type}${isArray ? "[]" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const USER = "user-runs-window";
const ago = (days: number) =>
  new Date(Date.now() - days * DAY_MS).toISOString();

const ids = (runs: Array<{ id: string }>) => runs.map((r) => r.id).sort();

const CORR_INSIDE = randomUUID();
const CORR_OUTSIDE = randomUUID();
const REFUSED_INSIDE = randomUUID();
const REFUSED_OUTSIDE = randomUUID();

async function insertEvent(
  correlationId: string,
  timestamp: string,
  data: object
) {
  await h.client!.query(
    `insert into events (id, timestamp, subject_type, subject_id, type,
       user_id, correlation_id, data)
     values (gen_random_uuid(), $1, 'ai_decision', gen_random_uuid(),
       'ai_decision.completed', $2, $3, $4::jsonb)`,
    [timestamp, USER, correlationId, JSON.stringify(data)]
  );
}

const capabilityRun = {
  kind: "capability_run",
  verbId: "v",
  runResult: { ok: 1 },
};
const refusedWrite = {
  kind: AGENT_WRITE_EVENT_KIND,
  outcome: REFUSED_OUTCOME,
  writeAction: "create",
  subjectType: "entity",
};

beforeAll(async () => {
  for (const t of [
    workspaces,
    workspaceMembers,
    apiKeys,
    proposals,
    events,
    podMembers,
    users,
    projectMembers,
    boxRuns,
    hostJobs,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
  await h.client!.exec(
    `insert into users (id, email) values ('${USER}', '${USER}@example.test')`
  );
});

beforeEach(async () => {
  await h.client!.exec(`delete from events;`);
  await insertEvent(CORR_INSIDE, ago(5), capabilityRun);
  await insertEvent(CORR_OUTSIDE, ago(40), capabilityRun);
  await insertEvent(REFUSED_INSIDE, ago(5), refusedWrite);
  await insertEvent(REFUSED_OUTSIDE, ago(40), refusedWrite);
});

describe("runs feed window", () => {
  it("the window is 30 days", () => {
    expect(RUNS_FEED_WINDOW_MS).toBe(30 * DAY_MS);
  });

  it("direct capability runs: one inside the window is kept, one outside is excluded", async () => {
    const runs = await listRuns({ userId: USER, flowType: "capability" });
    expect(ids(runs)).toEqual([CORR_INSIDE]);
  });

  it("refused agent writes: one inside the window is kept, one outside is excluded", async () => {
    const runs = await listRuns({ userId: USER, flowType: "agent_write" });
    expect(ids(runs)).toEqual([REFUSED_INSIDE]);
  });

  it("`since` widens the feed to older events", async () => {
    const since = new Date(Date.now() - 60 * DAY_MS);
    const cap = await listRuns({ userId: USER, flowType: "capability", since });
    expect(ids(cap)).toEqual(ids([{ id: CORR_INSIDE }, { id: CORR_OUTSIDE }]));
    const refused = await listRuns({
      userId: USER,
      flowType: "agent_write",
      since,
    });
    expect(ids(refused)).toEqual(
      ids([{ id: REFUSED_INSIDE }, { id: REFUSED_OUTSIDE }])
    );
  });

  it("`since` can also narrow the feed", async () => {
    const since = new Date(Date.now() - 2 * DAY_MS);
    const cap = await listRuns({ userId: USER, flowType: "capability", since });
    expect(cap).toEqual([]);
  });

  it("a cursor page walks back from the cursor, with `since` as the floor", async () => {
    const first = await listRunsPage({
      userId: USER,
      flowType: "capability",
      limit: 1,
    });
    expect(ids(first.runs)).toEqual([CORR_INSIDE]);
    const withOlder = await listRunsPage({
      userId: USER,
      flowType: "capability",
      limit: 1,
      since: new Date(Date.now() - 60 * DAY_MS),
    });
    expect(ids(withOlder.runs)).toEqual([CORR_INSIDE]);
    expect(withOlder.nextCursor).toBeTruthy();
    const second = await listRunsPage({
      userId: USER,
      flowType: "capability",
      limit: 1,
      since: new Date(Date.now() - 60 * DAY_MS),
      cursor: withOlder.nextCursor!,
    });
    expect(ids(second.runs)).toEqual([CORR_OUTSIDE]);
  });

  it("a lookup by run id still finds an event older than the window", async () => {
    const detail = await getRun({
      userId: USER,
      flowType: "capability",
      id: CORR_OUTSIDE,
    });
    expect(detail?.run.id).toBe(CORR_OUTSIDE);
  });

  it("the detail of a run reads its events from a day before the run's start", async () => {
    // Same correlation id as the 40-day-old run: one event 1 hour before its
    // start (inside the lead) and one 10 days before (outside it).
    await insertEvent(CORR_OUTSIDE, ago(40 + 1 / 24), { kind: "lead_inside" });
    await insertEvent(CORR_OUTSIDE, ago(50), { kind: "lead_outside" });
    const detail = await getRun({
      userId: USER,
      flowType: "capability",
      id: CORR_OUTSIDE,
    });
    const kinds = detail?.activity.map((a) => a.kind) ?? [];
    expect(kinds).toContain("lead_inside");
    expect(kinds).not.toContain("lead_outside");
  });

  it("a page cursor is only an upper bound: paging shows an in-horizon event exactly once and none outside it", async () => {
    await h.client!.exec(`delete from events; delete from proposals;`);
    const E10 = randomUUID();
    const E20 = randomUUID();
    const E35 = randomUUID();
    const E40 = randomUUID();
    const P50 = randomUUID();
    await insertEvent(E10, ago(10), capabilityRun);
    await insertEvent(E20, ago(20), capabilityRun);
    await insertEvent(E35, ago(35), capabilityRun);
    await insertEvent(E40, ago(40), capabilityRun);
    // A TABLE-ledger run older than every event: the page that ends on it is
    // the one a cursor-anchored floor used to move the events window under.
    await h.client!.query(
      `insert into proposals (id, proposal_type, target_type, target_id, status,
         correlation_id, session_id, workspace_id, project_id, created_at, reviewed_at, data)
       values ($1,'capability.run','capability','t','approved',$2,null,null,null,$3,$3,$4::jsonb)`,
      [
        P50,
        randomUUID(),
        ago(50),
        JSON.stringify({ verbId: "v", runResult: { ok: 1 } }),
      ]
    );
    const label: Record<string, string> = {
      [E10]: "E10",
      [E20]: "E20",
      [E35]: "E35",
      [E40]: "E40",
      [P50]: "P50",
    };
    const flat = await listRuns({
      userId: USER,
      flowType: "capability",
      limit: 10,
    });
    expect(flat.map((r) => label[r.id] ?? r.id)).toEqual(["DIAG"]);
    const walk = async (since?: Date) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const page = await listRunsPage({
          userId: USER,
          flowType: "capability",
          limit: 1,
          ...(since ? { since } : {}),
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...page.runs.map((r) => label[r.id] ?? r.id));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      return seen;
    };
    // Default horizon: the 10d and 20d events, once each, then the table row.
    // The 35d and 40d events are outside it on EVERY page.
    expect(await walk()).toEqual(["E10", "E20", "P50"]);
    // `since` = 60d widens the horizon on every page, same single pass.
    expect(await walk(new Date(Date.now() - 60 * DAY_MS))).toEqual([
      "E10",
      "E20",
      "E35",
      "E40",
      "P50",
    ]);
  });

  it("the start hint bounds the events read of one run's detail", async () => {
    // The 40d-old run: a hint near its real start still finds it ...
    const found = await getRun({
      userId: USER,
      flowType: "capability",
      id: CORR_OUTSIDE,
      startedAt: new Date(ago(40)),
    });
    expect(found?.run.id).toBe(CORR_OUTSIDE);
    // ... and a hint that places the start 5 days ago reads from 6 days ago,
    // which the 40d-old event is outside of: the hint, not the epoch, bounds it.
    const bounded = await getRun({
      userId: USER,
      flowType: "capability",
      id: CORR_OUTSIDE,
      startedAt: new Date(ago(5)),
    });
    expect(bounded).toBeNull();
  });
});

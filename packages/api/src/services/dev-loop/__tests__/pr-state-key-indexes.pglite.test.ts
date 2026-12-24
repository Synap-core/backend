/**
 * The PR-state read probes the dev facts by their keys (migration 0522,
 * finding 274f6225), never every fact of a type.
 *
 * Driven through the REAL statements: `readPullRequestStates` runs on PGlite
 * (every table, the reader's real event floor), its two `events` statements
 * are captured as drizzle sends them, the REAL migration files create the
 * indexes (0474's type index too, as on a pod), and each statement's GENERIC
 * plan (`EXPLAIN (GENERIC_PLAN)`: postgres.js prepares, and a prepared
 * statement may fall back to it) must use the key indexes.
 *
 * Each row rules out a wrong outcome:
 *  - the PR facts statement uses `idx_events_dev_pr_key`;
 *  - the CI follow-up statement uses `idx_events_dev_run_pr_key` (a run that
 *    names the PR) AND `idx_events_dev_sha7` (a run on the PR's head sha).
 *    Negative control: the previous read (`repo IN (...) AND pr IN (...)`, a
 *    sha cut to a BOUND length) is red here: neither expression is the
 *    index's, so the planner cannot use it;
 *  - the migration, the baseline and the drizzle schema spell each index the
 *    same, and the read uses that spelling (rules out an index that drifts
 *    from its read: the planner matches the expression exactly).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  // Every statement drizzle sends, as sent (the seam this test reads).
  const query = client.query.bind(client);
  (client as unknown as { query: typeof query }).query = ((
    sql: string,
    ...rest: unknown[]
  ) => {
    h.sent.push(sql);
    return (query as (...a: unknown[]) => unknown)(sql, ...rest);
  }) as typeof query;
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { DEV_LOOP_EVENT_TYPES as T } from "@synap-core/types";
import { events } from "@synap/database/schema";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../../__tests__/pglite-ddl.js";
import { pullRequestKey, readPullRequestStates } from "../pr-state.js";

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../database/migrations"
);
const read = (f: string) => readFileSync(join(MIGRATIONS, f), "utf8");
const M0522 = read("0522_events_dev_fact_keys.sql");
const M0474 = read("0474_events_type_timestamp_index.sql");
const BASELINE = read("0000_baseline_schema.sql");
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

const KEY_INDEXES = [
  "idx_events_dev_pr_key",
  "idx_events_dev_run_pr_key",
  "idx_events_dev_sha7",
] as const;

/** The whole CREATE INDEX statement of one index in a migration file. */
function createIndex(file: string, name: string): string {
  const m = file.match(
    new RegExp(`CREATE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?;`)
  );
  expect(m, `the CREATE INDEX of ${name}`).toBeTruthy();
  return flat(m![0]);
}

const OWNER = "owner-keys";
const WS = randomUUID();
const REPO = "Synap-core/backend";
const HEAD = "d7e01700a5f860ea52015459760c2a4061be5d7d";
const MERGE = "a2dd31c0d5f860ea52015459760c2a4061be5d7d";
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function event(type: string, min: number, data: object) {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
     values ($1, $2, $3, $4, 'pull_request', $5::jsonb, $6, $7)`,
    [
      randomUUID(),
      new Date(Date.UTC(2026, 11, 10, 10, min)).toISOString(),
      type,
      randomUUID(),
      JSON.stringify(data),
      OWNER,
      WS,
    ]
  );
}

let factsRead = "";
let followUpRead = "";

beforeAll(async () => {
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await h.client!.exec(M0474);
  await h.client!.exec(M0522);
  await q(`insert into users (id, user_type, name) values ($1,'human','O')`, [
    OWNER,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  // Opened on HEAD and merged as MERGE: the follow-up read then asks the
  // runs by PR, by head sha, and the deploys of the merge.
  await event(T.prOpened, 1, { repo: REPO, number: 7, sha: HEAD });
  await event(T.ciFinished, 2, {
    repo: REPO,
    sha: HEAD,
    pr: 7,
    status: "success",
    workflow: "CI",
  });
  await event(T.prMerged, 3, {
    repo: REPO,
    number: 7,
    sha: MERGE,
    intoDefault: true,
  });
  await event(T.deployed, 4, { target: "pod.example", sha: MERGE });
  // Other PRs' facts and runs, as on a pod (14 Dec 2026: ~900 PR facts and
  // ~8,900 runs in the open chunk), then ANALYZE: with real statistics a type
  // matches many rows and a key few, so the plan shows which index the read
  // can probe when the type index is there too.
  for (let i = 0; i < 300; i++) {
    const sha = randomUUID().replace(/-/g, "");
    await event(T.ciFinished, 5, {
      repo: REPO,
      sha,
      pr: 1000 + i,
      status: "success",
      workflow: "CI",
    });
    if (i % 3 === 0) {
      await event(T.prOpened, 5, { repo: REPO, number: 1000 + i, sha });
    }
  }
  await h.client!.exec("ANALYZE events");

  h.sent = [];
  const states = await readPullRequestStates(
    [{ repo: REPO, number: 7 }],
    { userId: OWNER, roster: false },
    undefined,
    { since: new Date(Date.UTC(2026, 11, 1)) }
  );
  // Non-vacuity: the read folded the PR from both statements.
  expect(states.get(pullRequestKey({ repo: REPO, number: 7 }))).toMatchObject({
    state: "merged",
    checks: "passed",
    deployed: true,
  });
  const reads = h.sent.filter((s) => /from "events"/.test(s));
  factsRead = reads.find((s) => s.includes("->>'number'")) ?? "";
  followUpRead = reads.find((s) => s.includes("->>'pr'")) ?? "";
});

async function genericPlan(statement: string): Promise<string> {
  // An empty-ish table: make a scan unattractive so the plan shows whether
  // an index is USABLE at all (an expression or predicate it cannot match
  // leaves it out). The simple protocol keeps the $n placeholders unbound,
  // which is what GENERIC_PLAN plans.
  await h.client!.exec("SET enable_seqscan = off");
  try {
    const [plan] = (await h.client!.exec(
      `EXPLAIN (GENERIC_PLAN) ${statement}`
    )) as Array<{ rows: Array<{ "QUERY PLAN": string }> }>;
    return plan!.rows.map((r) => r["QUERY PLAN"]).join("\n");
  } finally {
    await h.client!.exec("RESET enable_seqscan");
  }
}

describe("the PR-state read probes the dev facts by key (0522)", () => {
  it("captured both real statements (non-vacuity)", () => {
    expect(factsRead).toContain('"timestamp" >=');
    expect(followUpRead).toContain('"timestamp" >=');
  });

  it("the PR facts statement's generic plan uses idx_events_dev_pr_key", async () => {
    const plan = await genericPlan(factsRead);
    expect(plan, plan).toContain("idx_events_dev_pr_key");
  });

  it("the CI follow-up statement's generic plan uses the run-PR and the sha indexes", async () => {
    const plan = await genericPlan(followUpRead);
    expect(plan, plan).toContain("idx_events_dev_run_pr_key");
    expect(plan, plan).toContain("idx_events_dev_sha7");
  });

  it("the migration, the baseline and the drizzle schema spell each index the same", () => {
    const declared = getTableConfig(events).indexes;
    const dialect = new PgDialect();
    for (const name of KEY_INDEXES) {
      const migration = createIndex(M0522, name);
      expect(createIndex(BASELINE, name)).toBe(migration);
      const index = declared.find((i) => i.config.name === name);
      expect(index, `${name} declared on the drizzle table`).toBeTruthy();
      // The drizzle expression, as a migration spells it (unqualified).
      const [expr] = index!.config.columns as unknown as Parameters<
        typeof dialect.sqlToQuery
      >[0][];
      const spelled = flat(dialect.sqlToQuery(expr!).sql).replace(
        /"events"\./g,
        ""
      );
      expect(migration, name).toContain(`"events" (${spelled}, "timestamp")`);
    }
  });

  it("the read sends each index's expression verbatim", () => {
    expect(factsRead).toContain(
      `(lower("events"."data"->>'repo') || '#' || ("events"."data"->>'number'))`
    );
    expect(followUpRead).toContain(
      `(lower("events"."data"->>'repo') || '#' || ("events"."data"->>'pr'))`
    );
    expect(followUpRead).toContain(`(lower(left("events"."data"->>'sha', 7)))`);
  });
});

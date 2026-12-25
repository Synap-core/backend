/**
 * `runs_query` gives a run's and a step's error as a stable reason code, never
 * as its text: the step's reader is the whole space, and an error text is run
 * content, which follows its reader's rights (`runContentFor`, @synap/api).
 *
 * Real: `executeRunsQueryStep` and its floor, on PGlite.
 */
import { expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../../../api/src/__tests__/pglite-ddl.js";
import { CONTENT_NOT_SHOWN } from "../../utils/run-error-shown.js";
import { executeRunsQueryStep } from "./ledger-query.js";

it.each([
  ["Dupin has no address", CONTENT_NOT_SHOWN],
  ["daily_cap_reached", "daily_cap_reached"],
])("%s", async (stored, given) => {
  await h.client!.exec(
    pgliteAllTablesDdl().replaceAll(
      "create table ",
      "create table if not exists "
    )
  );
  const [space, rule, run] = [randomUUID(), randomUUID(), randomUUID()];
  await h.client!.query(
    `insert into automations (id, workspace_id, created_by, name) values ($1,$2,'me','A rule')`,
    [rule, space]
  );
  await h.client!.query(
    `insert into automation_runs (id, automation_id, workspace_id, status, error_message, started_at) values ($1,$2,$3,'failed',$4,now())`,
    [run, rule, space, stored]
  );
  await h.client!.query(
    `insert into automation_step_runs (id, run_id, node_id, status, error_message) values ($1,$2,'n','failed',$3)`,
    [randomUUID(), run, stored]
  );
  for (const includeSteps of [false, true]) {
    const out = (await executeRunsQueryStep(
      { includeSteps },
      { trigger: { payload: {}, subject: null }, steps: {} } as never,
      space
    )) as {
      runs: Array<{ error: string; steps?: Array<{ errorMessage: string }> }>;
    };
    expect(out.runs).toHaveLength(1);
    expect(out.runs[0]!.error).toBe(given);
    if (includeSteps)
      expect(out.runs[0]!.steps!.map((s) => s.errorMessage)).toEqual([given]);
  }
});

/**
 * `diagnoseGlobal` (the whole-pod health roll-up behind `diagnose.global`) at
 * the founder pod's size: ~52 agents, 6 spaces, ~8,500 entities in the busiest
 * one, a deep proposal history (67 pending), thousands of runs and sessions,
 * ~30 installed capabilities. One call, as a person who is not a pod admin,
 * timed under a CPU profile (`node:inspector`); the test prints the total, the
 * database round trips, the time each top-level check takes and the top
 * functions by self time.
 *
 * Not seeded (and so not measured here): the `resources` check, which reads the
 * host sampler through `isPodAdmin` / `readPodHealth` and only runs for a pod
 * admin; chat runs and capture / capability / agent-write run ledgers.
 *
 * PGlite is ONE connection: queries a Promise.all fires queue behind one
 * another, so per-check wall times overlap and add up to more than the total.
 * Read them as "who waits how long", and the CPU profile as the JS cost.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { Session } from "node:inspector/promises";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  roundTrips: 0,
  checks: new Map<string, { calls: number; ms: number }>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const query = client.query.bind(client) as (...a: unknown[]) => unknown;
  (client as unknown as { query: unknown }).query = (...a: unknown[]) => {
    h.roundTrips++;
    return query(...a);
  };
  h.client = client as unknown as typeof h.client;
  // Some checks read on the raw postgres.js client (`selectProjectTwins`):
  // a tagged template over PGlite, as in project-twins.pglite.test.ts.
  const sql = async (strings: TemplateStringsArray, ...values: unknown[]) =>
    (
      (await client.query(
        strings.reduce((t, s, i) => t + "$" + i + s),
        values
      )) as { rows: unknown[] }
    ).rows;
  return { ...actual, db: drizzle(client, { schema }), sql };
});

/**
 * Wrap an async export so the time it takes (start to settle) is recorded.
 * Hoisted: the `vi.mock` factories below run before top-level code.
 */
const { timed } = vi.hoisted(() => ({
  timed:
    <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      const t0 = performance.now();
      try {
        return await fn(...a);
      } finally {
        const e = h.checks.get(name) ?? { calls: 0, ms: 0 };
        e.calls++;
        e.ms += performance.now() - t0;
        h.checks.set(name, e);
      }
    },
}));

vi.mock("../../runs/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../runs/index.js")>();
  return {
    ...actual,
    listRuns: timed("listRuns", actual.listRuns),
    listRecentlyFailingFlows: timed(
      "listRecentlyFailingFlows",
      actual.listRecentlyFailingFlows
    ),
    countRecentlyStoppedFlows: timed(
      "countRecentlyStoppedFlows",
      actual.countRecentlyStoppedFlows
    ),
  };
});
vi.mock("../review-queue.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../review-queue.js")>();
  return {
    ...actual,
    reviewQueueApproval: timed(
      "reviewQueueApproval",
      actual.reviewQueueApproval
    ),
  };
});
vi.mock("../schema-contract.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../schema-contract.js")>();
  return {
    ...actual,
    gatherSchemaContractSignal: timed(
      "gatherSchemaContractSignal",
      actual.gatherSchemaContractSignal
    ),
  };
});
vi.mock("../schema-hygiene.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../schema-hygiene.js")>();
  return {
    ...actual,
    gatherSchemaHygieneSignal: timed(
      "gatherSchemaHygieneSignal",
      actual.gatherSchemaHygieneSignal
    ),
  };
});
vi.mock("../prompt-version-quality.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../prompt-version-quality.js")>();
  return {
    ...actual,
    readQualityByPromptVersionSignal: timed(
      "readQualityByPromptVersionSignal",
      actual.readQualityByPromptVersionSignal
    ),
  };
});
vi.mock("../resources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../resources.js")>();
  return {
    ...actual,
    gatherResourcesSignal: timed(
      "gatherResourcesSignal",
      actual.gatherResourcesSignal
    ),
  };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { diagnoseGlobal } from "../global.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A stable uuid per name, so two runs print the same answer hash. */
const id = (name: string) => {
  const x = createHash("sha1").update(name).digest("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-8${x.slice(17, 20)}-${x.slice(20, 32)}`;
};
/** The same, in SQL, for generate_series seeds. */
const sqlId = (prefix: string, n: string) => `md5('${prefix}-' || ${n})::uuid`;

const OWNER = id("owner");
const SPACES = Array.from({ length: 6 }, (_, i) => id(`space-${i}`));
const BUSY = SPACES[0]!;
const AGENT_COUNT = 52;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x', 'human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, name, user_type, agent_type, created_by_user_id)
     select ${sqlId("agent", "i::text")}, 'a' || i || '@x', 'Agent ' || i, 'agent', 'claude-code', $1
     from generate_series(0, ${AGENT_COUNT - 1}) i`,
    [OWNER]
  );
  for (const [s, ws] of SPACES.entries()) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}')`,
      [ws, `Space ${s}`, OWNER]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
      [ws, OWNER]
    );
  }
  const wsPick = `(array[${SPACES.map((s) => `'${s}'`).join(",")}])[1 + (i % 6)]`;

  // Proposals: 67 pending (some twins), ~3,000 decided, ~400 auto-approved.
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, agent_user_id, created_at)
     select ${sqlId("prop", "i::text")}, ${wsPick}, 'entity', ${sqlId("tgt", "(i % 50)::text")}::text,
       case when i % 4 = 0 then 'entity.update' else 'entity.create' end,
       jsonb_build_object('dispositions', jsonb_build_object('a', 'approved'), 'verbId', 'x'),
       case when i < 67 then 'pending' when i % 7 = 0 then 'auto_approved' when i % 5 = 0 then 'rejected' else 'approved' end,
       ${sqlId("agent", `(i % ${AGENT_COUNT})::text`)}::text, ${sqlId("agent", `(i % ${AGENT_COUNT})::text`)}::text,
       now() - (i || ' hours')::interval
     from generate_series(0, 3500) i`
  );

  // Entities: 8,500 in the busiest space, 1,500 over the others; 22 projects.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
     select ${sqlId("ent", "i::text")}, $1, case when i < 8500 then $2::uuid else ${wsPick}::uuid end,
       case when i < 22 then 'project' else 'task' end, 'Entity ' || i, '{}', '{}'
     from generate_series(0, 9999) i`,
    [OWNER, BUSY]
  );

  // Sessions: 1,500 (mostly done), 30 running, 40 stale.
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, started_at, created_at, updated_at)
     select ${sqlId("sess", "i::text")}, $1, ${wsPick}::uuid, 'Goal ' || i,
       case when i < 30 then 'active' when i < 70 then 'stale' else 'closed' end,
       now() - (i || ' hours')::interval, now() - (i || ' hours')::interval, now() - (i * 3 || ' hours')::interval
     from generate_series(0, 1499) i`,
    [OWNER]
  );

  // Automations 40 + 8,000 runs (a few running / failed); playbooks 24 + 2,000 runs.
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, status)
     select ${sqlId("auto", "i::text")}, ${wsPick}::uuid, $1, 'Automation ' || i, 'cron', 'active'
     from generate_series(0, 39) i`,
    [OWNER]
  );
  await q(
    `insert into automation_runs (id, automation_id, workspace_id, status, started_at, completed_at)
     select ${sqlId("arun", "i::text")}, ${sqlId("auto", "(i % 40)::text")}, ${wsPick}::uuid,
       case when i < 10 then 'running' when i % 50 = 0 then 'failed' else 'completed' end,
       now() - (i || ' minutes')::interval, now() - (i || ' minutes')::interval
     from generate_series(0, 7999) i`
  );
  await q(
    `insert into playbooks (id, name, workspace_id, subject_profile)
     select ${sqlId("pb", "i::text")}, 'Process ' || i, ${wsPick}::uuid, '{}'::jsonb
     from generate_series(0, 23) i`
  );
  await q(
    `insert into playbook_runs (id, workspace_id, playbook_id, created_by, status, started_at)
     select ${sqlId("prun", "i::text")}, ${wsPick}::uuid, ${sqlId("pb", "(i % 24)::text")}, $1,
       case when i < 10 then 'running' when i % 40 = 0 then 'failed' else 'completed' end,
       now() - (i || ' minutes')::interval
     from generate_series(0, 1999) i`,
    [OWNER]
  );

  // Capabilities: 30 containers x 4 verbs (skills), half enabled.
  await q(
    `insert into capabilities (id, workspace_id, created_by, name)
     select ${sqlId("cap", "i::text")}, ${wsPick}::uuid, $1, 'Capability ' || i
     from generate_series(0, 29) i`,
    [OWNER]
  );
  await q(
    `insert into skills (id, user_id, name, approved)
     select ${sqlId("skill", "i::text")}, $1, 'Verb ' || i, i % 2 = 0
     from generate_series(0, 119) i`,
    [OWNER]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type)
     select ${sqlId("link", "i::text")}, 'skill', ${sqlId("skill", "i::text")}::text, 'capability', ${sqlId("cap", "(i / 4)::text")}::text, 'member_of'
     from generate_series(0, 119) i`
  );
}, 300_000);

afterAll(async () => {
  await h.client?.close();
});

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
}

/** Ages move with the clock; the hash must not. */
const stable = (k: string, v: unknown) =>
  typeof v === "number" && /age/i.test(k) ? 0 : v;

describe("diagnoseGlobal at the founder pod's size", () => {
  it("prints the time, round trips, per-check times and top functions by self time", async () => {
    // One warm-up so a first-call compile does not read as a cost.
    await diagnoseGlobal({ userId: OWNER });
    h.checks.clear();
    h.roundTrips = 0;

    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    const t0 = performance.now();
    const report = await diagnoseGlobal({ userId: OWNER });
    const ms = performance.now() - t0;
    const { profile } = (await session.post("Profiler.stop")) as {
      profile: { nodes: ProfileNode[]; startTime: number; endTime: number };
    };
    session.disconnect();

    const nodes = profile.nodes;
    const samples = nodes.reduce((s, n) => s + (n.hitCount ?? 0), 0) || 1;
    const perSample = (profile.endTime - profile.startTime) / 1000 / samples;
    const self = new Map<string, number>();
    for (const n of nodes) {
      const f = n.callFrame;
      const key = `${f.functionName || "(anonymous)"} ${f.url.replace(/^.*\/(packages|node_modules)\//, "$1/")}:${f.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (n.hitCount ?? 0) * perSample);
    }
    const total = [...self.values()].reduce((a, b) => a + b, 0) || 1;
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    const answerHash = createHash("sha256")
      .update(JSON.stringify(report, stable))
      .digest("hex")
      .slice(0, 16);
    const sections = (
      report as { sections?: Array<{ key: string; status: string }> }
    ).sections;

    console.log(
      [
        "DIAGNOSE-PROFILE",
        `total_ms=${ms.toFixed(0)} db_round_trips=${h.roundTrips}`,
        `answer_hash=${answerHash}`,
        `sections=${(sections ?? []).map((s) => `${s.key}:${s.status}`).join(",")}`,
        "per-check wall ms (start to settle; one PGlite connection, so they overlap):",
        ...[...h.checks.entries()]
          .sort((a, b) => b[1].ms - a[1].ms)
          .map(
            ([k, v]) => `  ${v.ms.toFixed(0).padStart(7)} ms  x${v.calls}  ${k}`
          ),
        "top 15 by self time:",
        ...top.map(
          ([k, v]) =>
            `  ${v.toFixed(0).padStart(7)} ms ${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`
        ),
        "END-DIAGNOSE-PROFILE",
      ].join("\n")
    );

    expect(sections?.length).toBeGreaterThan(5);
    // First run: the answer hash is printed, not pinned.
  }, 900_000);
});

/**
 * `podHealth.analysis` (pod health W3): what pod admin's "Analyze with AI"
 * reads, through the REAL procedure on PGlite with every @synap/database
 * table, the real playbook floor (`scopedDb`) and the real live-run read
 * (`findLiveRunWithoutSubject`). Stood in: the pod-admin check, and the
 * read-only and audit middlewares.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the playbook found (an active one before a newer draft), absent, or
 *    archived (null: the button is omitted, never a dead button);
 *  - another person's live run of it is not mine; my live run is (rules out
 *    "the page sees anyone's run" and "a second press starts a second run");
 *  - a run of it that ended, or a step of another run, is not live;
 *  - only my newest PENDING pack, with its item count (rules out "an old,
 *    reviewed or someone else's pack");
 *  - a member gets FORBIDDEN;
 *  - a read that fails fails the door, never a half answer.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const mocked = { ...actual, getDb: async () => db };
  Object.defineProperty(mocked, "db", { get: () => db, enumerable: true });
  return mocked;
});
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { podHealthRouter } from "./pod-health.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const MEMBER = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const analysis = (userId: string) =>
  podHealthRouter
    .createCaller({ authenticated: true, userId } as unknown as Context)
    .analysis();

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

async function playbook(
  name: string,
  status: string,
  createdMinutesAgo: number
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, executor, status, metadata, params, input_strategy, channel_spec, expected_outputs, stages, criteria, requires, version, created_at, updated_at)
     values ($1, null, $2, $3, 'Analyze the pod', 'is-agent', $4, '{}'::jsonb, '[]'::jsonb, '{"kind":"none"}'::jsonb, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, $5, $5)`,
    [id, ME, name, status, ago(createdMinutesAgo)]
  );
  return id;
}

async function run(
  owner: string,
  playbookId: string,
  status: string,
  metadata: Record<string, unknown> = {}
): Promise<{ sessionId: string; runId: string }> {
  const sessionId = randomUUID();
  const runId = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, expected_outputs, criteria, metadata, progress, playbook_id, subject_entity_id, started_at, updated_at)
     values ($1, $2, 'Analyze pod health', 'Analyze the pod', $3, 'user',
             '[]'::jsonb, '[]'::jsonb, $4::jsonb, 0, $5, null, now(), now())`,
    [sessionId, owner, status, JSON.stringify(metadata), playbookId]
  );
  await q(
    `insert into playbook_runs (id, playbook_id, session_id, executor, status, started_at)
     values ($1, $2, $3, 'is-agent', 'running', now())`,
    [runId, playbookId, sessionId]
  );
  return { sessionId, runId };
}

async function pack(
  owner: string,
  status: string,
  createdMinutesAgo: number,
  items: number
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, workspace_id, target_type, target_id, proposal_type, data, created_by, subject_user_id, created_at, updated_at)
     values ($1, $2, null, 'pod_hygiene', $3, 'cleanup_pack', $4::jsonb, $3, $3, $5, $5)`,
    [
      id,
      status,
      owner,
      JSON.stringify({
        schema: 3,
        items: Array.from({ length: items }, (_, i) => ({ ref: `item-${i}` })),
      }),
      ago(createdMinutesAgo),
    ]
  );
  return id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'me@x.test', 'Me', 'human'),
      ($2, 'other@x.test', 'Other admin', 'human'),
      ($3, 'member@x.test', 'Member', 'human')`,
    [ME, OTHER, MEMBER]
  );
  // A person reads pod-wide rows through their seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member'), (gen_random_uuid(), $2, 'member'), (gen_random_uuid(), $3, 'member')`,
    [ME, OTHER, MEMBER]
  );
  h.admins.add(ME);
  h.admins.add(OTHER);
});

beforeEach(async () => {
  await q(`delete from playbook_runs`);
  await q(`delete from focus_sessions`);
  await q(`delete from playbooks`);
  await q(`delete from proposals`);
});

describe("podHealth.analysis — the playbook", () => {
  it("is the active 'Analyze pod health' on my floor, before a newer draft; nothing live, no pack", async () => {
    const active = await playbook("Analyze pod health", "active", 60);
    await playbook("Analyze pod health", "draft", 5);
    await playbook("Something else", "active", 1);
    expect(await analysis(ME)).toEqual({
      playbook: { id: active, name: "Analyze pod health" },
      live: null,
      pack: null,
    });
  });

  it("a draft is runnable when it is the only one", async () => {
    const draft = await playbook("Analyze pod health", "draft", 5);
    expect((await analysis(ME)).playbook).toEqual({
      id: draft,
      name: "Analyze pod health",
    });
  });

  it("is null when the pod has none, and when the only one is archived", async () => {
    expect(await analysis(ME)).toEqual({
      playbook: null,
      live: null,
      pack: null,
    });
    await playbook("Analyze pod health", "archived", 5);
    expect((await analysis(ME)).playbook).toBeNull();
  });
});

describe("podHealth.analysis — the live run", () => {
  it("another person's live run is not mine; mine is, with its run", async () => {
    const pb = await playbook("Analyze pod health", "active", 60);
    await run(OTHER, pb, "active");
    expect((await analysis(ME)).live).toBeNull();
    const mine = await run(ME, pb, "active");
    const live = (await analysis(ME)).live;
    expect(live).toMatchObject({
      sessionId: mine.sessionId,
      runId: mine.runId,
    });
    expect(Number.isNaN(Date.parse(live!.startedAt))).toBe(false);
  });

  it("a run that ended, or a step of another run, is not live", async () => {
    const pb = await playbook("Analyze pod health", "active", 60);
    await run(ME, pb, "closed");
    await run(ME, pb, "cancelled");
    await run(ME, pb, "active", { stageOf: { sessionId: randomUUID() } });
    expect((await analysis(ME)).live).toBeNull();
  });
});

describe("podHealth.analysis — the pack", () => {
  it("is my newest PENDING cleanup pack, with its item count", async () => {
    await pack(ME, "pending", 120, 2);
    const newest = await pack(ME, "pending", 30, 3);
    await pack(ME, "approved", 1, 9);
    await pack(OTHER, "pending", 0, 7);
    const { pack: found } = await analysis(ME);
    expect(found).toMatchObject({ proposalId: newest, itemCount: 3 });
    expect(Number.isNaN(Date.parse(found!.createdAt))).toBe(false);
  });

  it("another person's pending pack is not mine", async () => {
    await pack(OTHER, "pending", 0, 7);
    expect((await analysis(ME)).pack).toBeNull();
  });
});

describe("podHealth.analysis — who and failures", () => {
  it("a member gets FORBIDDEN", async () => {
    await playbook("Analyze pod health", "active", 60);
    await expect(analysis(MEMBER)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  describe("a read that fails", () => {
    afterEach(async () => {
      await q(`alter table proposals_gone rename to proposals`).catch(
        () => undefined
      );
    });
    it("fails the door, never a half answer", async () => {
      await playbook("Analyze pod health", "active", 60);
      await q(`alter table proposals rename to proposals_gone`);
      await expect(analysis(ME)).rejects.toThrow();
    });
  });
});

/**
 * Move 4 closes a run's session AS ITS RUN ENDED (finding fee32117): `failed`
 * when its last playbook run or its automation run failed, `closed` otherwise.
 *
 * Before: every ended run closed `closed`. CRM follow-up run 0c21c33e (27 Nov
 * 2026) failed at its token budget with 0 of 6 outcomes met, and the sweep
 * closed its session `closed` an hour later: it read as finished work.
 *
 * Through the REAL `closeEndedRunSessions` on PGlite (the close door is
 * captured: its own suites). Rows rule out:
 *   - "always closed" (the defect): a failed run's session must close failed;
 *   - "any failed run": a run that failed and was RE-RUN to completion closes
 *     `closed` (the LAST run by start is the verdict);
 *   - "playbook runs only": a session whose automation run failed (no
 *     playbook run) closes failed;
 *   - over-reach: a completed run, and a completed automation run, close
 *     `closed`.
 *   - "run rows only": an intake run (an import corpus job) that recorded its
 *     own progress `failed` closes failed; one that recorded `finished` closes
 *     `closed`.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  closes: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});
vi.mock("./complete-session.js", () => ({
  completeFocusSession: vi.fn(async (input: Record<string, unknown>) => {
    h.closes.push(input);
    return null;
  }),
}));
vi.mock("./session-path-sections.js", () => ({ attachNextMove: vi.fn() }));

import {
  closeEndedRunSessions,
  ENDED_RUN_CLOSE_SUMMARY,
  ENDED_RUN_FAILED_SUMMARY,
} from "./session-lifecycle-sweep.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(automationRunId?: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, status, origin, metadata, expected_outputs, channel_id, updated_at)
     values ($1, $2, 'active', 'automation', $3::jsonb, '[]'::jsonb, $4, now())`,
    [
      id,
      randomUUID(),
      JSON.stringify(automationRunId ? { automationRunId } : {}),
      randomUUID(),
    ]
  );
  return id;
}

async function playbookRun(
  sessionId: string,
  status: string,
  startedMinutesAgo: number
): Promise<void> {
  await q(
    `insert into playbook_runs (id, session_id, status, started_at)
     values ($1, $2, $3, now() - ($4::int * interval '1 minute'))`,
    [randomUUID(), sessionId, status, startedMinutesAgo]
  );
}

async function automationRun(status: string): Promise<string> {
  const id = randomUUID();
  await q(`insert into automation_runs (id, status) values ($1, $2)`, [
    id,
    status,
  ]);
  return id;
}

beforeAll(async () => {
  // Load the mocked module so the PGlite client exists.
  await import("@synap/database");
  await h.client!.exec(`
    create table focus_sessions (
      id uuid primary key, user_id uuid, status text, origin text, playbook_id uuid,
      metadata jsonb, expected_outputs jsonb, channel_id uuid, updated_at timestamptz);
    create table automation_runs (id uuid primary key, status text);
    create table playbook_runs (id uuid primary key, session_id uuid, status text, started_at timestamptz);
    create table proposals (
      id uuid primary key, session_id uuid, status text, proposal_type text,
      target_type text, target_id text, created_at timestamptz);
    create table messages (
      id uuid primary key, channel_id uuid, author_type text, deleted_at timestamptz, metadata jsonb);
  `);
});

afterAll(async () => {
  await h.client?.close();
});

async function intakeRun(state: string): Promise<string> {
  const id = randomUUID();
  // Quiet past the intake's idle window, so move 4's intake branch selects it.
  await q(
    `insert into focus_sessions (id, user_id, status, origin, metadata, expected_outputs, channel_id, updated_at)
     values ($1, $2, 'active', 'human', $3::jsonb, '[]'::jsonb, $4, now() - interval '3 days')`,
    [
      id,
      randomUUID(),
      JSON.stringify({
        intake: { door: "import" },
        run: { progress: { state } },
      }),
      randomUUID(),
    ]
  );
  return id;
}

describe("move 4 closes a run's session as its run ended", () => {
  it("failed run → failed; failed then re-run to completion → closed; failed automation run → failed; completed → closed", async () => {
    const failedRun = await session();
    await playbookRun(failedRun, "failed", 5);

    const rerun = await session();
    await playbookRun(rerun, "failed", 30);
    await playbookRun(rerun, "completed", 5);

    const lastFailed = await session();
    await playbookRun(lastFailed, "completed", 30);
    await playbookRun(lastFailed, "failed", 5);

    const failedAutomation = await session(await automationRun("failed"));
    const doneAutomation = await session(await automationRun("completed"));

    const completed = await session();
    await playbookRun(completed, "completed", 5);

    h.closes.length = 0;
    const n = await closeEndedRunSessions();
    const byId = new Map(h.closes.map((c) => [c.sessionId, c]));
    // Non-vacuity: every session above was selected and closed once.
    expect(n).toBe(6);
    expect(byId.size).toBe(6);

    for (const id of [failedRun, lastFailed, failedAutomation]) {
      expect(byId.get(id)).toMatchObject({
        terminalStatus: "failed",
        summary: ENDED_RUN_FAILED_SUMMARY,
      });
    }
    for (const id of [rerun, doneAutomation, completed]) {
      expect(byId.get(id)).toMatchObject({
        terminalStatus: "closed",
        summary: ENDED_RUN_CLOSE_SUMMARY,
      });
    }
  });

  it("an intake run whose job recorded `failed` closes failed; `finished` closes closed", async () => {
    await h.client!.exec(
      "delete from playbook_runs; delete from focus_sessions;"
    );
    const failedJob = await intakeRun("failed");
    const finishedJob = await intakeRun("finished");

    h.closes.length = 0;
    const n = await closeEndedRunSessions();
    const byId = new Map(h.closes.map((c) => [c.sessionId, c]));
    // Non-vacuity: both intake runs were selected by the intake branch.
    expect(n).toBe(2);
    expect(byId.get(failedJob)).toMatchObject({
      terminalStatus: "failed",
      summary: ENDED_RUN_FAILED_SUMMARY,
    });
    expect(byId.get(finishedJob)).toMatchObject({
      terminalStatus: "closed",
      summary: ENDED_RUN_CLOSE_SUMMARY,
    });
  });
});

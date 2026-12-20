/**
 * A DROPPED DEPENDENCY REACHES NEEDS-YOU (finding c556973e). A session that
 * waits on a PR (`blocked_by` with `releaseOn`, backend#2158) whose PR was
 * closed without merging cannot go on until the person re-plans: its Inbox
 * row (`listSessionsWaitingOnYouToRun` → `signalFromPermissionSession`, wait
 * kind `decide`) and its own row's `unitFacts` (`attachNextMove`) say so,
 * through the REAL blocker doors (`addSessionBlocker`, `removeSessionBlocker`),
 * the REAL Waits evaluator and `release_link` effect, on one PGlite built
 * from every schema table.
 *
 * Each case rules a wrong read out:
 *   - closed unmerged: one row naming the PR, counted on the session's own
 *     row too (no row, or a row the header does not count: the negative
 *     control);
 *   - it outranks "agent not running" and "ready to review" on the same
 *     session: re-plan before starting or reviewing work on a broken plan
 *     (who runs which agent is the nobody-running read's, faked here: no
 *     agent is handed in this file);
 *   - the link dropped (the re-plan), or dropped and made again on the PR:
 *     no row (a read of the Wait alone, not of the live link: red);
 *   - the PR merged, or still open: no row;
 *   - a dependent that already ended: no row.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle() {
        return null;
      }
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: not run (its suite: events owed-events.test.ts).
  dispatchOwed: async () => 0,
}));
const nobody = vi.hoisted(() => ({
  sessions: [] as unknown[],
  finished: [] as unknown[],
}));
vi.mock("../../agent-dispatch/nobody-running.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listSessionsNobodyRuns: async () => ({
    sessions: nobody.sessions,
    finished: nobody.finished,
    truncated: false,
  }),
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));

import { eq } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { db as podDb, setSessionStatus } from "@synap/database";
import { evaluateWait, registerWaitEffect } from "@synap/jobs/workers/waits.js";
import { needsYouItems } from "@synap-core/types/units";
import {
  addSessionBlocker,
  removeSessionBlocker,
} from "../../focus-sessions/session-blocked-by.js";
import { attachNextMove } from "../../focus-sessions/session-path-sections.js";
import { releaseLinkWaitEffect } from "../../links/blocked-by-waits.js";
import { listSessionsWaitingOnYouToRun } from "../permission-sessions.js";
import { signalFromPermissionSession } from "../needs-you-union.js";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";

const USER = "user-c556973e";
const REPO = "Synap-core/backend";
const prRef = (n: number) => `pr:synap-core/backend#${n}`;
let lastPr = 900;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(title: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, title, goal, status) values ($1, $2, $3, 'work', 'active')`,
    [id, USER, title]
  );
  return id;
}

/** The link's own Wait, judged now (what a fact's wake does). */
async function judgeLink(a: string, b: string): Promise<string> {
  const [link] = (
    await q<{ id: string }>(
      `select id from links where from_id = $1 and to_id = $2 and link_type = 'blocked_by' and state = 'active'`,
      [a, b]
    )
  ).rows;
  const [wait] = (
    await q<{ id: string }>(
      `select id from waits where subject_type = 'link' and subject_id = $1 and origin = 'blocked_by' order by created_at desc limit 1`,
      [link!.id]
    )
  ).rows;
  return evaluateWait({ waitId: wait!.id, eventId: null, why: "event" });
}

/** A dev fact the link's owner recorded (what the bridge posts). */
const devFact = (type: string, number: number, laterMs = 1_000) =>
  q(
    `insert into events (id, type, user_id, subject_id, subject_type, data, timestamp)
       values ($1, $2, $3, $4, 'observation', $5::jsonb, $6)`,
    [
      randomUUID(),
      type,
      USER,
      randomUUID(),
      JSON.stringify({
        repo: REPO,
        number,
        url: `https://github.com/${REPO}/pull/${number}`,
        intoDefault: true,
      }),
      new Date(Date.now() + laterMs),
    ]
  );

/** A waits on B, released by PR #pr. */
async function waitingOnPr(): Promise<{ a: string; b: string; pr: number }> {
  const [a, b] = [await session("Dependent work"), await session("Blocker")];
  const pr = ++lastPr;
  await expect(
    addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      releaseOn: prRef(pr),
    })
  ).resolves.toMatchObject({ linked: true, inserted: 1 });
  return { a, b, pr };
}

/** The Inbox's rows for one session (other cases share the database). */
async function inboxRowsOf(sessionId: string) {
  const { sessions } = await listSessionsWaitingOnYouToRun({ userId: USER });
  return sessions.filter((r) => r.id === sessionId);
}

/** The session's own row, as a list or the work map projects it. */
async function ownRowOf(sessionId: string) {
  const database = podDb as unknown as PgliteDatabase<typeof schema>;
  const [r] = await database
    .select()
    .from(schema.focusSessions)
    .where(eq(schema.focusSessions.id, sessionId));
  const [row] = await attachNextMove([r!], { userId: USER });
  return row!;
}

beforeAll(async () => {
  await h.init();
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));
  // The partial unique edge (0535): a released pair can be linked again.
  await h.client!.exec(
    `create unique index idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
  );
  registerWaitEffect("release_link", releaseLinkWaitEffect);
}, 120_000);

afterAll(() => {
  registerWaitEffect("release_link", null);
});

describe("a dependency dropped by its PR closing unmerged reaches Needs-you", () => {
  it("closed unmerged: one Inbox row (decide) naming the PR, counted on the session's own row", async () => {
    const { a, b, pr } = await waitingOnPr();
    await devFact("dev.pr_closed", pr);
    expect(await judgeLink(a, b)).toBe("superseded");

    const rows = await inboxRowsOf(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      runnerState: null,
      droppedDependency: { kind: "session", id: b, releaseOn: prRef(pr) },
    });
    const signal = signalFromPermissionSession(rows[0]!);
    expect(signal).toMatchObject({
      kind: "session-permission",
      waitKind: "decide",
      target: { kind: "session", id: a },
      needsYouClass: "needs_you",
      why: expect.stringMatching(
        new RegExp(`#${pr} was closed without merging; re-plan$`)
      ),
    });
    // Its age is the PR's close, not the read: the same on the next read.
    const [again] = await inboxRowsOf(a);
    expect(again!.since).toEqual(rows[0]!.since);

    // The session's own row counts the same item (one rule).
    const own = await ownRowOf(a);
    expect(own.nextMove.kind).toBe("blocker_dropped");
    expect(own.unitFacts.droppedDependency).toBe(true);
    expect(needsYouItems(own.unitFacts)).toBe(1);
  });

  for (const by of ["sessions", "finished"] as const) {
    it(`outranks ${by === "sessions" ? "agent_not_running" : "try_it (ready to review)"} on the same session: one row, decide`, async () => {
      const { a, b, pr } = await waitingOnPr();
      await devFact("dev.pr_closed", pr);
      await judgeLink(a, b);
      nobody[by] = [
        {
          id: a,
          title: "Dependent work",
          goal: "work",
          projectId: null,
          workspaceId: null,
          agentUserId: "agent-1",
          agentName: "Agent",
          since: new Date(),
        },
      ];
      try {
        const rows = await inboxRowsOf(a);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          droppedDependency: { kind: "session", id: b },
        });
        expect(signalFromPermissionSession(rows[0]!).waitKind).toBe("decide");
      } finally {
        nobody[by] = [];
      }
    });
  }

  it("the re-plan lets the link go: the row disappears", async () => {
    const { a, b, pr } = await waitingOnPr();
    await devFact("dev.pr_closed", pr);
    await judgeLink(a, b);
    expect(await inboxRowsOf(a)).toHaveLength(1);

    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "The PR was abandoned",
    });
    expect(await inboxRowsOf(a)).toEqual([]);
    const own = await ownRowOf(a);
    expect(own.unitFacts.droppedDependency).toBe(false);
    expect(needsYouItems(own.unitFacts)).toBe(0);
  });

  it("the link made again on the PR: its new Wait waits, so no row", async () => {
    const { a, b, pr } = await waitingOnPr();
    await devFact("dev.pr_closed", pr);
    await judgeLink(a, b);
    await removeSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      reason: "Re-linked on the reopened PR",
    });
    await addSessionBlocker({
      sessionId: a,
      blockerSessionId: b,
      userId: USER,
      releaseOn: prRef(pr),
    });
    expect(await inboxRowsOf(a)).toEqual([]);
    expect((await ownRowOf(a)).unitFacts.droppedDependency).toBe(false);
  });

  it("the PR merged: the link is released, no row", async () => {
    const { a, b, pr } = await waitingOnPr();
    await devFact("dev.pr_merged", pr);
    expect(await judgeLink(a, b)).toBe("fired");
    expect(await inboxRowsOf(a)).toEqual([]);
    expect((await ownRowOf(a)).unitFacts.droppedDependency).toBe(false);
  });

  it("the PR still open: the link holds, no row", async () => {
    const { a, b } = await waitingOnPr();
    expect(await judgeLink(a, b)).toBe("waiting");
    expect(await inboxRowsOf(a)).toEqual([]);
    const own = await ownRowOf(a);
    expect(own.nextMove.kind).toBe("waiting_on_session");
    expect(own.unitFacts.droppedDependency).toBe(false);
  });

  it("a dependent that already ended: nothing left to re-plan, no row", async () => {
    const { a, b, pr } = await waitingOnPr();
    await devFact("dev.pr_closed", pr);
    await judgeLink(a, b);
    await setSessionStatus(podDb, {
      sessionId: a,
      from: "active" as never,
      to: "closed" as never,
      actor: { kind: "human", userId: USER },
    });
    expect(await inboxRowsOf(a)).toEqual([]);
    expect((await ownRowOf(a)).unitFacts.droppedDependency).toBe(false);
  });
});

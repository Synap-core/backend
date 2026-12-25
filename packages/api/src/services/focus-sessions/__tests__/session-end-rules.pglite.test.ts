/**
 * WHAT A SESSION'S END OWES (W1 S3), driven as on a pod, on one PGlite: the
 * REAL close (`completeFocusSession`) owes `focus_session.closed`, the REAL
 * dispatch hands it to the REAL reactions reactor, and the REAL job
 * (`handleReactions`) applies the four rules: the ended run graded, the
 * closing report written, the lead woken (one Wait), the goal moved on. A
 * failed report is logged `failed` and thrown (the job is retried), never
 * swallowed; the same fact delivered again changes nothing.
 *
 * NEGATIVE CONTROL (`negctl/feat/w1-session-close-rules*`): with the report
 * effect swallowing its error again, the retry case goes red; with a
 * hand-wired reactor registered again, the close itself does the work and the
 * "nothing before the job" case goes red.
 *
 * Stubbed, and why: the judge (`evaluateSession`, counted: grading has its own
 * suite), the goal loop and the pathway re-plan (counted: their one-pending
 * rule is `goal-loop.pglite.test.ts`), storage and the document repository
 * (the harness of `closing-report.pglite.test.ts`), the permission gate,
 * pg-boss (captured). Not covered: the queue's own retry (the second call
 * here stands for it), a run's end (`session-wake-waits.pglite.test.ts`).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    blobs: new Map<string, string>(),
    failUploads: false,
    /** What ran, in order. */
    ran: [] as string[],
    sends: [] as Array<{
      queue: string;
      data: Record<string, unknown>;
      id?: string;
    }>,
    judged: 0,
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
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
    uploadDocumentVersionSnapshot: async (i: {
      versionId: string;
      content: string | Buffer;
    }) => {
      const key = `versions/${i.versionId}`;
      h.blobs.set(key, String(i.content));
      return {
        storageUrl: key,
        storageKey: key,
        size: String(i.content).length,
        mimeType: "text/markdown",
        checksum: `sha256:${createHash("sha256").update(String(i.content)).digest("hex")}`,
        contentPreview: String(i.content).slice(0, 100),
      };
    },
    DocumentRepository: class {
      async create(
        data: {
          id: string;
          title: string;
          storageKey: string;
          workspaceId: string | null;
        },
        userId: string
      ) {
        await h.client!.query(
          `insert into documents (id, user_id, workspace_id, title, type, storage_key, mime_type, current_version, last_saved_version)
           values ($1, $2, $3, $4, 'markdown', $5, 'text/markdown', 1, 1)`,
          [data.id, userId, data.workspaceId, data.title, data.storageKey]
        );
        await h.client!.query(
          `insert into document_versions (document_id, version, content, author, author_id, checksum)
           values ($1, 1, '', 'user', $2, 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')`,
          [data.id, userId]
        );
        return { id: data.id, title: data.title };
      }
    },
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      h.ran.push("report");
      if (h.failUploads) throw new Error("storage is down");
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: 1, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
vi.mock("../accept-on-engagement.js", () => ({
  acceptDraftOnEngagement: async () => undefined,
}));
vi.mock("../notify-needs-you.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifySessionNeedsYou: async () => false,
  settleSessionNeedsYou: async () => undefined,
}));
vi.mock("../evaluations/evaluate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  evaluateSession: async () => {
    h.judged++;
    return {
      status: "evaluated",
      results: [{ key: "pairs-only", status: "passed" }],
    };
  },
}));
vi.mock("../../tracks/goal-loop.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runGoalLoop: async (goalId: string) => {
    h.ran.push(`goal:${goalId}`);
    return { status: "proposed", proposalId: "p-1", carry: [] };
  },
}));
vi.mock("../../tracks/pathway-replan.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runPathwayReplan: async () => ({ status: "not_found" }),
}));

import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
} from "@synap/jobs/workers/reactions.js";
import { ENDED_RUN_GRADE_QUEUE } from "@synap/jobs/workers/ended-run-grade-worker.js";
import { completeFocusSession } from "../complete-session.js";
import * as grading from "../grade-ended-run.js";
import * as wakes from "../session-wake-waits.js";
import * as goals from "../../tracks/goal-loop-reactor.js";
import * as report from "../../session-document/closing-report.js";
import { SESSIONS_REACTION_EFFECTS } from "../../reactions/areas/sessions.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "user-session-end";
const RULES = [
  "builtin:ended-run-is-graded",
  "builtin:ended-session-gets-its-report",
  "builtin:session-news-wakes-who-waits",
  "builtin:ended-run-moves-its-goal",
];

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const boss = {
  send: vi.fn(
    async (
      queue: string,
      data: Record<string, unknown>,
      opts?: { id?: string }
    ) => {
      h.sends.push({ queue, data, id: opts?.id });
      if (queue === ENDED_RUN_GRADE_QUEUE) h.ran.push("grade");
      if (queue.startsWith("waits")) h.ran.push("wake");
      return "job";
    }
  ),
};

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = boss;
  // Whatever hand-wired registration the four services still export, as the
  // boot starter would call it: a restored one is then heard here too.
  for (const service of [grading, wakes, goals, report]) {
    for (const [name, fn] of Object.entries(service)) {
      if (/^register\w*Reactor$|^register\w*Waits$/.test(name)) {
        (fn as () => void)();
      }
    }
  }
  registerReactionsReactor();
  for (const effect of SESSIONS_REACTION_EFFECTS) {
    registerReactionEffect(effect);
  }
}, 180_000);

async function session(more: {
  playbookId?: string;
  trackId?: string;
  criteria?: unknown[];
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions
       (id, user_id, title, goal, status, origin, playbook_id, track_id, criteria, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, 'Plan it', 'Plan it', 'active', $3, $4, $5, $6::jsonb, '[]'::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [
      id,
      USER,
      more.playbookId ? "playbook" : "human",
      more.playbookId ?? null,
      more.trackId ?? null,
      JSON.stringify(more.criteria ?? []),
    ]
  );
  return id;
}

const logged = async () =>
  (
    await q<{ rule: string; outcome: string }>(
      `select subject_id as rule, data->>'outcome' as outcome from events where subject_type = 'reaction'`
    )
  ).rows;
const leadWaits = async (lead: string) =>
  (
    await q<{ id: string }>(
      `select id from waits where subject_id = $1 and "then"->>'kind' = 'wake_session'`,
      [lead]
    )
  ).rows;
const reportOf = async (id: string) =>
  (
    await q<{ r: { status: string; reason?: string; documentId?: string } }>(
      `select metadata->'closingReport' as r from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.r;
const versions = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from document_versions`))
    .rows[0]!.n;

describe("closing one session applies the four rules, once", () => {
  it("nothing before the job; the job does all four in order; a failed report is logged and retried; a redelivery changes nothing", async () => {
    const playbookId = randomUUID();
    const trackId = randomUUID();
    const lead = await session({});
    const run = await session({
      playbookId,
      trackId,
      criteria: [
        {
          key: "pairs-only",
          statement: "Only pairs",
          check: { kind: "judge" },
        },
      ],
    });
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, state, created_at)
       values ($1, 'session', $2, 'session', $3, 'spawned_from', '{}'::jsonb, 'active', now())`,
      [randomUUID(), run, lead]
    );
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, holder, created_by, started_at)
       values ($1, $2, $3, 'is-agent', 'completed', $4::jsonb, $5, now())`,
      [
        randomUUID(),
        playbookId,
        run,
        JSON.stringify({
          kind: "synap_ai",
          id: null,
          assignedAt: new Date().toISOString(),
          claimedAt: new Date().toISOString(),
        }),
        USER,
      ]
    );

    await completeFocusSession({ sessionId: run, userId: USER });

    // The close did none of it: it queued the fact's ONE rules job.
    expect(h.ran).toEqual([]);
    expect(await leadWaits(lead)).toEqual([]);
    const jobs = h.sends.filter(
      (s) => s.queue === REACTIONS_QUEUE && typeof s.data.eventId === "string"
    );
    expect(jobs).toHaveLength(1);
    const job = { eventId: jobs[0]!.data.eventId as string };

    h.failUploads = true;
    await expect(
      handleReactions(job, { retryCount: 0, retryLimit: 2 })
    ).rejects.toThrow(/storage is down/);
    // All four ran, in their declared order; only the report failed.
    expect([...new Set(h.ran)]).toEqual([
      "grade",
      "report",
      "wake",
      `goal:${trackId}`,
    ]);
    expect(await leadWaits(lead)).toHaveLength(1);
    expect((await reportOf(run)).status).toBe("failed");
    expect((await reportOf(run)).reason).toMatch(/storage is down/);
    const first = await logged();
    expect(
      RULES.map((r) => first.filter((l) => l.rule === r).map((l) => l.outcome))
    ).toEqual([["applied"], ["skipped"], ["applied"], ["applied"]]);
    const failed = await q<{ code: string }>(
      `select data->>'code' as code from events where subject_type = 'reaction' and subject_id = $1`,
      [RULES[1]]
    );
    expect(failed.rows).toEqual([{ code: "failed" }]);

    // The retry writes the report.
    h.failUploads = false;
    await handleReactions(job, { retryCount: 1, retryLimit: 2 });
    expect((await reportOf(run)).status).toBe("written");
    const written = await versions();

    // Delivered again: no second Wait, no new version.
    await handleReactions(job);
    expect(await versions()).toBe(written);
    expect(await leadWaits(lead)).toHaveLength(1);
    expect(
      await q(`select id from documents`).then((r) => r.rows)
    ).toHaveLength(1);

    // Every delivery queued the grading under ONE job id (pg-boss keeps one),
    // and the job pays the judge once.
    const grades = h.sends.filter((s) => s.queue === ENDED_RUN_GRADE_QUEUE);
    expect(grades.length).toBeGreaterThanOrEqual(1);
    expect(grades[0]!.id).toBeTruthy();
    expect(new Set(grades.map((g) => g.id)).size).toBe(1);
    for (const g of grades) {
      await grading.gradeEndedRun({ sessionId: g.data.sessionId as string });
    }
    expect(h.judged).toBe(1);
  });

  // The close tells an agent which checks are graded after it, on the fact
  // itself: a rule that reads only the row would break that promise for a
  // session an outside agent worked, and grade by another rule for a run the
  // pod worked.
  it.each([
    ["an outside agent", "agent", true],
    ["the pod's own AI", "synap_ai", true],
    ["an outside agent, closed by its person", "agent", false],
  ])("%s: graded once, by the rule its close named", async (...args) => {
    const [, holder, byAgent] = args;
    const playbookId = randomUUID();
    const run = await session({
      playbookId,
      criteria: [
        {
          key: "pairs-only",
          statement: "Only pairs",
          check: { kind: "judge" },
        },
      ],
    });
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, holder, created_by, started_at)
       values ($1, $2, $3, 'is-agent', 'completed', $4::jsonb, $5, now())`,
      [
        randomUUID(),
        playbookId,
        run,
        JSON.stringify({
          kind: holder,
          id: null,
          assignedAt: new Date().toISOString(),
          claimedAt: new Date().toISOString(),
        }),
        USER,
      ]
    );
    h.sends.length = 0;
    h.judged = 0;
    await completeFocusSession({
      sessionId: run,
      userId: USER,
      ...(byAgent
        ? { agentUserId: randomUUID(), notDoneReason: "Not graded yet." }
        : {}),
    });
    const eventIds = h.sends
      .filter((s) => s.queue === REACTIONS_QUEUE && s.data.eventId)
      .map((s) => s.data.eventId as string);
    expect(eventIds).toHaveLength(1);
    // Delivered twice, as the outbox may.
    await handleReactions({ eventId: eventIds[0]! });
    await handleReactions({ eventId: eventIds[0]! });

    const jobs = h.sends.filter((s) => s.queue === ENDED_RUN_GRADE_QUEUE);
    if (!byAgent) {
      expect(jobs).toEqual([]);
      return;
    }
    expect(new Set(jobs.map((j) => j.id)).size).toBe(1);
    for (const j of jobs) {
      expect(j.data).toEqual({ sessionId: run, agentClose: true });
      await grading.gradeEndedRun({ sessionId: run, agentClose: true });
    }
    expect(h.judged).toBe(1);
  });
});

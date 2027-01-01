/**
 * The notice and access built-in rules, each through the REAL
 * door, the event outbox, the real reactions reactor and the real job
 * (`handleReactions`), on one PGlite: the effect happens ONCE however often
 * the job is delivered.
 *
 *  - needs-you: an agent's hand-over owes one fact and is pushed once PER FACT,
 *    read or not; a new fact past the window is pushed again;
 *  - access: a decided request's job lifts the session block, logged
 *    `reaction.applied`; nothing lifts it before the job (no hand-wired twin);
 *  - unblock: a close's job tells the one session that waited on it, once;
 *    so does a goal's end, read or not, and again when the goal ends again.
 *  - pod-wide proposal: the pod's admin is told once, a space's proposal and a
 *    decided one tell nobody;
 *  - recap: a session moved to its `post` step queues one recap, any other
 *    step none;
 *  - last spoke to: a past meeting linked, or an outreach sent, moves the
 *    person's date once;
 *  - import: a reviewed import is summed up in the person's chat, once, a few
 *    seconds after;
 *  - rooms: an edit is noted once in each OTHER room that names the thing or
 *    the document; one no room names, or a sync's, queues no job; a refresh,
 *    which has no log row, is heard too (revert that turns it red: `readFact`
 *    reads the log for every fact);
 *  - decision: one an agent proposes asks its person once, and stops asking
 *    once decided; another kind's write queues no job;
 *  - an automation that leaves out its person's conversation tells that person,
 *    once, and nobody of its space reads that it did.
 *
 * pg-boss is faked (the sends are collected and run here; a second send under
 * one job id answers null, as its own does). NOT covered here:
 * pg-boss's own singleton and retry, and which waits a goal's end frees
 * (`session-unblock-goal-ended.pglite.test.ts`).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    /** The inline dispatch is lost (the process died after the commit). */
    crash: false,
    /** The rooms a new message was broadcast to. */
    shownLive: [] as string[],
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
        // What the repositories append their own `events` row through.
        sql: {
          unsafe: async (text: string, params: unknown[]) =>
            (await state.client!.query(text, params)).rows,
        },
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
    // The REAL repository on this PGlite: the ONE `events` row is appended
    // through it, as on a pod.
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock(
  "../../../utils/chat-realtime-broadcast.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    emitChatEvent: (e: { channelId?: string | null }) => {
      h.shownLive.push(String(e.channelId));
    },
  })
);
vi.mock("../../proposals/expire-lapsed-proposals.js", () => ({
  expireSessionEphemerals: async () => 0,
}));
vi.mock("../../focus-sessions/block-guidelines.js", () => ({
  guidanceForBlockedSlots: async () => undefined,
}));
vi.mock("../../focus-sessions/assert-output-ref-visible.js", () => ({
  findUnreachableOutputRefs: async () => [],
  unreachableOutputRefError: () => "",
}));

import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
  type ReactionsJobData,
} from "@synap/jobs/workers/reactions.js";
import {
  REACTION_AREA_EFFECTS,
  REACTION_AREA_NOTICES,
} from "../areas/index.js";
import { registerReactionNotice } from "../notify-effect.js";
import { tellOtherRooms } from "../tell-other-rooms.js";
import type { TellOtherRoomsJob } from "@synap/jobs/workers/tell-other-rooms.js";
import { tellLeftOut } from "@synap/jobs/utils/left-out-conversations.js";
import {
  dispatchNeedsYou,
  oweSessionNeedsYou,
} from "../../focus-sessions/needs-you-raised.js";
import { registerAccessBlockReactor } from "../../access-requests/access-block.js";
import { noteAccessRefusal } from "../../access-requests/refusals.js";
import { dismissAccessRequest } from "../../access-requests/requests.js";
import { readOpenBlocks } from "../../focus-sessions/session-blocks.js";
import { blockExpectedOutput } from "../../focus-sessions/block-output.js";
import { completeFocusSession } from "../../focus-sessions/complete-session.js";
import { DELIVERED_REASON } from "../../links/blocked-by-waits.js";
import { answerExpectedOutput } from "../../focus-sessions/answer-slot.js";
import { db, pruneOwedEvents, runWithNamedSession } from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { MAX_REACTION_DEPTH } from "@synap/jobs/utils/reactions.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { whileWritesFail } from "../../../__tests__/while-writes-fail.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(
    resolve(HERE, "../../../../../database/migrations", name),
    "utf8"
  );

const OWNER = "user-s4";
const AGENT = "agent-s4";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** Every reactions job sent to the faked pg-boss. */
const jobs: ReactionsJobData[] = [];
/** Every other job sent. */
const sent: Array<{ queue: string; data: Record<string, unknown> }> = [];
const sentIds = new Set<string>();
/** Each fact's job delay, in seconds, when it has one. */
const delays = new Map<string, number>();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `DROP TABLE IF EXISTS "event_outbox"; DROP TABLE IF EXISTS "session_blocks"`
  );
  await h.client!.exec(migration("0502_event_outbox.sql"));
  await h.client!.exec(migration("0572_session_blocks.sql"));
  await h.client!.exec(
    `alter table notifications alter column status set default 'unread';
     create unique index if not exists write_receipts_claim_uq
       on write_receipts (principal, door, key, request_hash);
     create unique index if not exists access_requests_open_key_uidx
       on access_requests (api_key_id) where status = 'open';
     create unique index if not exists access_refusals_key_set_uidx
       on access_refusals (api_key_id, permissions_key);`
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (
      queue: string,
      data: unknown,
      opts?: { id?: string; startAfter?: number }
    ) => {
      if (opts?.id && sentIds.has(opts.id)) return null;
      if (opts?.id) sentIds.add(opts.id);
      const { eventId } = data as ReactionsJobData;
      if (eventId && opts?.startAfter) delays.set(eventId, opts.startAfter);
      if (queue === REACTIONS_QUEUE) jobs.push(data as ReactionsJobData);
      else sent.push({ queue, data: data as Record<string, unknown> });
      return "job";
    },
  };
  // As apps/api registers them at boot.
  for (const effect of REACTION_AREA_EFFECTS) registerReactionEffect(effect);
  for (const notice of REACTION_AREA_NOTICES)
    registerReactionNotice(notice.type, notice.build);
  registerAccessBlockReactor();
  registerReactionsReactor();
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'o@s4.test', 'Owner', 'human'), ($2, 'a@s4.test', 'Agent', 'agent')`,
    [OWNER, AGENT]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'owner')`,
    [randomUUID(), OWNER]
  );
}, 180_000);

async function session(
  title: string,
  outputs: unknown[] = []
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, agent_ids, metadata, created_at, updated_at, started_at)
     values ($1, $2, $3, $4, 'active', $5::jsonb, '{}', '{}'::jsonb, now(), now(), now())`,
    [id, OWNER, title, title, JSON.stringify(outputs)]
  );
  return id;
}

/** Put this fact's chain at the depth cap, as a deep chain's write records it. */
async function atTheCap(job: ReactionsJobData): Promise<void> {
  await q(`update event_outbox set cause = $2::jsonb where id = $1`, [
    job.eventId,
    JSON.stringify({
      reactionId: "builtin:stage-met-advances",
      transitionId: randomUUID(),
      chainId: randomUUID(),
      depth: MAX_REACTION_DEPTH,
    }),
  ]);
}

/** The one queued job of this fact about this subject. */
async function jobOf(
  type: string,
  subjectKey: string
): Promise<ReactionsJobData> {
  const rows = (
    await q<{ id: string }>(
      `select id from event_outbox where type = $1 and subject_key = $2`,
      [type, subjectKey]
    )
  ).rows;
  expect(rows, `one owed ${type}`).toHaveLength(1);
  const job = jobs.find((j) => j.eventId === rows[0]!.id);
  expect(job, `a reactions job for ${type}`).toBeTruthy();
  return job!;
}

const appliedBy = async (reactionId: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from events
        where type = 'reaction.applied' and subject_id = $1`,
      [reactionId]
    )
  ).rows[0]!.n;

const notices = async (type: string, sourceId: string) =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from notifications
        where type = $1 and source_id = $2`,
      [type, sourceId]
    )
  ).rows[0]!.n;

describe("converted reactors: one outcome, however often delivered", () => {
  it("needs-you: one push per raised fact, read or not", async () => {
    const id = await session("Ship it", [
      { kind: "document", label: "Stripe key" },
    ]);
    // A push is a row written or re-raised: each owes `notification.created`.
    const pushes = async () =>
      (
        await q<{ n: number }>(
          `select count(*)::int as n from event_outbox
            where type = 'notification.created.completed'
              and payload -> 'data' ->> 'notificationType' = 'session.needs_you'`
        )
      ).rows[0]!.n;
    await blockExpectedOutput({
      sessionId: id,
      userId: OWNER,
      agentUserId: AGENT,
      expectedLabel: "Stripe key",
      blockedReason: "credential",
      why: "the live key",
    });
    const job = await jobOf(
      "focus_session.needs_you_raised.completed",
      `focus_session:${id}`
    );
    expect(await pushes()).toBe(0);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await pushes()).toBe(1);
    expect(await appliedBy("builtin:handed-to-you-is-pushed")).toBe(1);

    // The person reads it: the window no longer holds a repeat back, the
    // fact's own key does.
    await q(`update notifications set status = 'read' where source_id = $1`, [
      id,
    ]);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await pushes()).toBe(1);

    // A NEW fact for the same session, past the window, is pushed.
    await q(
      `update notifications set created_at = now() - interval '30 days'
        where source_id = $1`,
      [id]
    );
    const owed = await db.transaction((tx) =>
      oweSessionNeedsYou(tx, {
        sessionId: id,
        byAgent: true,
        agentUserId: AGENT,
        reason: {
          kind: "question",
          text: "Which plan?",
          channelId: randomUUID(),
        },
      })
    );
    await dispatchNeedsYou(owed);
    const next = jobs.find((j) => j.eventId === owed!.id)!;
    expect((await handleReactions(next)).applied).toBe(1);
    expect(await pushes()).toBe(2);
  });

  it("access: the decision's job lifts the block, once", async () => {
    const key = randomUUID();
    await q(
      `insert into api_keys
         (id, user_id, linked_user_id, key_name, key_prefix, key_hash, key_type, scope, is_active, usage_count, created_at)
       values ($1, $2, $3, 'k', 'synap_user_', 'hash-s4', 'user_pat', '{hub-protocol.read}', true, 0, now())`,
      [key, AGENT, OWNER]
    );
    const sid = await session("List the agents");
    const requestId = (await runWithNamedSession(sid, () =>
      noteAccessRefusal({
        keyId: key,
        permissions: ["agent.read"],
        door: "synap_list_agents",
      })
    ))!;
    expect(await readOpenBlocks([sid])).toHaveLength(1);

    await dismissAccessRequest({ id: requestId, actorId: OWNER });
    const job = await jobOf(
      "access_request.decided.completed",
      `access_request:${requestId}`
    );
    // Only the rule lifts: the decision alone leaves the block open.
    expect(await readOpenBlocks([sid])).toHaveLength(1);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await readOpenBlocks([sid])).toEqual([]);
    expect(await appliedBy("builtin:decided-access-lifts-block")).toBe(1);
  });

  it("left out: the person of an agent's automation is told, once, and nobody else", async () => {
    const [automation, space] = [randomUUID(), randomUUID()];
    await q(`update users set created_by_user_id = $1 where id = $2`, [
      OWNER,
      AGENT,
    ]);
    await q(
      `insert into automations (id, workspace_id, created_by, name, trigger_type, status) values ($1, $2, $3, 'Evening summary', 'cron', 'active')`,
      [automation, space, AGENT]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), space, OWNER]
    );
    const leave = () =>
      tellLeftOut({
        automationId: automation,
        ownerId: AGENT,
        workspaceId: space,
        what: "read",
      });
    await leave();
    const type = "automation.conversation_left_out";
    const job = await jobOf(`${type}.completed`, `automation:${automation}`);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    const told = await q(
      `select user_id, title, body from notifications where type = $1`,
      [type]
    );
    expect(told.rows).toEqual([
      {
        user_id: OWNER,
        title: "Evening summary left conversations out",
        body: expect.stringMatching(/is not shared with this space\. It ran/),
      },
    ]);
    // What the log keeps of it, the rule's outcome too, lies in no space.
    const logged = await q<{ user_id: string; space: string | null }>(
      `select user_id, coalesce(workspace_id, data ->> 'workspaceId') as space from events
        where subject_id = $1 or data ->> 'source' = $2`,
      [automation, `automation:${automation}`]
    );
    expect(logged.rows.length).toBeGreaterThan(1);
    for (const row of logged.rows)
      expect(row).toEqual({ user_id: OWNER, space: null });

    // Left out again within the month: not even a fact, also when no notice is
    // stored, as for a person who muted it.
    await q(`delete from notifications where type = $1`, [type]);
    await leave();
    await jobOf(`${type}.completed`, `automation:${automation}`);
  });

  it("answer: what it named is re-checked at the depth cap too", async () => {
    const id = await session("Sign", [
      {
        kind: "document",
        label: "The go-ahead",
        owner: "human",
        owedSince: "2026-12-01T00:00:00.000Z",
        unblocksTarget: { output: "signed-contract" },
      },
    ]);
    await answerExpectedOutput({
      sessionId: id,
      userId: OWNER,
      expectedLabel: "The go-ahead",
      text: "Go ahead",
      messageId: null,
    });
    const job = await jobOf(
      "focus_session.slot_answered.completed",
      `focus_session:${id}`
    );
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBeGreaterThanOrEqual(1);
    expect(await appliedBy("builtin:answer-rechecks-what-it-named")).toBe(1);
  });

  it("answer: the person's own check it named brings ONE card, its asker's", async () => {
    const id = await session("Decide", [
      {
        kind: "document",
        label: "Pursue it?",
        owner: "human",
        owedSince: "2026-12-01T00:00:00.000Z",
        askedBy: AGENT,
        unblocksTarget: { criterion: "chosen" },
      },
    ]);
    await q(`update focus_sessions set criteria = $2::jsonb where id = $1`, [
      id,
      JSON.stringify([
        { key: "chosen", statement: "They chose.", check: { kind: "human" } },
      ]),
    ]);
    await answerExpectedOutput({
      sessionId: id,
      userId: OWNER,
      expectedLabel: "Pursue it?",
      text: "Pursue it",
      messageId: null,
    });
    const cards = async () =>
      (
        await q<{ o: Array<Record<string, unknown>> }>(
          `select expected_outputs as o from focus_sessions where id = $1`,
          [id]
        )
      ).rows[0]!.o.filter((s) => s.kind === "criterion");
    const job = await jobOf(
      "focus_session.slot_answered.completed",
      `focus_session:${id}`
    );
    // Who asked rides on the stored fact, and only the rule files the card.
    expect(await cards()).toEqual([]);
    await handleReactions(job);
    await handleReactions(job);
    expect(await cards()).toEqual([
      expect.objectContaining({
        criterionKey: "chosen",
        owner: "human",
        askedBy: AGENT,
      }),
    ]);
  });

  it("unblock: a close tells the session that waited on it, once", async () => {
    const blocker = await session("Price the plans");
    const waiting = await session("Launch");
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_at)
       values (gen_random_uuid(), 'session', $1, 'session', $2, 'blocked_by', now())`,
      [waiting, blocker]
    );
    await completeFocusSession({
      sessionId: blocker,
      userId: OWNER,
      terminalStatus: "closed",
      isAgent: false,
    } as never);
    const job = await jobOf(
      "focus_session.closed.completed",
      `focus_session:${blocker}`
    );
    // The Waits' queue ran first and released the link: it waited all the same.
    await q(
      `update links set state = 'released', release_reason = $2, released_at = now() where from_id = $1`,
      [waiting, DELIVERED_REASON.session]
    );
    expect(await notices("session.unblocked", waiting)).toBe(0);
    // RED when the unblock's per-session catch only logs: the job resolves,
    // and nobody is ever told.
    await whileWritesFail(h.client, "notifications", () =>
      expect(handleReactions(job)).rejects.toThrow()
    );
    expect(await notices("session.unblocked", waiting)).toBe(0);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await notices("session.unblocked", waiting)).toBe(1);
    expect(await appliedBy("builtin:closed-session-unblocks-waiting")).toBe(1);
  });

  it("unblock: a dropped goal tells the session that waited on it, once per end", async () => {
    const projectId = randomUUID();
    const goalId = randomUUID();
    const waiting = await session("Launch with the kit");
    await q(
      `insert into projects (id, user_id, name, status) values ($1, $2, 'Launch', 'active')`,
      [projectId, OWNER]
    );
    await q(
      `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Brand kit', 'archived')`,
      [goalId, projectId, OWNER]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_at)
       values (gen_random_uuid(), 'session', $1, 'track', $2, 'blocked_by', now())`,
      [waiting, goalId]
    );
    /** The goal's status door owes this; its one queued job. */
    const end = async (toStatus: string) => {
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          subjectType: "track",
          action: "update",
          subjectId: goalId,
          userId: OWNER,
          data: { trackId: goalId, projectId, fromStatus: "active", toStatus },
          delivery: "full",
        })
      );
      await dispatchOwed(owed);
      return jobs.find((j) => j.eventId === owed.id)!;
    };
    const type = "session.blocker_goal_ended";
    const by = "builtin:ended-goal-tells-waiting";

    // A pause ends nothing.
    await handleReactions(await end("paused"));
    expect(await appliedBy(by)).toBe(0);

    const job = await end("archived");
    expect(await notices(type, waiting)).toBe(0);
    await atTheCap(job);
    await handleReactions(job);
    expect(await notices(type, waiting)).toBe(1);
    // Read, then delivered again: the open-row window no longer holds it back.
    await q(`update notifications set status = 'read' where source_id = $1`, [
      waiting,
    ]);
    await handleReactions(job);
    expect(await notices(type, waiting)).toBe(1);
    expect(await appliedBy(by)).toBe(1);

    // Taken up again and dropped again: news again.
    await handleReactions(await end("archived"));
    expect(await notices(type, waiting)).toBe(2);
  });

  it("recap: a session moved to its last step queues one recap, once", async () => {
    const id = await session("The meetup");
    /** The stage door owes this; the job it queued, if any. */
    const moveTo = async (toStage: string) => {
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          subjectType: "focus_session",
          action: "stage_changed",
          subjectId: id,
          userId: OWNER,
          data: { sessionId: id, fromStage: "prep", toStage },
          delivery: "full",
        })
      );
      await dispatchOwed(owed);
      return jobs.find((j) => j.eventId === owed.id);
    };
    const recaps = () => sent.filter((s) => s.queue === "session-recap");

    // Any other step asks for nothing, and queues no job to find that out.
    expect(await moveTo("during")).toBeUndefined();
    const job = (await moveTo("post"))!;
    // Only the rule asks: nothing is queued before its job.
    expect(recaps()).toEqual([]);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(recaps().map((r) => r.data)).toEqual([
      { sessionId: id, userId: OWNER, workspaceId: null },
    ]);
    expect(await appliedBy("builtin:ended-event-gets-its-recap")).toBe(1);
  });

  it("last spoke to: a past meeting linked and an outreach sent each move the person's date, once", async () => {
    const thing = async (type: string, properties: Record<string, unknown>) => {
      const id = randomUUID();
      await q(
        `insert into entities (id, user_id, type, title, properties, system_data, status, created_at, updated_at)
         values ($1, $2, $3, $3, $4::jsonb, '{}'::jsonb, 'sent', now(), now())`,
        [id, OWNER, type, JSON.stringify(properties)]
      );
      return id;
    };
    const link = async (type: string, from: string, to: string) => {
      const id = randomUUID();
      await q(
        `insert into relations (id, user_id, type, source_entity_id, target_entity_id, created_at)
         values ($1, $2, $3, $4, $5, now())`,
        [id, OWNER, type, from, to]
      );
      return id;
    };
    const lastSpoke = async (person: string) =>
      (
        await q<{ at: string | null }>(
          `select properties ->> 'lastInteractionAt' as at from entities where id = $1`,
          [person]
        )
      ).rows[0]!.at;

    const met = await thing("person", {});
    const meetingAt = "2026-10-01T09:00:00.000Z";
    const edge = await link(
      "attended_by",
      await thing("event", { startDate: meetingAt }),
      met
    );
    /** The link door owes this; the job it queued, if any. */
    const linked = async (relationType: string) => {
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          subjectType: "relation",
          action: "create",
          subjectId: edge,
          userId: OWNER,
          data: { relationType },
          delivery: "full",
        })
      );
      await dispatchOwed(owed);
      return jobs.find((j) => j.eventId === owed.id);
    };
    // Any other link, by far the most, queues no job at all.
    expect(await linked("mentions")).toBeUndefined();
    const job = (await linked("attended_by"))!;
    expect(await lastSpoke(met)).toBeNull();
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await lastSpoke(met)).toBe(meetingAt);
    expect(await appliedBy("builtin:linked-meeting-notes-last-spoke")).toBe(1);

    const written = await thing("person", {});
    const sentAt = "2026-10-02T09:00:00.000Z";
    const touch = await thing("outreach-touch", { sentDate: sentAt });
    await link("sent_to", touch, written);
    const transitionId = randomUUID();
    const at = new Date().toISOString();
    await q(
      `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
       values ($1, $2::jsonb, now())`,
      [
        transitionId,
        JSON.stringify({
          transitionId,
          subjectType: "entity",
          subjectId: touch,
          entityId: touch,
          profileSlug: "outreach-touch",
          role: null,
          property: "status",
          from: "drafted",
          to: "sent",
          fromCategory: "open",
          category: "active",
          actorKind: "human",
          actorClass: "human",
          userId: OWNER,
          agentUserId: null,
          sessionId: null,
          workspaceId: null,
          occurredAt: at,
          recordedAt: at,
        }),
      ]
    );
    await handleReactions({ transitionId });
    await handleReactions({ transitionId });
    expect(await lastSpoke(written)).toBe(sentAt);
    expect(await appliedBy("builtin:sent-outreach-notes-last-spoke")).toBe(1);
  });

  it("import: a reviewed import is summed up in the person's chat, once, a few seconds later", async () => {
    await q(
      `insert into agents (id, agent_slug, active) values ($1, 'orchestrator', true)`,
      [randomUUID()]
    );
    // The import door owes this.
    const owed = await db.transaction((tx) =>
      oweEvent(tx, {
        subjectType: "hydration",
        action: "imported",
        subjectId: randomUUID(),
        userId: OWNER,
        data: {
          entitiesByProfile: { person: 3 },
          sourcesSummary: { linkedin: 3 },
          propertiesCreated: 0,
          totalCreated: 3,
          totalMatched: 0,
        },
        delivery: "full",
      })
    );
    await dispatchOwed(owed);
    const job = jobs.find((j) => j.eventId === owed.id)!;
    expect(delays.get(owed.id)).toBe(6);
    const posted = async () =>
      (
        await q<{ content: string; channel_id: string }>(
          `select content, channel_id from messages where metadata ->> 'source' = 'hydration-welcome'`
        )
      ).rows;
    expect(await posted()).toEqual([]);

    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    const rows = await posted();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.content).toContain("3 new people");
    // Shown live once: a repeat broadcasts nothing.
    expect(h.shownLive.filter((c) => c === rows[0]!.channel_id)).toHaveLength(
      1
    );
    expect(await appliedBy("builtin:reviewed-import-is-summed-up")).toBe(1);
  });

  it("rooms: an edit is noted once in each other room that names it; one no room names, or a sync's, queues no job", async () => {
    const rooms = { here: randomUUID(), a: randomUUID(), b: randomUUID() };
    for (const room of Object.values(rooms))
      await q(
        `insert into channels (id, user_id, channel_type, scope, status, title) values ($1, $2, 'thread', 'pod', 'active', 'room')`,
        [room, OWNER]
      );
    /** Run every telling queued so far, each twice, as pg-boss may. */
    const tell = async () => {
      const queued = sent.filter((s) => s.queue === "tell-other-rooms");
      for (const { data } of [...queued, ...queued])
        await tellOtherRooms(data as unknown as TellOtherRoomsJob);
      return queued.length;
    };
    const work = await session("Plan the launch");
    await q(`update focus_sessions set channel_id = $2 where id = $1`, [
      work,
      rooms.here,
    ]);
    const thing = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, system_data, created_at, updated_at)
       values ($1, $2, 'task', 'Launch', '{}'::jsonb, '{}'::jsonb, now(), now())`,
      [thing, OWNER]
    );
    const doc = randomUUID();
    await q(`insert into documents (id, user_id, title) values ($1, $2, $3)`, [
      doc,
      OWNER,
      "Q3 plan",
    ]);
    const name = (room: string, type: string, id: string, how: string) =>
      q(
        `insert into channel_context_items (channel_id, object_type, object_id, relationship_type, user_id)
         values ($1, $2, $3, $4, $5)`,
        [room, type, id, how, OWNER]
      );
    /** The update door owes this; the job it queued, if any. */
    const edit = async (
      subjectType: "entity" | "document",
      subjectId: string,
      over: { origin?: "sync"; sessionId?: string; refresh?: boolean } = {}
    ) => {
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          subjectType,
          action: "update",
          subjectId,
          userId: OWNER,
          data: { title: "x" },
          ...over,
          delivery: "full",
        })
      );
      await dispatchOwed(owed);
      return jobs.find((j) => j.eventId === owed.id);
    };
    const noted = async (room: string) =>
      (
        await q<{ content: string }>(
          `select content from messages where channel_id = $1 order by timestamp`,
          [room]
        )
      ).rows.map((r) => r.content);

    // By far the most edits: no room names it, no job to find that out.
    expect(await edit("entity", thing)).toBeUndefined();

    await name(rooms.here, "entity", thing, "created");
    await name(rooms.a, "entity", thing, "created");
    // Named twice in one room: still one line there.
    await name(rooms.a, "entity", thing, "updated");
    await name(rooms.b, "document", doc, "referenced");
    expect(await edit("entity", thing, { origin: "sync" })).toBeUndefined();

    const job = (await edit("entity", thing, { sessionId: work }))!;
    expect(await noted(rooms.a)).toEqual([]);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await noted(rooms.a)).toEqual([]);
    expect(await tell()).toBe(1);
    const line = (what: string) =>
      `[Cross-channel update] The ${what} was updated in another conversation.`;
    expect(await noted(rooms.a)).toEqual([line('task "Launch"')]);
    // The room the edit was made in already knows.
    expect(await noted(rooms.here)).toEqual([]);
    expect(await noted(rooms.b)).toEqual([]);
    expect(await appliedBy("builtin:edited-thing-told-in-its-rooms")).toBe(1);

    const onDoc = (await edit("document", doc))!;
    await handleReactions(onDoc);
    await handleReactions(onDoc);
    expect(await tell()).toBe(2);
    expect(await noted(rooms.b)).toEqual([line('document "Q3 plan"')]);

    // A status change is a move, not an edit: told the same way.
    const transitionId = randomUUID();
    const at = new Date().toISOString();
    await q(
      `insert into lifecycle_transition_outbox (transition_id, transition, created_at)
       values ($1, $2::jsonb, now())`,
      [
        transitionId,
        JSON.stringify({
          transitionId,
          subjectType: "entity",
          subjectId: thing,
          entityId: thing,
          profileSlug: "task",
          role: null,
          property: "taskStatus",
          from: "todo",
          to: "in-progress",
          fromCategory: "open",
          category: "active",
          actorKind: "human",
          actorClass: "human",
          userId: OWNER,
          agentUserId: null,
          sessionId: work,
          workspaceId: null,
          occurredAt: at,
          recordedAt: at,
        }),
      ]
    );
    await handleReactions({ transitionId });
    await handleReactions({ transitionId });
    expect(await tell()).toBe(3);
    expect(await noted(rooms.a)).toHaveLength(2);
    expect(await noted(rooms.here)).toEqual([]);

    // A role change refreshes its thing: no log row, read off the outbox, which
    // still holds it when the job's last retry comes.
    const refreshed = (await edit("entity", thing, {
      sessionId: work,
      refresh: true,
    }))!;
    expect(
      (await q(`select 1 from events where id = $1`, [refreshed.eventId])).rows
    ).toEqual([]);
    await q(
      `update event_outbox set emitted_at = now() - interval '2 hours' where id = $1`,
      [refreshed.eventId]
    );
    await pruneOwedEvents(db);
    expect((await handleReactions(refreshed)).applied).toBe(1);
    expect((await handleReactions(refreshed)).applied).toBe(0);
    expect(await tell()).toBe(4);
    expect(await noted(rooms.a)).toHaveLength(3);
  });

  it("decision: one an agent proposes asks its person once, and stops asking once decided", async () => {
    const home = await session("Pricing work");
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, type, title, properties, system_data, created_by_kind, agent_user_id, created_at, updated_at)
       values ($1, $2, 'decision', 'Pricing model', $3::jsonb, '{}'::jsonb, 'ai_agent', $4, now(), now())`,
      [
        id,
        OWNER,
        JSON.stringify({
          decisionStatus: "proposed",
          sourceSessionId: home,
          decisionOptions: [
            { label: "Per seat", value: "seat" },
            { label: "Usage based", value: "usage" },
          ],
        }),
        AGENT,
      ]
    );
    /** The create door owes this; the job it queued, if any. */
    const created = async (profileSlug: string) => {
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          subjectType: "entity",
          action: "create",
          subjectId: id,
          userId: OWNER,
          data: { profileSlug },
          delivery: "full",
        })
      );
      await dispatchOwed(owed);
      return jobs.find((j) => j.eventId === owed.id);
    };
    const asks = async () =>
      (
        await q<{ slots: Array<Record<string, unknown>> }>(
          `select expected_outputs as slots from focus_sessions where id = $1`,
          [home]
        )
      ).rows[0]!.slots.filter((s) => s.decisionId === id);

    // Any other kind, by far the most writes, queues no job to find that out.
    expect(await created("task")).toBeUndefined();
    const job = (await created("decision"))!;
    expect(await asks()).toEqual([]);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await asks()).toEqual([
      expect.objectContaining({ owner: "human", blockedReason: "decision" }),
    ]);
    expect(await appliedBy("builtin:proposed-decision-asks-you")).toBe(1);

    // Decided on the decision itself, then the first job once more, late.
    await q(
      `update entities set properties = properties || '{"decisionStatus":"accepted"}'::jsonb where id = $1`,
      [id]
    );
    await handleReactions(job);
    expect(await asks()).toEqual([
      expect.objectContaining({ retiredReason: "decision_resolved" }),
    ]);
  });

  it("pod-wide proposal: the pod's admin is told once; a space's or a decided one tells nobody", async () => {
    const podAdmin = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, system_slug) values ($1, 'Pod admin', $2, 'pod-admin')`,
      [podAdmin, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), podAdmin, OWNER]
    );
    /** A filed proposal, its fact owed as the insert door owes it; its job. */
    const file = async (space: string | null, status = "pending") => {
      const id = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, session_id)
         values ($1, $2, 'governance', $3, 'governance.tighten', '{}'::jsonb, $4, $5, $6)`,
        [id, space, randomUUID(), status, OWNER, randomUUID()]
      );
      const owed = await db.transaction((tx) =>
        oweEvent(tx, {
          subjectType: "proposal",
          action: "created",
          subjectId: id,
          userId: OWNER,
          data: { proposalStatus: "created" },
          delivery: "full",
        })
      );
      await dispatchOwed(owed);
      return { id, job: jobs.find((j) => j.eventId === owed.id)! };
    };

    const { id, job } = await file(null);
    expect(await notices("proposal.created", id)).toBe(0);
    await atTheCap(job);
    expect((await handleReactions(job)).applied).toBe(1);
    await q(`update notifications set status = 'read' where source_id = $1`, [
      id,
    ]);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await notices("proposal.created", id)).toBe(1);
    expect(await appliedBy("builtin:pod-wide-proposal-told")).toBe(1);

    for (const quiet of [await file(podAdmin), await file(null, "approved")]) {
      await handleReactions(quiet.job);
      expect(await notices("proposal.created", quiet.id)).toBe(0);
    }
  });
});

/**
 * WHAT THE PREVIOUS RELEASE STILL SENDS US, for ONE release.
 *
 * These five queues were fed by events. Each is a built-in rule now, but a pod
 * that updates still holds jobs the older version queued: deleting the queue
 * would delete them, and pg-boss 10.4.2 drops, in silence, a send to a queue
 * that does not exist. So each old job is handed to what replaced it, under
 * the key the rule itself uses: one event handled by both shows once.
 *
 *   queue                      handed to                       what makes it once
 *   connection-sync-approval   the one mint of the rule        one rule per connection
 *   interaction-note           the one door of "last spoke"    the date only moves forward
 *   dev-loop-observation       the fact's own reactions job    the job's key, the fact's id
 *   hydration-summary-post     `welcome_import`                the message id, from the old job
 *                                                              (that event was never a fact, so
 *                                                              no rule hears it too)
 *   cross-thread-notify        `tell_other_rooms`              the message id, from the edit or
 *                                                              the move (`toldFactId`) and the room
 *
 * TO DELETE once the release that carries this has reached every pod (the test
 * beside this file fails when `since` is older than `maxDays`): this file and
 * its tests, its lines in `workers/index.ts`, with the five names moved to
 * `RETIRED_QUEUES`; and what else reads the older version's leavings:
 *   - `actedOnByPod` (`reactions.ts`): read `podActs` alone again;
 *   - `announceUntoldBrokenAutomations` (api `scan-broken-automations.ts`);
 *   - `endAlreadyFired` (api `run-event-end.ts`).
 */
import type PgBoss from "pg-boss";
import { factJobId, getBoss } from "@synap/events";
import { OperationalEventTypes } from "@synap/events/event-types";
import { createLogger } from "@synap-core/core";
import {
  and,
  applyConnectionSyncApprovalForProposal,
  db,
  desc,
  drizzleSql,
  eq,
  eventOutbox,
  gte,
  lifecycleTransitionOutbox,
  lte,
  noteInteractionsFrom,
} from "@synap/database";
import { PREVIOUS_FACT_QUEUE } from "@synap-core/types";
import { DAY_MS, MINUTE_MS } from "@synap-core/types/time";
import {
  BUILT_IN_REACTIONS,
  isFactWhen,
  nextCause,
  type ReactionEffectKey,
  type ReactionFact,
} from "../utils/reactions.js";
import { reactionEffectOf } from "../utils/reaction-effects.js";
import {
  isNamedInARoom,
  namedItemOf,
  type NamedItem,
} from "../utils/rooms-naming.js";
import { queueFactReactions } from "./reactions.js";

const logger = createLogger({ module: "previous-release" });

const CROSS_THREAD_NOTIFY = "cross-thread-notify";

/** An old job, with what pg-boss recorded about it. */
type OldJob = Pick<PgBoss.JobWithMetadata<object>, "id" | "createdOn"> & {
  data: unknown;
};

const text = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null;
const texts = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/**
 * Run one rule's effect on an event that has no fact to read again. `factId`
 * is what the effect keys its writes on. A missing effect throws: the job is
 * retried, never finished.
 */
async function runEffect(
  key: ReactionEffectKey,
  event: Pick<ReactionFact, "type" | "subjectType" | "subjectId" | "userId"> & {
    factId: string;
    workspaceId: string | null;
    at: Date;
    data: Record<string, unknown>;
  }
): Promise<void> {
  const effect = reactionEffectOf(key);
  const reaction = BUILT_IN_REACTIONS.find(
    (r) => r.do.effect === key && isFactWhen(r.when)
  );
  if (!effect?.planFact || !reaction) {
    throw new Error(`the ${key} effect is not registered: the job did not run`);
  }
  const { factId, at, ...rest } = event;
  const fact: ReactionFact = {
    ...rest,
    kind: "fact",
    transitionId: factId,
    sessionId: null,
    agentUserId: null,
    occurredAt: at.toISOString(),
  };
  const cause = nextCause(reaction.id, fact);
  for (const write of await effect.planFact(fact, reaction)) {
    await effect.apply(write, { transition: fact, reaction, cause });
  }
}

/** How long before its job an edit may have been recorded (retries included). */
const EDITED_BEFORE_MS = DAY_MS;
/** The same for a move, which only its time names: the sweeper's 90 s, doubled. */
const MOVED_BEFORE_MS = 3 * MINUTE_MS;

/**
 * The id the rules know this edit or move by, so a line they already wrote in
 * a room is the line this job would write. The old job names neither: an
 * edit's id is found because the job's own id was derived from it; a move is
 * the thing's last one before the job. An edit made just after a move, itself
 * no fact, reads as that move: its room hears of the two once. Neither: the
 * job itself.
 */
async function toldFactId(item: NamedItem, job: OldJob): Promise<string> {
  const before = (ms: number) => new Date(job.createdOn.getTime() - ms);
  const edits = await db
    .select({ id: eventOutbox.id })
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.subjectKey, `${item.subjectType}:${item.subjectId}`),
        gte(eventOutbox.createdAt, before(EDITED_BEFORE_MS)),
        lte(eventOutbox.createdAt, job.createdOn)
      )
    );
  const edit = edits.find(
    (e) =>
      factJobId(e.id, CROSS_THREAD_NOTIFY, CROSS_THREAD_NOTIFY, 0) === job.id
  );
  if (edit) return edit.id;
  if (item.subjectType !== "entity") return job.id;
  const t = lifecycleTransitionOutbox;
  const [move] = await db
    .select({ id: t.transitionId })
    .from(t)
    .where(
      and(
        // The indexed spelling of a move's subject.
        drizzleSql`coalesce(${t.transition} ->> 'subjectId', ${t.transition} ->> 'entityId') = ${item.subjectId}`,
        // Its own lifecycle: a role's move told no room.
        drizzleSql`${t.transition} ->> 'role' is null`,
        gte(t.createdAt, before(MOVED_BEFORE_MS)),
        lte(t.createdAt, job.createdOn)
      )
    )
    .orderBy(desc(t.createdAt))
    .limit(1);
  return move?.id ?? job.id;
}

export const PREVIOUS_RELEASE_QUEUES: {
  /** The day these queues stopped being sent to. */
  since: string;
  maxDays: number;
  drains: Readonly<Record<string, (job: OldJob) => Promise<void>>>;
} = {
  since: "2026-12-27",
  maxDays: 30,
  drains: {
    async "connection-sync-approval"(job) {
      const d = (job.data ?? {}) as Record<string, unknown>;
      const proposalId = text(d.proposalId);
      const userId = text(d.userId);
      if (!proposalId || !userId) return;
      await applyConnectionSyncApprovalForProposal({ proposalId, userId });
    },

    async "interaction-note"(job) {
      const d = (job.data ?? {}) as Record<string, unknown>;
      const relationIds = texts(d.relationIds);
      const touchIds = texts(d.touchIds);
      if (relationIds.length > 0)
        await noteInteractionsFrom(db, { relationIds });
      else if (touchIds.length > 0)
        await noteInteractionsFrom(db, { touchIds });
    },

    async [PREVIOUS_FACT_QUEUE](job) {
      const eventId = text(
        (job.data as Record<string, unknown> | null)?.eventId
      );
      if (eventId) await queueFactReactions(eventId, getBoss());
    },

    async "hydration-summary-post"(job) {
      const d = (job.data ?? {}) as Record<string, unknown>;
      const userId = text(d.userId);
      if (!userId) return;
      await runEffect("welcome_import", {
        factId: job.id,
        type: OperationalEventTypes.HYDRATION_IMPORTED.type,
        subjectType: "hydration",
        subjectId: job.id,
        userId,
        workspaceId: text(d.workspaceId),
        at: job.createdOn,
        data: (d.data ?? {}) as Record<string, unknown>,
      });
    },

    async [CROSS_THREAD_NOTIFY](job) {
      const d = (job.data ?? {}) as Record<string, unknown>;
      const subjectId = text(d.subjectId);
      const item =
        subjectId &&
        namedItemOf({ subjectType: text(d.subjectType) ?? "", subjectId });
      // Most edits are of things no room names.
      if (!item || !(await isNamedInARoom(item))) return;
      await runEffect("tell_other_rooms", {
        factId: await toldFactId(item, job),
        type:
          item.subjectType === "document"
            ? OperationalEventTypes.DOCUMENT_UPDATED.type
            : OperationalEventTypes.ENTITY_UPDATED.type,
        subjectType: item.subjectType,
        subjectId: item.subjectId,
        userId: text(d.userId) ?? "system",
        workspaceId: text(d.workspaceId),
        at: job.createdOn,
        data: {},
      });
    },
  },
};

/** Work each of them (`registerAllWorkers`). A failure throws: pg-boss retries. */
export async function workPreviousReleaseQueues(boss: PgBoss): Promise<void> {
  const names = Object.keys(PREVIOUS_RELEASE_QUEUES.drains);
  for (const name of names) {
    const drain = PREVIOUS_RELEASE_QUEUES.drains[name]!;
    await boss.work(
      name,
      { includeMetadata: true },
      async ([job]: PgBoss.JobWithMetadata<object>[]) => {
        if (job) await drain(job);
      }
    );
  }
  logger.info({ queues: names }, "Registered workers: the previous release's");
}

/**
 * The facts every status read draws from (status-flow plan W0b): when a thing
 * entered its status (the transition log), what it waits on (owed slots,
 * pending proposals, `blocked_by` edges, holds, open PRs, open sub-sessions:
 * `readWaitingOnFor`), and the read-side category of a
 * playbook run. Shared by the per-object read (`status-read.ts`) and the
 * rollups (`status-rollup.ts`), so the two cannot disagree.
 *
 * Every reader here THROWS on a failed read; the caller says `unavailable`.
 */
import {
  and,
  asc,
  db,
  drizzleSql,
  entities,
  entityFacets,
  eq,
  events,
  focusSessions,
  inArray,
  isNull,
  links,
  listHolds,
  or,
  ProfileResolutionService,
  proposals,
  ProposalStatus,
  type HoldSubjectRef,
  uuidFromTextSql,
} from "@synap/database";
import { profiles, subjectEnteredStatus } from "@synap/database/schema";
import type { AnyColumn, SQL } from "drizzle-orm";
import {
  findLifecycleOption,
  parseHoldDevRef,
  parseHoldMovesRef,
  type LifecycleCategory,
  type RecordedHold,
  type TransitionSubjectType,
} from "@synap-core/types/lifecycle";
import {
  RUN_STATUS_DECLARATION,
  runStatusCategory,
  deriveWaitingOn,
  HOLD_ON_WAITING_ON,
  waitingOnReasonOf,
  type WaitingOnMark,
  type WaitingOnReason,
  type WaitingOnRef,
  type WaitingOnSource,
  type ThingBlockerClearedBy as WaitingOnSourceClearedBy,
} from "@synap-core/types/units";
import {
  holdDevRefNamed,
  parsePullRequestRef,
  type PullRequestRef,
  type PullRequestStateFacts,
} from "@synap-core/types";
import {
  releaseOnWords,
  type OpenBlocker,
} from "@synap-core/types/connections";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  buildObjectActionTitle,
  resolveWaitKindLabel,
  resolveWaitingOnReasonLabel,
} from "@synap-core/types/vocabulary";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  sessionReadableWhere,
  type SessionReader,
} from "../../access/session-visibility.js";
import { grantReadPredicate } from "../../access/grant-read.js";
import { entityReadVisibleWhere } from "../../access/entity-read-floor.js";
import type { EventReader } from "../../access/event-visibility.js";
import { OPEN_SESSION_STATUSES } from "../focus-sessions/session-statuses.js";
import { extractProposalName } from "../proposals/fingerprint.js";
import type { HeldSend } from "../channels/held-sends.js";
import type { ResolvedScope } from "../../utils/scope-filter.js";
import { readPodOwnerAiAvailability } from "../ai-availability/read.js";
import { isUuid } from "@synap-core/types/property-render";
import {
  readRequirementSources,
  requirementAskKey,
  type RequirementAsk,
} from "./requirement-sources.js";
import { DAY_MS } from "@synap-core/types/time";

/** Counts per lifecycle category; a category with none is left out. */
export type CategoryCounts = Partial<Record<LifecycleCategory, number>>;

/**
 * A playbook run's status, read as the RUN lifecycle: THE declaration
 * (`@synap-core/types/units` `RUN_STATUS_DECLARATION`, founder decision D9),
 * the same one `setRunStatus` moves a run by. Re-exported for the readers.
 */
export { RUN_STATUS_DECLARATION, runStatusCategory };

export function addCount(
  counts: CategoryCounts,
  category: LifecycleCategory | null,
  n: number
): void {
  if (category && n > 0) counts[category] = (counts[category] ?? 0) + n;
}

/**
 * A transition that ENTERED a status: not a re-hold, the move to the same
 * status that only re-dates the hold of a thing still paused (a check gate
 * whose AI judge still cannot run, `setSessionStatus` `rehold`). An event with
 * no `from` (written before moves carried it) counts. Read by both readers
 * below, so a held thing's "since" and its "moved" stay true.
 */
function enteredStatusSql(data: SQL | AnyColumn): SQL {
  return drizzleSql`NOT coalesce((${data}->>'from') = (${data}->>'to'), false)`;
}

/** `xs` as ONE Postgres array literal: each element quoted, `\` and `"` escaped. */
function textArrayLiteral(xs: readonly string[]): string {
  return `{${xs.map((x) => `"${x.replace(/[\\"]/g, "\\$&")}"`).join(",")}}`;
}

/**
 * When each subject last ENTERED its status: its latest transition event
 * (`<subject>.transition.completed`), an entity's own lifecycle only (a role's
 * move is the facet's). A subject with none is absent: the caller falls back
 * to a stored date and says the time was not measured. Goal and session
 * events carry their DELIVERY time (the sweeper, up to ~90 s after the move).
 * A re-hold is not an entry ({@link enteredStatusSql}).
 *
 * Read from the projection `subject_entered_status` (0556, keyed since 0558
 * by role and status): the subject's "any status" row (`role_key` '' and
 * `to_status` ''), kept by a trigger on `events` under this same rule, one key
 * lookup per subject. Read from the
 * log, the newest move ever has no time bound, and every call planned every
 * chunk of the hypertable (about 75 ms of planning, founder's pod, 19 Dec
 * 2026). The ids go as ONE `text[]` parameter, so no page of subjects can
 * reach the bind-parameter ceiling.
 */
export async function lastTransitionAt(
  refs: ReadonlyArray<{ type: TransitionSubjectType; id: string }>
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (refs.length === 0) return out;
  const types = [...new Set(refs.map((r) => r.type))];
  const ids = [...new Set(refs.map((r) => r.id))];
  const rows = await db
    .select({
      subjectType: subjectEnteredStatus.subjectType,
      subjectId: subjectEnteredStatus.subjectId,
      at: subjectEnteredStatus.enteredAt,
    })
    .from(subjectEnteredStatus)
    .where(
      and(
        inArray(subjectEnteredStatus.subjectType, types),
        eq(subjectEnteredStatus.roleKey, ""),
        eq(subjectEnteredStatus.toStatus, ""),
        drizzleSql`${subjectEnteredStatus.subjectId} = ANY(${textArrayLiteral(ids)}::text[])`
      )
    );
  for (const r of rows) {
    out.set(`${r.subjectType}:${r.subjectId}`, new Date(r.at));
  }
  return out;
}

/**
 * SQL predicate: the subject made a status move in the last `days` days — a
 * transition event of its type on the same log `lastTransitionAt` reads, on
 * the (subject_type, subject_id, timestamp) index. Any move in the window
 * counts; for a subject whose status is NOW `stale`, its latest move is the one
 * INTO `stale`, so for it this reads "went stale inside the window". The
 * window starts at an instant computed here, never `now()`: to the planner a
 * clock bound is no constant, and `events` (a hypertable) then plans every
 * chunk (176 ms of planning against 1.2 ms, founder's pod, 19 Dec 2026).
 */
export async function movedWithinDaysSql(
  subjectType: TransitionSubjectType,
  subjectId: AnyColumn | SQL,
  days: number
): Promise<SQL> {
  const { TRANSITION_EVENT_TYPES } = await import("@synap/events");
  return drizzleSql`EXISTS (
    SELECT 1 FROM events mw_e
    WHERE mw_e.subject_type = ${subjectType}
      AND mw_e.subject_id = ${subjectId}::text
      AND mw_e.type = ${TRANSITION_EVENT_TYPES[subjectType]}
      AND mw_e.timestamp >= ${new Date(Date.now() - days * DAY_MS).toISOString()}::timestamptz
      AND ${enteredStatusSql(drizzleSql.raw("mw_e.data"))}
  )`;
}

/**
 * The subjects whose moves a rollup counts: `rows` selects `id` and `key`
 * (the bucket it counts in) of subjects the CALLER can see, built through the
 * read floors. Joined on both event key columns, so the index answers it.
 */
export function movesOf(subjectType: TransitionSubjectType, rows: SQL): SQL {
  return drizzleSql`SELECT ${subjectType}::text AS st, m.id::text AS sid, m.key::text AS k FROM (${rows}) m`;
}

/**
 * Status moves since `since` of the given subjects (`movesOf` rows, UNION
 * ALL'd), per bucket. Counted from the transition log: a move made before the
 * door existed is not counted. THROWS.
 */
export async function countMovesSince(
  since: Date,
  subjects: SQL[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (subjects.length === 0) return out;
  const { TRANSITION_EVENT_TYPES } = await import("@synap/events");
  const types = drizzleSql.join(
    Object.values(TRANSITION_EVENT_TYPES).map((t) => drizzleSql`${t}`),
    drizzleSql`, `
  );
  const res = (await db.execute(drizzleSql`
    SELECT s.k AS k, cast(count(*) as integer) AS n
      FROM (${drizzleSql.join(subjects, drizzleSql` UNION ALL `)}) s
      JOIN ${events} e
        ON e.subject_type = s.st AND e.subject_id = s.sid
     WHERE e.type IN (${types})
       AND e.timestamp >= ${since.toISOString()}::timestamptz
     GROUP BY s.k`)) as
    Array<{ k: string; n: number }> | { rows: Array<{ k: string; n: number }> };
  for (const r of Array.isArray(res) ? res : res.rows) {
    out.set(r.k, Number(r.n));
  }
  return out;
}

/**
 * One owed slot as a waiting-on source: its class of blocker, whose it is and
 * the blocker it declares (plan e7f753db §9), so a thing's blocker
 * (`deriveThingBlocker`) and a wait episode read the same fields.
 */
export function owedSlotSource(s: {
  owner: "human" | "agent";
  blockedReason?: string | null;
  blocks?: { entityId?: string; to?: string } | null;
  blockerKey?: string | null;
  clearedBy?: WaitingOnSourceClearedBy | null;
}): WaitingOnSource {
  return {
    kind: "owed_slot",
    blockedReason: s.blockedReason ?? null,
    ...(s.owner === "agent" ? { owner: "agent" as const } : {}),
    ...(s.blocks ? { blocks: s.blocks } : {}),
    ...(s.blockerKey ? { blockerKey: s.blockerKey } : {}),
    ...(s.clearedBy ? { clearedBy: s.clearedBy } : {}),
  };
}

/** One waiting-on question: the facts that count for one set of things. */
export interface WaitingOnQuestion {
  /**
   * The caller floored this question's session ids at a CONTAINER the reader
   * may count — a goal's open runs, every member's, like its criterion marks:
   * its owed slots, holds and pull requests count for every one of them, and
   * a ref names its thing only when the reader may read that session (else
   * its reason's words, no id). Without it every source keeps the reader's
   * own session floor.
   */
  container?: boolean;
  /**
   * Owed slots: of these sessions, in a scope, or — `blocking` — every slot
   * that HOLDS UP these things (plan e7f753db §9, `listBlockingSlots`): a
   * person's owed slot on a session about the thing or naming it, and an
   * agent's slot that declares it blocks it. `blocking` questions are read
   * ONCE for every question, never one by one. (It replaced the per-thing
   * `subject` question, one read per thing.)
   */
  owed?:
    | { sessionIds: string[] }
    | { scope: ResolvedScope }
    | { blocking: string[] };
  /**
   * Pending proposals filed by these sessions, targeting these ids (any
   * target type: a goal's), or ON these things (`onThings`, entity ids:
   * THE "proposal on things" rule, `proposalOnThingsIn` — it targets the
   * thing, names it as its subject, or was filed in a session on it).
   */
  proposals?: {
    sessionIds?: string[];
    targetIds?: string[];
    onThings?: string[];
  };
  /** Nodes whose open `blocked_by` blockers count. */
  blockedNodes?: Array<{ kind: "session" | "entity" | "track"; id: string }>;
  /** Things whose CURRENT hold counts (a pause, read off the transition log). */
  holds?: HoldSubjectRef[];
  /**
   * Things whose CURRENT step declares a wait (`waits` on its lifecycle
   * option: "sent" waits on the client's reply). With `facetId`, the step of
   * that ROLE: the facet's status on the role's lifecycle (a lead in
   * outreach waits on their reply). A thing whose current hold this question
   * counts waits on that hold instead: the pause names it.
   */
  steps?: Array<{
    subjectType: "entity";
    subjectId: string;
    facetId?: string | null;
  }>;
  /** Sessions whose open pull request outcomes count, by their recorded state. */
  workUnitsOf?: string[];
  /** Sessions whose OPEN sub-sessions (`spawned_from`) count. */
  childrenOf?: string[];
  /** Things (a kind, or a role by its facet) whose current step's unmet `requires` count. */
  requirements?: RequirementAsk[];
}

/**
 * THE question a session's waiting-on asks — every source that can hold one
 * session up. statusOf and the continuation packet both ask it, so a session
 * waits on the same things wherever it is read.
 */
export function sessionWaitingOnQuestion(sessionId: string): WaitingOnQuestion {
  return {
    owed: { sessionIds: [sessionId] },
    proposals: { sessionIds: [sessionId] },
    blockedNodes: [{ kind: "session", id: sessionId }],
    holds: [{ subjectType: "focus_session", subjectId: sessionId }],
    workUnitsOf: [sessionId],
    childrenOf: [sessionId],
  };
}

/**
 * Who reads the waiting-on: THE session read rule (`sessionReadableWhere`;
 * `roster` is the door's, `rosterReadFor`, default owner-only).
 */
export type WaitingOnReader = Pick<SessionReader, "userId" | "roster"> & {
  /**
   * The event lens (`EventReader.lens`): the PR facts (events) are read under
   * it, as the work graph (`readGraphPullRequests`) and the packet's own work
   * units (`withPullRequestStates`) read theirs — a bound key's PR facts stay
   * in its workspace. Absent = every event the reader may see.
   */
  lens?: EventReader["lens"];
};

/**
 * What a set of things WAITS ON, in the goal's own vocabulary (R4,
 * `deriveWaitingOn`): one mark list for the whole set.
 * See {@link readWaitingOnFor}.
 */
export async function readWaitingOn(
  input: WaitingOnReader & WaitingOnQuestion
): Promise<WaitingOnMark[]> {
  const { userId, roster, lens, ...question } = input;
  const out = await readWaitingOnFor(
    { userId, roster, ...(lens !== undefined ? { lens } : {}) },
    new Map([["all", question]])
  );
  return out.get("all") ?? [];
}

/**
 * THE waiting-on collector (dev-work plan P0.1, P1.1): what each question's
 * things wait on, for MANY questions in a bounded number of queries. Every
 * status read (statusOf, the goal facts, the rollups) asks it; nothing else
 * collects waiting-on sources. The session-id sources are read once for every
 * question (per floor: the reader's own, and the container's when a question
 * is one); every `blocking` question (the slots holding things up) is ONE
 * read for all of them (`listBlockingSlots`); an owed question by scope is
 * its own read; the PR states are one more read, and which sessions the
 * reader may read, one after.
 *
 *   · owed slots — THE needs-you lens (`listNeedsYouOwed`), so a draft's
 *     ask-less slots never count here when needs-you leaves them out. Every
 *     slot in the lens counts, whatever its class: a stopped or older ask
 *     still holds the work up, it only leaves the needs-you headline. At most
 *     {@link WAITING_READ_CAP} per session;
 *   · the slots holding a thing up (`blocking`, plan e7f753db §9): the same
 *     lens for a person's slots, plus an agent's slot ONLY when it declares
 *     `blocks` (`listBlockingSlots`); at most {@link WAITING_READ_CAP} each;
 *   · pending proposals, under THE proposal user floor;
 *   · open `blocked_by` blockers (THE dependency read);
 *   · the current hold of a paused thing (`listHolds`, `HOLD_ON_WAITING_ON`);
 *   · the wait a thing's current step declares (`waits`, read through
 *     `getEffectiveLifecycle`), naming who or what its `refFrom` property
 *     holds only when the reader may read that thing;
 *   · open pull request outcomes, by what the pod recorded about them
 *     (`readPullRequestStates`, one read for every PR asked about): checks
 *     not settled wait on CI, green ones on the merge queue;
 *   · open sub-sessions;
 *   · a thing's current step's unmet `requires` (`requirement-sources.ts`).
 *
 * Each source names what is waited on (`WaitingOnMark.refs`), and only what
 * the reader may read: a session it may not read is counted (a container
 * question, or a hold on it) under its reason's words, never its id, label
 * or the mover's reason. The callers have floored the ids they ask about;
 * every source read is floored again on the reader. THROWS on a failed read.
 */
export async function readWaitingOnFor<K>(
  reader: WaitingOnReader,
  questions: ReadonlyMap<K, WaitingOnQuestion>
): Promise<Map<K, WaitingOnMark[]>> {
  const sources = await readWaitingOnSourcesFor(reader, questions);
  return new Map(
    [...sources].map(([key, s]) => [key, deriveWaitingOn(s)] as const)
  );
}

/**
 * The collector's SOURCES, before they are folded into marks: each one with
 * its own wait kind (`waitKindOf`) and ref, for what needs every wait apart
 * (the status watcher's wait episodes) and what a rollup counts per wait kind
 * (`countWaitKinds`). Same reads, same floors, same naming rule as
 * {@link readWaitingOnFor}, which folds them. THROWS.
 */
export async function readWaitingOnSourcesFor<K>(
  reader: WaitingOnReader,
  questions: ReadonlyMap<K, WaitingOnQuestion>
): Promise<Map<K, WaitingOnSource[]>> {
  const { userId } = reader;
  const asked = [...questions.entries()];
  const union = (
    pick: (q: WaitingOnQuestion) => readonly string[] | undefined,
    container?: boolean
  ) => [
    ...new Set(
      asked
        .filter(
          ([, q]) => container === undefined || !!q.container === container
        )
        .flatMap(([, q]) => pick(q) ?? [])
    ),
  ];
  const owedIdsOf = (q: WaitingOnQuestion) =>
    q.owed && "sessionIds" in q.owed ? q.owed.sessionIds : undefined;
  const blockingIdsOf = (q: WaitingOnQuestion) =>
    q.owed && "blocking" in q.owed ? q.owed.blocking : undefined;
  const blockingThingIds = union(blockingIdsOf);
  const owedSessionIds = union(owedIdsOf, false);
  const owedContainerIds = union(owedIdsOf, true);
  const proposalSessionIds = union((q) => q.proposals?.sessionIds);
  const proposalTargetIds = union((q) => q.proposals?.targetIds);
  const proposalThingIds = union((q) => q.proposals?.onThings).filter((id) =>
    isUuid(id)
  );
  const nodes = [
    ...new Map(
      asked
        .flatMap(([, q]) => q.blockedNodes ?? [])
        .map((n) => [`${n.kind}:${n.id}`, n])
    ).values(),
  ];
  const holdSubjects = [
    ...new Map(
      asked.flatMap(([, q]) => q.holds ?? []).map((h) => [holdKey(h), h])
    ).values(),
  ];
  const unitSessionIds = union((q) => q.workUnitsOf, false);
  const unitContainerIds = union((q) => q.workUnitsOf, true);
  const parentIds = union((q) => q.childrenOf);
  const stepAsks = [
    ...new Map(
      asked
        .flatMap(([, q]) => q.steps ?? [])
        .map((st) => [stepKey(st), st] as const)
    ).values(),
  ];

  // Loaded late: these reach the router layer, the event floor or the packet.
  const [
    { readDependencyFacts },
    { proposalUserFloor },
    { listNeedsYouOwed },
    { listBlockingSlots },
    { proposalOnThingsIn },
    { readHeld },
    { leaveUnreadableRequestsUnnamed },
  ] = await Promise.all([
    import("../links/dependency-links.js"),
    import("../../routers/proposals/scope-conditions.js"),
    import("../signals/needs-you-owed.js"),
    import("../focus-sessions/owed-outputs.js"),
    import("../focus-sessions/session-subject-where.js"),
    import("../channels/held-sends.js"),
    import("../proposals/record-gate.js"),
  ]);
  // The asked things, as SQL: which of them each proposal is on.
  const thingIdList = proposalThingIds.length
    ? drizzleSql.join(
        proposalThingIds.map((id) => drizzleSql`${id}`),
        drizzleSql`, `
      )
    : null;
  const unscoped: ResolvedScope = {
    workspaceLens: undefined,
    projectLens: undefined,
  };
  // Bounded by the session ids; capped per session below, so one session's
  // many slots never crowd another's out.
  const owedOf = (sessionIds: string[], containerFloored: boolean) =>
    sessionIds.length
      ? listNeedsYouOwed({
          userId,
          scope: unscoped,
          sessionIds,
          ...(containerFloored ? { containerFloored } : {}),
          limit: Number.MAX_SAFE_INTEGER,
          // Every owed slot is a wait, whatever its class: no PR read here.
          withoutOpenPrFact: true,
          // No need-you card is drawn from here.
          withoutBlockedThings: true,
        })
      : Promise.resolve([]);
  const [
    owedBySessions,
    owedByContainers,
    owedByQuestion,
    blockingSlots,
    pending,
    deps,
    holds,
    units,
    children,
    stepWaits,
    requirementSources,
  ] = await Promise.all([
    owedOf(owedSessionIds, false),
    owedOf(owedContainerIds, true),
    // A scope is its own question (one read each).
    Promise.all(
      asked.map(([, q]) =>
        q.owed && "scope" in q.owed
          ? listNeedsYouOwed({
              userId,
              scope: q.owed.scope,
              limit: WAITING_READ_CAP,
              withoutOpenPrFact: true,
              withoutBlockedThings: true,
            })
          : Promise.resolve(null)
      )
    ),
    // Every `blocking` question in ONE read (plan e7f753db §9).
    listBlockingSlots({ userId, thingIds: blockingThingIds }),
    proposalSessionIds.length +
      proposalTargetIds.length +
      proposalThingIds.length >
    0
      ? db
          .select({
            id: proposals.id,
            sessionId: proposals.sessionId,
            targetId: proposals.targetId,
            targetType: proposals.targetType,
            proposalType: proposals.proposalType,
            data: proposals.data,
            // The asked things this proposal is ON (THE rule, per thing).
            onThings: thingIdList
              ? drizzleSql<string[]>`ARRAY(
                  SELECT x FROM unnest(ARRAY[${thingIdList}]::text[]) AS x
                  WHERE ${proposalOnThingsIn(drizzleSql`x`)})`
              : drizzleSql<string[]>`ARRAY[]::text[]`,
          })
          .from(proposals)
          .where(
            and(
              eq(proposals.status, ProposalStatus.PENDING),
              proposalUserFloor(userId),
              or(
                proposalSessionIds.length
                  ? inArray(proposals.sessionId, proposalSessionIds)
                  : undefined,
                proposalTargetIds.length
                  ? inArray(proposals.targetId, proposalTargetIds)
                  : undefined,
                thingIdList ? proposalOnThingsIn(thingIdList) : undefined
              )
            )
          )
      : Promise.resolve([]),
    nodes.length ? readDependencyFacts(nodes, userId) : null,
    holdSubjects.length
      ? listHolds(db, { subjects: holdSubjects })
      : Promise.resolve([]),
    readOpenWorkUnits(reader, unitSessionIds, unitContainerIds),
    readOpenChildren(reader, parentIds),
    readStepWaits(userId, stepAsks),
    readRequirementSources(
      userId,
      asked.flatMap(([, q]) => q.requirements ?? [])
    ),
  ]);

  // Which of the sessions behind a source the reader may READ: only those
  // are named. A hold's `until.moves` session is one too.
  // Both read only what the fan-out above returned: run together.
  const readableRead = readableSessionIds(reader, [
    ...owedContainerIds,
    ...unitSessionIds,
    ...unitContainerIds,
    ...holds.flatMap((h) => {
      const until = h.hold.until;
      const moves =
        until && "moves" in until ? parseHoldMovesRef(until.moves) : null;
      return [
        ...(h.subjectType === "focus_session" ? [h.subjectId] : []),
        ...(moves?.subjectType === "focus_session" ? [moves.subjectId] : []),
      ];
    }),
  ]);

  // An `ai:` hold's wait kind is whose move AI is NOW (the pod owner's view:
  // a payer's state, or the AI service's): read once, only when one waits.
  const aiRead = holds.some((h) => {
    const until = h.hold.until;
    return (
      until != null &&
      "moves" in until &&
      parseHoldDevRef(until.moves)?.kind === "ai"
    );
  })
    ? readPodOwnerAiAvailability().then((v) => v.availability?.kind ?? null)
    : Promise.resolve(null);
  const [readable, aiKind, named] = await Promise.all([
    readableRead,
    aiRead,
    leaveUnreadableRequestsUnnamed(pending, { userId }),
  ]);
  const wordsOf = new Map(named.map((p) => [p.id, p.data]));

  const holdOf = new Map(holds.map((h) => [holdKey(h), h]));
  const out = new Map<K, WaitingOnSource[]>();
  asked.forEach(([key, q], i) => {
    const sources: WaitingOnSource[] = [];
    const owedIds = new Set(owedIdsOf(q) ?? []);
    const perSession = new Map<string, number>();
    const owed =
      owedByQuestion[i] ??
      (q.container ? owedByContainers : owedBySessions).filter((s) => {
        if (!owedIds.has(s.sessionId)) return false;
        const n = (perSession.get(s.sessionId) ?? 0) + 1;
        perSession.set(s.sessionId, n);
        return n <= WAITING_READ_CAP;
      });
    for (const s of owed) {
      const source = owedSlotSource({ ...s, owner: "human" });
      sources.push(
        !q.container || readable.has(s.sessionId)
          ? {
              ...source,
              ref: { kind: "slot", id: s.sessionId, label: s.label },
            }
          : unnamed(source)
      );
    }
    // The slots holding up this question's things: the reader's own sessions
    // (the owner floor), so each is named. Capped per question like the
    // per-session owed read, so one thing's history never floods a card.
    const blockingIds = new Set(blockingIdsOf(q) ?? []);
    if (blockingIds.size > 0) {
      let n = 0;
      for (const s of blockingSlots) {
        if (!s.thingIds.some((id) => blockingIds.has(id))) continue;
        if (++n > WAITING_READ_CAP) break;
        sources.push({
          ...owedSlotSource(s),
          ref: { kind: "slot", id: s.sessionId, label: s.label },
        });
      }
    }
    const bySession = new Set(q.proposals?.sessionIds ?? []);
    const byTarget = new Set(q.proposals?.targetIds ?? []);
    const onThings = new Set(q.proposals?.onThings ?? []);
    for (const p of pending) {
      const about =
        (p.sessionId != null && bySession.has(p.sessionId)) ||
        (p.targetId != null && byTarget.has(p.targetId)) ||
        (Array.isArray(p.onThings) &&
          p.onThings.some((id) => onThings.has(id)));
      if (!about) continue;
      sources.push({
        kind: "pending_proposal",
        ...pendingProposalBlocker(p.proposalType, readHeld(p.data)),
        ref: {
          kind: "proposal",
          id: p.id,
          label: buildObjectActionTitle({
            action: p.proposalType,
            objectKind: p.targetType,
            objectName: extractProposalName(wordsOf.get(p.id)) ?? null,
            mood: "imperative",
          }),
        },
      });
    }
    for (const n of q.blockedNodes ?? []) {
      for (const b of deps?.get(`${n.kind}:${n.id}`)?.blockers ?? []) {
        sources.push({ kind: "blocked_by", ref: blockerRef(b) });
      }
    }
    const heldHere = new Set<string>();
    for (const h of q.holds ?? []) {
      const held = holdOf.get(holdKey(h));
      if (!held) continue;
      heldHere.add(holdKey(h));
      const moves =
        held.hold.until && "moves" in held.hold.until
          ? held.hold.until.moves
          : null;
      // The dev fact it waits on (pr / main / job / ai) names its wait kind;
      // for AI, with whose move it is now.
      const devRef = moves ? (parseHoldDevRef(moves)?.kind ?? null) : null;
      const source: WaitingOnSource = {
        kind: "hold",
        on: held.hold.on,
        devRef,
        ...(devRef === "ai" ? { aiKind } : {}),
      };
      sources.push(
        h.subjectType === "focus_session" && !readable.has(h.subjectId)
          ? unnamed(source)
          : { ...source, ref: holdWaitingOnRef(held.hold, readable) }
      );
    }
    for (const st of q.steps ?? []) {
      // A paused thing (or role) waits on its hold: the pause names it.
      if (heldHere.has(stepKey(st))) continue;
      const wait = stepWaits.get(stepKey(st));
      if (wait) sources.push(wait);
    }
    for (const sid of q.workUnitsOf ?? []) {
      // Another question's container may have read a session this one may not.
      if (!q.container && !readable.has(sid)) continue;
      for (const u of units.get(sid) ?? []) {
        const source: WaitingOnSource = {
          kind: "work_unit",
          state: u.facts.state,
          ...(u.facts.checks ? { checks: u.facts.checks } : {}),
        };
        sources.push(
          !q.container || readable.has(sid)
            ? {
                ...source,
                ref: { kind: "pull_request", url: u.url, label: u.label },
              }
            : unnamed(source)
        );
      }
    }
    for (const sid of q.childrenOf ?? []) {
      for (const c of children.get(sid) ?? []) {
        sources.push({
          kind: "child_session",
          ref: { kind: "session", id: c.id, label: c.title },
        });
      }
    }
    for (const r of q.requirements ?? [])
      sources.push(...(requirementSources.get(requirementAskKey(r)) ?? []));
    out.set(key, sources);
  });
  return out;
}

/** Owed slots read per session (and per subject or scope question): a count past it is a floor. */
export const WAITING_READ_CAP = 100;

const holdKey = (h: HoldSubjectRef) =>
  `${h.subjectType}:${h.subjectId}:${h.facetId ?? ""}`;

/** A step question's key: the same shape as its hold's, so a pause wins. */
const stepKey = (st: NonNullable<WaitingOnQuestion["steps"]>[number]) =>
  holdKey({
    subjectType: st.subjectType,
    subjectId: st.subjectId,
    ...(st.facetId ? { facetId: st.facetId } : {}),
  });

/**
 * What a pending proposal holds a thing on: its type, as a stable blocker key
 * (approve the draft); a send HELD until they act (`data.held`,
 * `held-sends.ts`) waits on THEM, keyed by why it cannot go yet
 * (`not_connected`). Pure.
 */
export function pendingProposalBlocker(
  proposalType: string,
  held: Pick<HeldSend, "errorClass"> | null
): { blockerKey: string; held?: true } {
  return held
    ? { blockerKey: held.errorClass, held: true }
    : { blockerKey: proposalType };
}

/** `person:<uuid>`-style refs a mover writes: the id, never shown as words. */
const TYPED_ID =
  /^[a-z_]+:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * A source on a session the reader may count but not read: its reason's
 * words, no id, nothing the session's people wrote (as `blockerRef` does for
 * a hidden blocker).
 */
function unnamed(source: WaitingOnSource): WaitingOnSource {
  const reason = waitingOnReasonOf(source);
  return reason
    ? {
        ...source,
        ref: { kind: "thing", label: resolveWaitingOnReasonLabel(reason) },
      }
    : source;
}

/**
 * What a hold names, as a ref: its reason in the mover's words, else its
 * date, else its reason's words. A `<kind>:<uuid>` ref is an id, never shown.
 * With `readable`, a session it resumes on is named only when the reader may
 * read it. A hold on a DEV FACT names that fact, in the hold line's words
 * (`holdDevRefNamed`): `backend#539` with its GitHub page, `backend main`;
 * a devbox job as "Tests running" (D-R4).
 */
export function holdWaitingOnRef(
  hold: RecordedHold,
  readable?: ReadonlySet<string>
): WaitingOnRef {
  const until = hold.until;
  const dev = until && "moves" in until ? holdDevRefNamed(until.moves) : null;
  if (dev) {
    // A devbox job reaches a person as "Tests running", never its raw name
    // (decision D-R4); the session's own jobs list is where it opens.
    if (dev.ref.kind === "job") {
      return {
        kind: "thing",
        label: resolveWaitKindLabel("devbox_job"),
        waitKind: "devbox_job",
      };
    }
    return dev.url
      ? { kind: "pull_request", url: dev.url, label: dev.label }
      : { kind: "thing", label: dev.label };
  }
  const parsed =
    until && "moves" in until ? parseHoldMovesRef(until.moves) : null;
  const moves =
    parsed?.subjectType === "focus_session" &&
    readable &&
    !readable.has(parsed.subjectId)
      ? null
      : parsed;
  const typed = hold.ref ? TYPED_ID.exec(hold.ref) : null;
  const kind: WaitingOnRef["kind"] =
    moves?.subjectType === "focus_session"
      ? "session"
      : hold.on === "person"
        ? "person"
        : hold.on === "decision"
          ? "decision"
          : "thing";
  const id = moves?.subjectId ?? typed?.[1];
  const said = hold.reason?.trim() || (!typed && hold.ref?.trim()) || null;
  const reason = HOLD_ON_WAITING_ON[hold.on];
  return {
    kind,
    ...(id ? { id } : {}),
    label:
      said ??
      (until && "date" in until
        ? until.date.slice(0, 10)
        : resolveWaitingOnReasonLabel(reason)),
  };
}

/** Which of `sessionIds` the reader may read (THE session read rule). THROWS. */
async function readableSessionIds(
  reader: WaitingOnReader,
  sessionIds: readonly string[]
): Promise<Set<string>> {
  const ids = [...new Set(sessionIds)].filter((id) => isUuid(id));
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(and(inArray(focusSessions.id, ids), sessionReadableWhere(reader)));
  return new Set(rows.map((r) => r.id));
}

/** A blocker as a ref: named only when the reader may see it. */
function blockerRef(b: OpenBlocker): WaitingOnRef {
  if (b.hidden) {
    return {
      kind: "thing",
      label: resolveWaitingOnReasonLabel("another_work"),
    };
  }
  const name = b.title?.trim() || resolveWaitingOnReasonLabel("another_work");
  return {
    kind: b.kind === "session" ? "session" : "thing",
    id: b.id,
    // Released by a PR's merge: the label says so ("waits on backend#12 merging").
    label: b.releaseOn
      ? `${name}: ${releaseOnWords(b.releaseOn, b.dropped)}`
      : name,
  };
}

/**
 * The OPEN pull request outcomes of these sessions (an outcome not met nor
 * retired, `workUnitsSection`) that the pod recorded a state for, per
 * session: `sessionIds` under the reader's session floor, `containerIds`
 * (a container question's, floored by its caller) under the calling key's
 * grant alone. A PR with no recorded fact is left out (never guessed). One
 * read of the sessions, one of the PR states. THROWS.
 */
export async function readOpenWorkUnits(
  reader: WaitingOnReader,
  sessionIds: readonly string[],
  containerIds: readonly string[] = []
): Promise<
  Map<
    string,
    Array<{ url: string; label: string; facts: PullRequestStateFacts }>
  >
> {
  const out = new Map<
    string,
    Array<{ url: string; label: string; facts: PullRequestStateFacts }>
  >();
  if (sessionIds.length + containerIds.length === 0) return out;
  const [
    { workUnitsSection },
    { readPullRequestStates, pullRequestKey, prFactsSinceFor },
  ] = await Promise.all([
    import("../focus-sessions/continuation-packet.js"),
    import("../dev-loop/pr-state.js"),
  ]);
  const rows = await db
    .select({
      id: focusSessions.id,
      expectedOutputs: focusSessions.expectedOutputs,
      createdAt: focusSessions.createdAt,
    })
    .from(focusSessions)
    .where(
      or(
        sessionIds.length
          ? and(
              inArray(focusSessions.id, [...sessionIds]),
              sessionReadableWhere(reader)
            )
          : undefined,
        containerIds.length
          ? and(
              inArray(focusSessions.id, [...containerIds]),
              grantReadPredicate(focusSessions)
            )
          : undefined
      )
    );
  const open: Array<{
    sessionId: string;
    url: string;
    label: string;
    ref: PullRequestRef;
    createdAt: Date | string | null;
  }> = [];
  for (const row of rows) {
    const all = Array.isArray(row.expectedOutputs)
      ? (row.expectedOutputs as ExpectedOutput[]).filter(
          (s) => !!s && typeof s === "object"
        )
      : [];
    const units = workUnitsSection(all, { uncapped: true });
    if (units.status !== "ok") continue;
    for (const u of units.items) {
      if (u.state === "met" || u.state === "retired" || !u.url) continue;
      const ref = parsePullRequestRef(u.url);
      if (ref)
        open.push({
          sessionId: row.id,
          url: u.url,
          label: u.label,
          ref,
          createdAt: row.createdAt,
        });
    }
  }
  if (open.length === 0) return out;
  const states = await readPullRequestStates(
    open.map((o) => o.ref),
    {
      userId: reader.userId,
      roster: reader.roster ?? false,
      ...(reader.lens !== undefined ? { lens: reader.lens } : {}),
    },
    undefined,
    { since: prFactsSinceFor(open.map((o) => o.createdAt)) }
  );
  for (const o of open) {
    const facts = states.get(pullRequestKey(o.ref));
    if (!facts) continue;
    const list = out.get(o.sessionId) ?? [];
    list.push({ url: o.url, label: o.label, facts });
    out.set(o.sessionId, list);
  }
  return out;
}

/**
 * The wait each thing's CURRENT step declares (`LifecycleOption.waits`), as a
 * `step` source, keyed like its question ({@link stepKey}): only for a thing
 * the reader may read, standing in a declared option that waits. A thing's
 * own step is its status on its kind's lifecycle; a ROLE's (`facetId`) is the
 * facet's status on the role's lifecycle, read under THE facet floor
 * (`roleVisibilityConditions`, as `readThingRoles`), and its `refFrom` read
 * off the facet's properties. Its ref names the thing its `refFrom` property
 * holds (an entity id on the row) when the reader may read that thing: its
 * title, as a `person` door for a person, else a `thing`. Otherwise the wait
 * is counted under its reason's words, never an id ({@link unnamed}). One
 * read of the things, one of the roles, one lifecycle read per kind or role,
 * one read of the named things. THROWS.
 */
async function readStepWaits(
  userId: string,
  asks: ReadonlyArray<NonNullable<WaitingOnQuestion["steps"]>[number]>
): Promise<Map<string, WaitingOnSource>> {
  const out = new Map<string, WaitingOnSource>();
  const valid = asks.filter(
    (a) => isUuid(a.subjectId) && (a.facetId == null || isUuid(a.facetId))
  );
  const ids = [
    ...new Set(valid.filter((a) => a.facetId == null).map((a) => a.subjectId)),
  ];
  const facetAsks = valid.filter((a) => a.facetId != null);
  if (ids.length + facetAsks.length === 0) return out;
  /** One row standing in a step: a thing's own, or one of its roles. */
  type StepRow = {
    key: string;
    id: string;
    status: string | null;
    profileId: string | null;
    workspaceId: string | null;
    properties: unknown;
  };
  const [own, roles] = await Promise.all([
    ids.length
      ? db
          .select({
            id: entities.id,
            status: entities.status,
            profileId: entities.profileId,
            workspaceId: entities.workspaceId,
            properties: entities.properties,
          })
          .from(entities)
          .where(
            and(
              inArray(entities.id, ids),
              isNull(entities.deletedAt),
              entityReadVisibleWhere(userId)
            )
          )
      : Promise.resolve([]),
    facetAsks.length
      ? (async () => {
          const { roleVisibilityConditions } =
            await import("../lifecycle/status-groups.js");
          const visible = await roleVisibilityConditions({
            userId,
            lensWorkspaceId: undefined,
            listing: false,
          });
          return db
            .select({
              facetId: entityFacets.id,
              id: entityFacets.entityId,
              status: entityFacets.status,
              profileId: entityFacets.profileId,
              workspaceId: entityFacets.workspaceId,
              properties: entityFacets.properties,
            })
            .from(entityFacets)
            .innerJoin(entities, eq(entities.id, entityFacets.entityId))
            .where(
              and(
                inArray(entityFacets.id, [
                  ...new Set(facetAsks.map((a) => a.facetId!)),
                ]),
                isNull(entityFacets.deletedAt),
                isNull(entities.deletedAt),
                ...visible
              )
            );
        })()
      : Promise.resolve([]),
  ]);
  const rows: StepRow[] = [
    ...own.map((r) => ({
      ...r,
      key: stepKey({ subjectType: "entity", subjectId: r.id }),
    })),
    ...roles.map(({ facetId, ...r }) => ({
      ...r,
      key: stepKey({ subjectType: "entity", subjectId: r.id, facetId }),
    })),
  ];
  const resolver = new ProfileResolutionService(db);
  const lifecycles = new Map<
    string,
    ReturnType<typeof resolver.getEffectiveLifecycle>
  >();
  const waiting: Array<{
    key: string;
    id: string;
    source: WaitingOnSource;
    reason: WaitingOnReason;
    refId: string | null;
  }> = [];
  for (const r of rows) {
    if (!r.profileId || !r.status) continue;
    let read = lifecycles.get(r.profileId);
    if (!read) {
      read = resolver.getEffectiveLifecycle(r.profileId, r.workspaceId);
      lifecycles.set(r.profileId, read);
    }
    const waits = findLifecycleOption(await read, r.status)?.waits;
    if (!waits) continue;
    const source: WaitingOnSource = {
      kind: "step",
      on: waits.on,
      ...(waits.waitKind ? { waitKind: waits.waitKind } : {}),
    };
    // A step parked on nobody makes no mark: nothing to read or name.
    const reason = waitingOnReasonOf(source);
    if (!reason) continue;
    const props = (r.properties ?? {}) as Record<string, unknown>;
    const value = waits.refFrom ? props[waits.refFrom] : undefined;
    waiting.push({
      key: r.key,
      id: r.id,
      source,
      reason,
      refId:
        typeof value === "string" && isUuid(value) && value !== r.id
          ? value
          : null,
    });
  }
  const refIds = [
    ...new Set(waiting.flatMap((w) => (w.refId ? [w.refId] : []))),
  ];
  // Only a thing the reader may read is named.
  const named = new Map<
    string,
    { title: string | null; profileSlug: string | null }
  >();
  if (refIds.length) {
    const refs = await db
      .select({
        id: entities.id,
        title: entities.title,
        profileSlug: profiles.slug,
      })
      .from(entities)
      .leftJoin(profiles, eq(profiles.id, entities.profileId))
      .where(
        and(
          inArray(entities.id, refIds),
          isNull(entities.deletedAt),
          entityReadVisibleWhere(userId)
        )
      );
    for (const r of refs) named.set(r.id, r);
  }
  for (const w of waiting) {
    const ref = w.refId ? named.get(w.refId) : undefined;
    if (!ref) {
      out.set(w.key, unnamed(w.source));
      continue;
    }
    out.set(w.key, {
      ...w.source,
      ref: {
        kind: ref.profileSlug === "person" ? "person" : "thing",
        id: w.refId!,
        label: ref.title?.trim() || resolveWaitingOnReasonLabel(w.reason),
      },
    });
  }
  return out;
}

/** The OPEN sub-sessions (`child --spawned_from--> parent`) of each parent. THROWS. */
async function readOpenChildren(
  reader: WaitingOnReader,
  parentIds: readonly string[]
): Promise<Map<string, Array<{ id: string; title: string }>>> {
  const out = new Map<string, Array<{ id: string; title: string }>>();
  if (parentIds.length === 0) return out;
  const rows = await db
    .select({
      parentId: links.toId,
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
    })
    .from(links)
    .innerJoin(
      focusSessions,
      eq(focusSessions.id, uuidFromTextSql(drizzleSql`${links.fromId}`))
    )
    .where(
      and(
        eq(links.fromType, "session"),
        eq(links.toType, "session"),
        eq(links.linkType, "spawned_from"),
        inArray(links.toId, [...parentIds]),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
        sessionReadableWhere(reader)
      )
    )
    .orderBy(asc(focusSessions.createdAt));
  for (const r of rows) {
    const list = out.get(r.parentId) ?? [];
    list.push({ id: r.id, title: resolveSessionTitle(r) });
    out.set(r.parentId, list);
  }
  return out;
}

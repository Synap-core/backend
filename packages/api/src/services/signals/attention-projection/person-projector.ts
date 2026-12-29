/**
 * The needs-you kinds that belong to a PERSON, not to one session: their
 * proposal clusters, notifications, access requests, space invites,
 * convertible goals and unfinished captures. One (person, family) is
 * recomputed whole, with the reads `signals.needsYou` itself makes at Home
 * (the full floor) and `unionNeedsYou`; each read is bounded by its own scan
 * cap, as the live read is.
 *
 * `attentionKey` is `<signal id>|<user id>`: two people can owe the same
 * signal id (a pod admin's access request, the one convertible-goals card),
 * and the table's primary key is the attention key alone.
 *
 * A failed read throws (the job retries): an empty answer would settle rows.
 *
 * SESSION-KIND-LENS-EXEMPT: reads session ids to project captures, never returns a session row.
 */
import {
  and,
  db,
  eq,
  getDb,
  inArray,
  isNull,
  needsYouItems,
} from "@synap/database";
import { resolveScope } from "../../../utils/scope-filter.js";
import { rosterReadFor } from "../../../access/session-visibility.js";
import { AccessContext } from "../../../access/index.js";
import { needsYouRole } from "../../../notifications/registry.js";
import { listDraftAskSlots } from "../../focus-sessions/draft-asks.js";
import { listOpenAccessRequestRows } from "../../access-requests/requests.js";
import { readBlockingOpenPr } from "../../focus-sessions/owed-outputs.js";
import { listUnfinishedCaptures } from "../../intake/capture-room.js";
import { listSessionsAwaitingReview } from "../../projects/project-needs-you.js";
import {
  ACCESS_REQUEST_SCAN_LIMIT,
  listHeldAgents,
  listPendingAppRequests,
  listPendingIssuers,
  listPendingKeyRequests,
  podAdminCheck,
} from "../access-requests.js";
import { listGuidesOff } from "../../capabilities/guides-left-off.js";
import { listBrokenConnections } from "../broken-connections.js";
import { readClusterSessions } from "../cluster-sessions.js";
import { listConvertibleGoals } from "../convertible-goals.js";
import { listLandedNeedsPerson } from "../landed-needs.js";
import {
  resolveNotificationContainers,
  sessionsWithOwedSlot,
} from "../lens-containers.js";
import { listNeedsYouOwed } from "../needs-you-owed.js";
import {
  signalFromCluster,
  unionNeedsYou,
  type Signal,
  type SignalKind,
} from "../needs-you-union.js";
import { openQuestionsOfSessions } from "../open-question-sessions.js";
import { listProposedDecisionsPerson } from "../proposed-decisions.js";
import { listOpenSpaceInvites } from "../space-invites.js";
import type { ComputedAttentionRow } from "./diff.js";
import { toAttentionRow, writeAttentionRows } from "./rows.js";

/** Family → the one signal kind it owns (and alone settles). */
export const PERSON_FAMILIES = {
  proposal: "proposal-cluster",
  notification: "notification",
  access: "access-request",
  invite: "space-invite",
  convertible: "convertible-goals",
  capture: "capture",
} as const satisfies Record<string, SignalKind>;

export type PersonFamily = keyof typeof PERSON_FAMILIES;

export const PERSON_KINDS: readonly SignalKind[] =
  Object.values(PERSON_FAMILIES);

/** The live read's own page sizes (`signals.ts`). */
const CLUSTER_LIMIT = 100;
const NOTIFICATION_LIMIT = 100;

export const personKey = (userId: string, signalId: string) =>
  `${signalId}|${userId}`;

export const signalIdOfPersonKey = (key: string) =>
  key.slice(0, key.lastIndexOf("|"));

/** The person's read context (named, so its declaration emits). */
export interface PersonContext {
  db: Awaited<ReturnType<typeof getDb>>;
  authenticated: true;
  userId: string;
  agentUserId: undefined;
  workspaceId: null;
  user: null;
  session: null;
  freshAttention: true;
}

/** The person themself at the full floor, as their own session. */
export async function personContext(userId: string): Promise<PersonContext> {
  return {
    db: await getDb(),
    authenticated: true,
    userId,
    // A person, never an agent (`rosterReadFor`).
    agentUserId: undefined,
    workspaceId: null,
    user: null,
    session: null,
    // Never a kept answer: it is compared with rows written just now.
    freshAttention: true,
  };
}

interface Computed {
  signals: Signal[];
  /** signal id → the one space it lives in. */
  workspaces?: Map<string, string | null>;
}

const NOTHING_ELSE = { clusters: [], notifications: [], owedSlots: [] };

const ownedBy = (userId: string) => ({
  userId,
  scope: resolveScope({}, { workspaceId: [] }),
});

const COMPUTE: Record<PersonFamily, (userId: string) => Promise<Computed>> = {
  async proposal(userId) {
    // Lazy: a service does not put a router in its import graph.
    const { proposalsRouter } = await import("../../../routers/proposals.js");
    const ctx = await personContext(userId);
    const reader = { userId, roster: rosterReadFor(ctx) };
    const { groups } = await proposalsRouter
      .createCaller(ctx as Parameters<typeof proposalsRouter.createCaller>[0])
      .groups({
        status: "pending",
        limit: CLUSTER_LIMIT,
        excludeDraftSessions: true,
        splitBySession: true,
        classifyNeedsYou: true,
      });
    const sessionIds = groups.flatMap((g) =>
      g.sessionId ? [g.sessionId] : []
    );
    const [clusterSessions, openPrSessionIds] = await Promise.all([
      readClusterSessions(groups, reader),
      readBlockingOpenPr(userId, sessionIds, reader.roster),
    ]);
    return {
      signals: unionNeedsYou({
        ...NOTHING_ELSE,
        clusters: groups,
        clusterSessions,
        openPrSessionIds,
      }),
      workspaces: new Map(
        groups.map((g) => [
          signalFromCluster(g).id,
          g.workspaceIds.length === 1 ? g.workspaceIds[0]! : null,
        ])
      ),
    };
  },

  async notification(userId) {
    const { notifCenterRouter } =
      await import("../../../routers/notif-center.js");
    const ctx = await personContext(userId);
    const reader = { userId, roster: rosterReadFor(ctx) };
    const { notifications } = await notifCenterRouter
      .createCaller(ctx as Parameters<typeof notifCenterRouter.createCaller>[0])
      // `[]` = the full floor, pod-wide rows included.
      .list({
        workspaceId: [],
        status: "unread",
        unanswered: true,
        limit: NOTIFICATION_LIMIT,
      });
    const pointerIds = notifications.flatMap((r) =>
      needsYouRole(r.type) === "session-pointer" && r.sourceId
        ? [r.sourceId]
        : []
    );
    const [containers, openQuestions, owedPointers, drafts] = await Promise.all(
      [
        resolveNotificationContainers(notifications, reader),
        openQuestionsOfSessions(pointerIds),
        sessionsWithOwedSlot(userId, pointerIds),
        listDraftAskSlots({ ...ownedBy(userId), limit: NOTIFICATION_LIMIT }),
      ]
    );
    return {
      signals: unionNeedsYou({
        ...NOTHING_ELSE,
        notifications,
        notificationContainers: containers,
        openQuestionSessionIds: new Set(openQuestions.keys()),
        openQuestions,
        measuredOwedSessionIds: owedPointers,
        draftAsks: drafts,
      }),
      workspaces: new Map(
        notifications.map((r) => [`notification:${r.id}`, r.workspaceId])
      ),
    };
  },

  async access(userId) {
    const ctx = await personContext(userId);
    const reader = { userId, roster: rosterReadFor(ctx) };
    const isAdmin = podAdminCheck(userId);
    const [
      issuers,
      apps,
      keys,
      widen,
      held,
      connections,
      landed,
      decisions,
      guides,
    ] = await Promise.all([
      listPendingIssuers({ isAdmin }),
      listPendingAppRequests({ isAdmin }),
      listPendingKeyRequests({ personUserId: userId }),
      listOpenAccessRequestRows({
        viewerId: userId,
        isAdmin,
        limit: ACCESS_REQUEST_SCAN_LIMIT + 1,
      }),
      listHeldAgents({ viewerId: userId, isAdmin }),
      listBrokenConnections({ userId }),
      listLandedNeedsPerson(reader),
      listProposedDecisionsPerson({ userId }),
      listGuidesOff({ userId }),
    ]);
    return {
      signals: unionNeedsYou({
        ...NOTHING_ELSE,
        accessRequests: {
          issuers: issuers.rows,
          applications: apps.rows,
          keys: keys.rows,
          widen: widen.slice(0, ACCESS_REQUEST_SCAN_LIMIT),
          held: held.rows,
          connections: connections.rows,
          landed: [...landed.rows, ...decisions.rows],
          guides,
        },
      }),
    };
  },

  async invite(userId) {
    const { rows } = await listOpenSpaceInvites({ userId });
    return {
      signals: unionNeedsYou({ ...NOTHING_ELSE, spaceInvites: rows }),
      workspaces: new Map(rows.map((r) => [`invite:${r.id}`, r.workspaceId])),
    };
  },

  async convertible(userId) {
    const ctx = await personContext(userId);
    const convertibleGoals = await listConvertibleGoals({
      access: AccessContext.from(ctx),
    });
    return {
      signals: unionNeedsYou({ ...NOTHING_ELSE, convertibleGoals }),
    };
  },

  async capture(userId) {
    const { captures } = await listUnfinishedCaptures({ userId });
    if (captures.length === 0) return { signals: [] };
    // A session that owes a slot or awaits review is drawn as that row.
    const [owedSlots, review] = await Promise.all([
      listNeedsYouOwed({ ...ownedBy(userId), limit: Number.MAX_SAFE_INTEGER }),
      listSessionsAwaitingReview({ userId }),
    ]);
    return {
      signals: unionNeedsYou({
        ...NOTHING_ELSE,
        owedSlots,
        reviewSessions: review.sessions,
        unfinishedCaptures: captures,
      }),
    };
  },
};

const sessionIdOf = (signal: Signal): string | null =>
  signal.groupKey?.startsWith("session:")
    ? signal.groupKey.slice("session:".length)
    : null;

/** Bring one person's open rows of one family to what the reads say. */
export async function projectPerson(
  userId: string,
  family: PersonFamily,
  factId: string | null
): Promise<void> {
  const kind = PERSON_FAMILIES[family];
  const { signals, workspaces } = await COMPUTE[family](userId);
  const computed: ComputedAttentionRow[] = signals
    .filter((s) => s.kind === kind)
    .map((signal) =>
      toAttentionRow(signal, {
        attentionKey: personKey(userId, signal.id),
        userId,
        sessionId: sessionIdOf(signal),
        workspaceId: workspaces?.get(signal.id) ?? null,
        projectId: signal.sessionProjectId ?? null,
        trackId: null,
        subjectType: signal.target?.kind ?? null,
        subjectId: signal.target?.id ?? null,
      })
    );
  const open = await db
    .select()
    .from(needsYouItems)
    .where(
      and(
        eq(needsYouItems.userId, userId),
        eq(needsYouItems.kind, kind),
        isNull(needsYouItems.settledAt)
      )
    );
  await writeAttentionRows(open, computed, factId);
}

/**
 * The people a fact may move: the one it names, and everyone who holds an open
 * row of the family (a decided proposal or access request leaves every
 * reviewer). Someone NEWLY owed who is neither waits for the sweep.
 */
export async function peopleOfFact(
  family: PersonFamily,
  userId: string | null | undefined
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: needsYouItems.userId })
    .from(needsYouItems)
    .where(
      and(
        inArray(needsYouItems.kind, [PERSON_FAMILIES[family]]),
        isNull(needsYouItems.settledAt)
      )
    );
  return [
    ...new Set([...(userId ? [userId] : []), ...rows.map((r) => r.userId)]),
  ];
}

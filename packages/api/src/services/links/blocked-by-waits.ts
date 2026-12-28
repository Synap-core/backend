/**
 * A `blocked_by` LINK RELEASES ITSELF WHEN ITS BLOCKER DELIVERS (links plan
 * R3b, Waits plan §3 "L5: releasing a blocked_by link is the link's Wait
 * firing"; decision 0180ee35: a link is never deleted to express a change).
 *
 * Every `blocked_by` row the one producer writes (`insertDependencyEdge`)
 * binds ONE Wait, in the insert's transaction:
 *
 *   subject  the link itself (`link`, the seventh status subject, L3);
 *   until    `{ moves: "<blocker>", to: "ended" }`: any END of the blocker
 *            (a session, a goal or an entity moving into a done or lost
 *            category). Bounded: the Wait lives as long as the blocker;
 *   then     `release_link` (target: the link), registered at boot by
 *            apps/api ({@link releaseLinkWaitEffect});
 *   origin   `blocked_by`.
 *
 * WHEN IT FIRES, the effect judges the edge with THE dependency rule (the
 * same read every blocker surface uses, `readDependencyState`), never with
 * the move alone:
 *   - the blocker DELIVERED (closed done, a decision accepted, the arm taken):
 *     the link is RELEASED with its reason, in the Wait's transaction (a
 *     compare-and-set on `active`): the row stays with who, when and why, it
 *     owes `link.release.completed` and its link transition, and the pair can
 *     be linked again;
 *   - it ended WITHOUT delivering (cancelled, failed, closed with work open,
 *     an arm not taken): the link keeps holding until the dependent re-plans
 *     (founder decision 2026-10-22), and so does its Wait: the answer is
 *     `not_yet` (nothing written, the Wait waits on). A blocker reopened and
 *     delivered later still releases its link; the re-plan releases it with
 *     its own reason and cancels the Wait ({@link endBlockedByWaits});
 *   - it is OPEN again (ended, then reopened before the Wait was judged):
 *     `not_yet` too, so its next end is judged. Never `lost`: an ended Wait
 *     would leave the link active for good, with no release and no history.
 *     A blocker that stands ended undelivered is judged again, read-only, by
 *     each 5-minute safety net until the dependent re-plans;
 *   - a REPLACEMENT still holds (`X --replaces--> blocker`, X open): the link
 *     stays; the Wait ends `held_by_replacement` (known limit: it does not
 *     follow the replacement, so that link stays active once X delivers; it
 *     reads as delivered all the same);
 *   - the link is already released, voided or gone: `not_live`.
 * Each of those is an ANSWER (`lost` or `not_yet`), never a throw: only a transient fault
 * throws, and the Wait stays waiting (the Waits contract).
 *
 * A RELEASE WAKES THE DEPENDENT (wave "One wake door", D1a step 4): in the
 * same transaction, a release here binds a `wake_session` Wait on an ACTIVE
 * dependent session (`bindBlockerReleasedWake`, `session-wake-waits.ts`),
 * so its holder learns what it was blocked by is done. A planned dependent
 * keeps its status move (`wakePlannedSession`, the unblock reactor); a
 * release by the dependent's own re-plan wakes nobody (it made it).
 *
 * A link dropped by its dependent first ({@link endBlockedByWaits}, called by
 * the drop door in the same transaction) cancels its Wait: nothing is left
 * waiting on a blocker the dependent no longer waits on.
 *
 * A PR RELEASE (wave "One wake door", D6a). A link that carries `releaseOn`
 * (`pr:<owner/name>#<n>`, the bridge's `Depends-On:`) binds its Wait on that
 * PR instead (`until { moves: <pr>, to: "settles" }`): the blocker session
 * ending does not release it, and THE rule reads it as holding while it is
 * live (`deriveOpenBlockers`). When the Wait fires, the effect judges the
 * fact that met it:
 *   - the PR MERGED: the link is released, reason "dependency merged";
 *   - it was CLOSED without merging: the link keeps holding, never silently
 *     released, and its Wait ends `lost` with `closed_unmerged`: the
 *     readers mark the edge dropped from that outcome
 *     ({@link markClosedReleases}), so the dependent re-plans (drop the link,
 *     or wait on the PR that retries it);
 *   - its checks ended RED: `not_yet`, the Wait waits on for the merge.
 *
 * Not here: a backfill of the `blocked_by` links written before this release
 * (they read the same through the rule, delivered or not; a bulk release of
 * every historical delivered link would fan out one link transition each).
 */
import { createLogger } from "@synap-core/core";
import {
  and,
  cancelWait,
  createWait,
  db,
  eq,
  gte,
  inArray,
  links,
  liveLinkWhere,
  or,
  waits,
} from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { UNTIL_TO_ENDED } from "@synap-core/types/waits";
import {
  DEPENDENCY_LINK_TYPE,
  releaseOnOf,
  type DependencyEdge,
} from "@synap-core/types/connections";
import type { TransitionSubjectType } from "@synap-core/types/lifecycle";
import type {
  WaitEffectInTransaction,
  WaitEffectResult,
} from "@synap/jobs/workers/waits.js";
import {
  releaseLinks,
  type LinkExecutor,
  type LinkTransaction,
} from "./links-service.js";
import {
  readDependencyState,
  type DependencyReader,
} from "./dependency-links.js";
import { judgeWaitNow } from "@synap/jobs/workers/waits-wake.js";
import { bindBlockerReleasedWake } from "../focus-sessions/session-wake-waits.js";

const logger = createLogger({ module: "blocked-by-waits" });

/** The `origin` of a `blocked_by` link's Wait. */
export const BLOCKED_BY_WAIT_ORIGIN = "blocked_by";

/** The reason a link released by its PR's merge keeps. */
export const DEPENDENCY_MERGED_REASON = "dependency merged";

/** How a PR-released link's Wait ends when its PR closed without merging. */
export const CLOSED_UNMERGED = "closed_unmerged";

/** The `to` a PR-released link's Wait waits on: merged, closed, or checks red. */
const RELEASE_ON_TO = "settles";

/**
 * The status subject a blocker's moves are logged under, per link endpoint
 * kind. A kind with no status log (none today) binds no Wait.
 */
const BLOCKER_SUBJECT: Readonly<Record<string, TransitionSubjectType>> = {
  session: "focus_session",
  track: "track",
  entity: "entity",
};

/**
 * The words a released link keeps, per blocker kind. Read back by
 * {@link waitingWhenItEnded}.
 */
export const DELIVERED_REASON = {
  session: "The session it waited on delivered",
  track: "The goal it waited on delivered",
  entity: "The item it waited on delivered",
} as const;

/**
 * Whoever waited on one of these blockers when it ended at `endedAt`. A
 * blocker that delivers also releases its links (`release_link`, on the
 * Waits' own queue), and that may run first: a link this end released was
 * waiting when the blocker ended, so it still counts. One released by an
 * earlier end, or let go by its dependent, does not.
 */
export async function waitingWhenItEnded(
  kind: keyof typeof DELIVERED_REASON,
  blockerIds: readonly string[],
  endedAt: Date
): Promise<Array<{ fromType: string; fromId: string }>> {
  return db
    .select({ fromType: links.fromType, fromId: links.fromId })
    .from(links)
    .where(
      and(
        or(
          liveLinkWhere(),
          and(
            eq(links.state, "released"),
            eq(links.releaseReason, DELIVERED_REASON[kind]),
            gte(links.releasedAt, endedAt)
          )
        ),
        eq(links.linkType, DEPENDENCY_LINK_TYPE),
        eq(links.toType, kind),
        inArray(links.toId, [...blockerIds])
      )
    );
}

/** One stored `blocked_by` row, as the bind reads it. */
export interface BlockedByLink {
  id: string;
  linkType: string;
  toType: string;
  toId: string;
  workspaceId: string | null;
  /** Its `releaseOn` (`releaseOnOf`), when its PR's merge releases it. */
  metadata?: unknown;
}

/**
 * Bind a `blocked_by` link's Wait, in the caller's transaction (idempotent:
 * the one already waiting stands). Any other link type binds nothing. A Wait
 * the door refuses is logged, and the link stands: the dependency rule still
 * reads it right; only its own release is lost.
 */
export async function bindBlockedByWait(
  tx: LinkExecutor,
  link: BlockedByLink,
  ownerUserId: string
): Promise<"bound" | "skipped" | "invalid"> {
  if (link.linkType !== DEPENDENCY_LINK_TYPE) return "skipped";
  const blocker = BLOCKER_SUBJECT[link.toType];
  if (!blocker) return "skipped";
  const releaseOn = releaseOnOf(link.metadata);
  let problem: unknown;
  try {
    // The door opens a SAVEPOINT on the caller's transaction: a refused or
    // failed bind rolls back to it, and the link's own write still commits.
    const r = await createWait(tx as Parameters<typeof createWait>[0], {
      userId: ownerUserId,
      workspaceId:
        link.workspaceId && isUuid(link.workspaceId) ? link.workspaceId : null,
      subjectType: "link",
      subjectId: link.id,
      until: releaseOn
        ? { moves: releaseOn, to: RELEASE_ON_TO }
        : { moves: `${blocker}:${link.toId}`, to: UNTIL_TO_ENDED },
      then: {
        kind: "release_link",
        target: { subjectType: "link", subjectId: link.id },
      },
      origin: BLOCKED_BY_WAIT_ORIGIN,
    });
    if (r.status !== "invalid") return "bound";
    problem = r.message;
  } catch (err) {
    problem = err;
  }
  logger.error(
    { linkId: link.id, problem, event: "blocked_by_wait_invalid" },
    "blocked_by: its Wait could not be stored — the link will not release itself (the dependency rule still reads it)"
  );
  return "invalid";
}

/**
 * The dependent let these links go first (a drop, a re-plan): their Waits
 * stop, `cancelled` (`link_dropped`), in the caller's transaction.
 */
export async function endBlockedByWaits(
  tx: LinkExecutor,
  linkIds: readonly string[]
): Promise<number> {
  if (linkIds.length === 0) return 0;
  type WaitsExecutor = Parameters<typeof cancelWait>[0];
  try {
    // In a SAVEPOINT: a failure here leaves the drop itself standing (the
    // Wait then ends `released_already` when its blocker ends).
    return await (tx as unknown as typeof db).transaction(async (sp) => {
      const rows = await sp
        .select({ id: waits.id })
        .from(waits)
        .where(
          and(
            eq(waits.subjectType, "link"),
            inArray(waits.subjectId, [...linkIds]),
            eq(waits.origin, BLOCKED_BY_WAIT_ORIGIN),
            eq(waits.state, "waiting")
          )
        );
      let ended = 0;
      for (const row of rows) {
        const r = await cancelWait(sp as unknown as WaitsExecutor, {
          id: row.id,
          outcomeCode: "link_dropped",
        });
        if (r.status === "settled") ended++;
      }
      return ended;
    });
  } catch (err) {
    logger.error(
      { err, linkIds, event: "blocked_by_wait_cancel_failed" },
      "blocked_by: the dropped link's Wait was not cancelled — it ends when its blocker ends"
    );
    return 0;
  }
}

/**
 * THE READ of a PR release that ended without one: each edge with a
 * `releaseOn` whose OWN Wait (the newest `blocked_by` Wait on that link row)
 * ended `lost` with {@link CLOSED_UNMERGED} comes back marked
 * `releaseClosed` (the rule then reads it dropped). One read, for the
 * PR-released edges only (none: no read), on `idx_waits_subject`
 * (subject_type, subject_id): a link has one Wait per bind, so the read is
 * bounded by the edges asked. A failed read THROWS, like every dependency
 * read.
 */
export async function markClosedReleases<
  E extends DependencyEdge & { id: string },
>(edges: readonly E[], executor: DependencyReader): Promise<E[]> {
  const ids = edges.filter((e) => e.releaseOn).map((e) => e.id);
  if (ids.length === 0) return [...edges];
  const rows = await executor
    .select({
      linkId: waits.subjectId,
      outcomeCode: waits.outcomeCode,
      createdAt: waits.createdAt,
    })
    .from(waits)
    .where(
      and(
        eq(waits.subjectType, "link"),
        inArray(waits.subjectId, ids),
        eq(waits.origin, BLOCKED_BY_WAIT_ORIGIN)
      )
    );
  // The edge's own Wait: the newest bound on that link row.
  const own = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const seen = own.get(r.linkId);
    if (!seen || r.createdAt > seen.createdAt) own.set(r.linkId, r);
  }
  return edges.map((e) =>
    own.get(e.id)?.outcomeCode === CLOSED_UNMERGED
      ? { ...e, releaseClosed: true }
      : e
  );
}

/**
 * Why the edge still holds its dependent after its blocker ended, by THE
 * rule (`readDependencyState`, replacements and arms included), or null when
 * it no longer does (the blocker delivered).
 */
async function stillHolds(
  link: { fromType: string; fromId: string; toType: string; toId: string },
  userId: string,
  executor: DependencyReader
): Promise<"not_delivered" | "held_by_replacement" | "still_open" | null> {
  const state = await readDependencyState(
    { kind: link.fromType, id: link.fromId },
    userId,
    // In the Wait's transaction: it sees what that transaction sees, and a
    // one-connection pod (PGlite) never waits on itself.
    { executor }
  );
  const held = state.openBlockers.find((b) => {
    const declared = b.replaces ?? b;
    return declared.kind === link.toType && declared.id === link.toId;
  });
  if (!held) return null;
  if (held.replaces) return "held_by_replacement";
  return held.dropped ? "not_delivered" : "still_open";
}

/**
 * THE EFFECT (`release_link`, origin `blocked_by`): see the file header.
 * Runs in the Wait's transaction: the release and the Wait's fire commit
 * together, or neither.
 */
export const releaseLinkWaitEffect: WaitEffectInTransaction = {
  origins: [BLOCKED_BY_WAIT_ORIGIN],
  async apply(
    tx,
    { wait, target, met, cause, now }
  ): Promise<WaitEffectResult> {
    // No lapse is declared; a lapse would never release.
    if (!met) return { status: "lost", outcomeCode: "no_lapse" };
    const release = async (
      link: {
        id: string;
        fromType: string;
        fromId: string;
        toType: string;
        toId: string;
      },
      reason: string
    ): Promise<WaitEffectResult> => {
      const write = await releaseLinks(
        tx as unknown as LinkTransaction,
        { ids: [link.id] },
        { actor: { userId: wait.userId }, reason, cause }
      );
      if (write.rows.length === 0) {
        return { status: "lost", outcomeCode: "released_already" };
      }
      // Its dependent's holder is woken (wave "One wake door"): the wake's
      // Wait commits with the release, or neither does.
      const bound: string[] = [];
      await bindBlockerReleasedWake(tx, link, { reason, cause, now, bound });
      return {
        status: "applied",
        // Once the release and its wake Wait committed, the wake is judged
        // now (push plan step 7); a lost send is the sweeper's.
        afterCommit: async () => {
          await write.afterCommit();
          for (const id of bound) await judgeWaitNow(id);
        },
      };
    };
    if (target.subjectType !== "link") {
      return { status: "lost", outcomeCode: "not_a_link" };
    }
    // Live rows only: a link released, voided or deleted meanwhile is the
    // dependent's own re-plan, which already said why.
    const [row] = await (tx as LinkExecutor)
      .select({
        id: links.id,
        linkType: links.linkType,
        fromType: links.fromType,
        fromId: links.fromId,
        toType: links.toType,
        toId: links.toId,
        metadata: links.metadata,
      })
      .from(links)
      .where(and(eq(links.id, target.subjectId), liveLinkWhere()))
      .limit(1);
    if (!row) return { status: "lost", outcomeCode: "not_live" };
    if (row.linkType !== DEPENDENCY_LINK_TYPE) {
      return { status: "lost", outcomeCode: "not_a_dependency" };
    }
    if (releaseOnOf(row.metadata)) {
      // Its PR settled: merged releases it; closed unmerged keeps it held
      // and says so (the Wait's outcome); checks red waits on for the merge.
      // CLOSED IS TERMINAL: `lost` ends this Wait for good, so a PR reopened
      // and merged later does NOT release the link (nothing waits on it any
      // more). The dependent re-plans: drop the link, or drop and add it
      // again with the PR (a new link, a new Wait). Pinned by
      // blocked-by-release.pglite.test.ts.
      const end = met.by === "fact" ? met.settled.by : null;
      if (end === "closed") {
        return { status: "lost", outcomeCode: CLOSED_UNMERGED };
      }
      if (end !== "merged") return { status: "not_yet", outcomeCode: "open" };
      return release(row, DEPENDENCY_MERGED_REASON);
    }
    const holds = await stillHolds(
      row,
      wait.userId,
      tx as unknown as DependencyReader
    );
    if (holds === "held_by_replacement") {
      return { status: "lost", outcomeCode: holds };
    }
    // Ended undelivered, or open again: the link holds and its Wait waits on.
    if (holds) return { status: "not_yet", outcomeCode: holds };
    return release(
      row,
      (DELIVERED_REASON as Readonly<Record<string, string>>)[row.toType] ??
        "The blocker it waited on delivered"
    );
  },
};

/**
 * `session --blocked_by--> session` — the ONE producer and the ONE reader for
 * work-dependency edges between focus sessions.
 *
 * WHY AN EDGE AND NOT A STATUS. A `focus_sessions.status = "blocked"` would
 * destroy the state it replaces (a blocked session is still active, or paused,
 * or scheduled — one column cannot hold both), and it would immediately drift
 * from the blockers themselves: unblocking would mean remembering to write the
 * old status back. Atlassian's flag-don't-status is the shipped prior art.
 * Blocked-ness here is therefore DERIVED, every time, from the subset of edges
 * whose TARGET has not DELIVERED (still open, or dropped: cancelled / failed)
 * — see `openBlockerIds` below.
 *
 * The producer mirrors `recordSessionSpawn` (`@synap/database`'s
 * `session-spawn.ts`) exactly:
 *
 *   1. **Owner floor on BOTH endpoints.** `focus_sessions` is owner-private and
 *      carries no `VisibilityRule`, so both sessions are loaded with an explicit
 *      `userId` floor. `spawned_from` only needed to floor the parent because
 *      its child had just been created by the caller; here BOTH ends are
 *      caller-supplied handles, so both are floored.
 *   2. **Drop and report, never throw.** An unowned, missing or malformed
 *      handle returns a reason — a bad handle must not fail the caller.
 *   3. **Idempotent.** The insert conflicts on `idx_links_unique_edge`.
 *   4. **No cycles.** An edge that would make the blocker wait — directly or
 *      through others — on the session it blocks is refused (`cycle`), the
 *      same check the generic door makes (`closesDependencyCycle`).
 *
 * The reader mirrors `parent-lineage.ts`: a single form and a BATCH form, ONE
 * implementation imported by every door (tRPC `focusSessions.list`, and the
 * unblock reactor). A hand-mirrored copy is how the shape forks; there is
 * nothing to keep in lockstep because there is one implementation.
 *
 * NO OWNER FLOOR ON THE READS, and that is safe for the same reason
 * `getParentSessionId` is: the producer above floors BOTH endpoints on the same
 * user, so a `blocked_by` edge can only ever connect two sessions with the same
 * owner. A future producer that floors differently silently turns these reads
 * into a cross-user disclosure — add the floor here before adding one.
 *
 * CROSS-KIND EDGES (B4). `blocked_by` now joins any two units of work
 * (`services/links/dependency-links.ts` is the generic door, and the store
 * write both doors share). Every reader in THIS file filters
 * `from_type = to_type = 'session'`, so a cross-kind edge never reaches them;
 * and the generic door floors a session end through the session read rule,
 * which is OWNER-ONLY for these doors — the invariant above still holds.
 */

import {
  db,
  and,
  eq,
  inArray,
  or,
  focusSessions,
  links,
  liveLinkWhere,
} from "@synap/database";
import {
  DEPENDENCY_LINK_TYPE,
  parseSessionBlockerRef,
  RELEASE_ON_KEY,
  RELEASE_ON_PROBLEM,
  releaseOnOf,
} from "@synap-core/types/connections";
import {
  closesDependencyCycle,
  dropDependencyEdge,
  DROPPED_WITHOUT_REASON,
  governedRemoveDependencyLink,
  insertDependencyEdge,
  readDependencyState,
  type LinkAttribution,
} from "../links/dependency-links.js";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { stampAutoApprovedCreate } from "../proposals/stamp-materialized.js";
import { linkProposalTitle } from "../links/link-proposal-title.js";
import { isUuid } from "@synap-core/types/property-render";

export interface BlockerEdgeInput {
  /** The session that cannot proceed. */
  sessionId: string;
  /** The session it is waiting on. */
  blockerSessionId: string;
  /** Owner floor — BOTH sessions must belong to this user. */
  userId: string;
  /** Event-spine attribution for the `link.*.completed` emit. */
  attribution?: LinkAttribution;
  /** A removal: why it stops holding, kept on the released edge (L5). */
  reason?: string;
  /**
   * The pull request whose MERGE releases the edge, in its stored spelling
   * (`parseReleaseOn`); absent = released when the blocker delivers.
   */
  releaseOn?: string | null;
}

export type BlockerEdgeResult =
  | {
      /** The edge exists now — written by this call OR already present. */
      linked: true;
      /**
       * Rows the INSERT itself reported (`returning().length`). `0` when the
       * edge already existed (the idempotent conflict), so a receipt built on
       * it never claims a write this call did not make.
       */
      inserted: number;
      /**
       * The id of the row THIS call inserted — absent when the edge already
       * existed. What an auto-approve receipt's undo record names.
       */
      linkId?: string;
    }
  | {
      linked: false;
      reason: "not_found" | "self_blocker" | "cycle" | "release_differs";
    };

/**
 * The refusal of a PR release on a pair that is already linked with another
 * release (a different PR, or none: released by the blocker delivering).
 * The link is insert-only, so the new release would be dropped unsaid.
 */
export const RELEASE_DIFFERS_ERROR =
  "This session already waits on that session, released by something else (another PR, or that session delivering). An existing link keeps its release: drop it first (removeBlockedBySessionIds), then add it with the PR.";

export type RemoveBlockerResult =
  | { removed: true }
  | { removed: false; reason: "not_found" | "self_blocker" | "no_edge" };

/**
 * Both endpoints exist AND belong to `userId`. Shape-checked first. Also
 * returns the BLOCKED session's own `workspaceId` — the single source every
 * caller stamps the edge (and judges governance) with, so the edge's
 * workspace can never depend on which door created it.
 */
async function bothOwned(
  sessionId: string,
  blockerSessionId: string,
  userId: string
): Promise<{ ok: true; workspaceId: string | null } | { ok: false }> {
  // Shape floor BEFORE the query: `focus_sessions.id` is a `uuid` column, so a
  // malformed handle reaches Postgres as `22P02` — a THROW from a door whose
  // contract is to drop, not fail.
  if (!isUuid(sessionId) || !isUuid(blockerSessionId)) return { ok: false };

  // Owner floor — never `scopedDb`/`userVisibleWhere`, which have an
  // owner-blind NULL-workspace branch on this table.
  const rows = await db
    .select({ id: focusSessions.id, workspaceId: focusSessions.workspaceId })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.id, [sessionId, blockerSessionId]),
        eq(focusSessions.userId, userId)
      )
    );
  if (rows.length !== 2) return { ok: false };
  const blocked = rows.find((r) => r.id === sessionId);
  return { ok: true, workspaceId: blocked?.workspaceId ?? null };
}

/**
 * The producer's floor, exposed so a GENERIC door (`POST /api/hub/links`) can
 * refuse an edge BEFORE governance turns it into a proposal. Refuses a self
 * edge, an unowned or missing session, and — once both are the caller's — an
 * edge that would close a cycle. The same check
 * `addSessionBlocker` applies — one floor, one place; never re-derive the
 * ownership query at a call site. On success, also hands back the BLOCKED
 * session's `workspaceId`, so a caller judging governance can do so in the
 * SAME workspace the edge will be stamped with, without a second query.
 *
 * With `releaseOn`: a pair already linked with ANOTHER release (another PR,
 * or none) is refused (`release_differs`): the write is insert-only, so the
 * asked release would be dropped while the door said `linked`. The same PR
 * again is idempotent; a plain add on a PR-released link is too (it asks
 * nothing the link does not already hold).
 */
export async function validateSessionBlocker(
  input: Pick<
    BlockerEdgeInput,
    "sessionId" | "blockerSessionId" | "userId" | "releaseOn"
  >
): Promise<
  | { ok: true; workspaceId: string | null }
  | {
      ok: false;
      reason: "not_found" | "self_blocker" | "cycle" | "release_differs";
    }
> {
  if (input.sessionId === input.blockerSessionId) {
    return { ok: false, reason: "self_blocker" };
  }
  const owned = await bothOwned(
    input.sessionId,
    input.blockerSessionId,
    input.userId
  );
  if (!owned.ok) return { ok: false, reason: "not_found" };
  // After the owner floor, so the walk only ever answers about the caller's
  // own sessions.
  if (
    await closesDependencyCycle({
      fromType: "session",
      fromId: input.sessionId,
      toType: "session",
      toId: input.blockerSessionId,
    })
  ) {
    return { ok: false, reason: "cycle" };
  }
  if (input.releaseOn) {
    const [live] = await db
      .select({ metadata: links.metadata })
      .from(links)
      .where(
        and(
          liveLinkWhere(),
          eq(links.fromType, "session"),
          eq(links.fromId, input.sessionId),
          eq(links.toType, "session"),
          eq(links.toId, input.blockerSessionId),
          eq(links.linkType, DEPENDENCY_LINK_TYPE)
        )
      )
      .limit(1);
    if (live && releaseOnOf(live.metadata) !== input.releaseOn) {
      return { ok: false, reason: "release_differs" };
    }
  }
  return { ok: true, workspaceId: owned.workspaceId };
}

/**
 * Record that `sessionId` is blocked by `blockerSessionId`.
 * Idempotent — a repeat insert is a no-op.
 */
export async function addSessionBlocker(
  input: BlockerEdgeInput
): Promise<BlockerEdgeResult> {
  const valid = await validateSessionBlocker(input);
  if (!valid.ok) return { linked: false, reason: valid.reason };

  // THE dependency store write (`dependency-links.ts`) — the one producer for
  // every `blocked_by` edge, so this door also emits `link.create.completed`.
  // The owner floor above is what this session door adds on top.
  const written = await insertDependencyEdge({
    edge: {
      fromType: "session",
      fromId: input.sessionId,
      toType: "session",
      toId: input.blockerSessionId,
      linkType: DEPENDENCY_LINK_TYPE,
    },
    // The BLOCKED session's own workspace — the single source of truth
    // every door (POST /links, tRPC addBlocker, proposal approval) stamps
    // the edge with, so it never depends on which door created it.
    workspaceId: valid.workspaceId,
    createdBy: input.userId,
    ...(input.releaseOn
      ? { metadata: { [RELEASE_ON_KEY]: input.releaseOn } }
      : {}),
    attribution: input.attribution,
  });

  return {
    linked: true,
    inserted: written.inserted,
    ...(written.linkId ? { linkId: written.linkId } : {}),
  };
}

/**
 * What happened to ONE blocker added at create time — or mid-flight through
 * `synap_update_session` `addBlockedBySessionIds`, which reuses this door.
 * Reported per id, never folded.
 */
export type CreateTimeBlockerReport =
  | { blockerSessionId: string; status: "linked"; inserted: number }
  | { blockerSessionId: string; status: "proposed"; proposalId: string }
  | {
      blockerSessionId: string;
      status: "failed";
      reason:
        | "not_found"
        | "self_blocker"
        | "cycle"
        | "release_differs"
        | "denied"
        | "error";
      message?: string;
    };

/**
 * Write the `blocked_by` edges a session was CREATED with (`blockedBySessionIds`
 * on the create doors) — and the ones an agent ADDS to a running session
 * (`synap_update_session` `addBlockedBySessionIds`: the same door, so the same
 * floor and governance). AFTER the session row exists, one id at a time, each
 * outcome reported — a bad handle never fails the create and never vanishes.
 *
 * NO SECOND INSERT PATH: every edge is validated by `validateSessionBlocker` and
 * written by `addSessionBlocker`, exactly as `POST /links` does.
 *
 * GOVERNANCE follows the existing `blocked_by` rules:
 *   - `agentUserId` present (an agent on the DIRECT path) → the same
 *     `checkPermissionOrPropose` `link/create` judgement `POST /links` makes, in
 *     the BLOCKED session's workspace, with the human as `userId` and the agent
 *     attributed. A deferred edge is `proposed`, and its approval is applied by
 *     `applyApprovedBlockedBy` through the owner floor.
 *   - absent (a human, or an APPROVED create proposal — the approval is the
 *     human decision) → written directly, like tRPC `addBlocker`.
 *
 * An id may carry the PR whose merge releases its edge,
 * `<session id>:pr:<owner/name>#<n>` (`parseSessionBlockerRef`); it is
 * reported under the bare session id, and a proposal carries it as the edge's
 * `metadata.releaseOn`.
 */
export async function addCreateTimeBlockers(input: {
  sessionId: string;
  blockerSessionIds: readonly string[];
  /** Owner floor — BOTH sessions of every edge must belong to this user. */
  userId: string;
  agentUserId?: string | null;
}): Promise<CreateTimeBlockerReport[]> {
  const reports: CreateTimeBlockerReport[] = [];
  for (const ref of [...new Set(input.blockerSessionIds)]) {
    const parsed = parseSessionBlockerRef(ref);
    const blockerSessionId = parsed?.id ?? ref;
    if (!parsed) {
      reports.push({
        blockerSessionId,
        status: "failed",
        reason: "error",
        message: RELEASE_ON_PROBLEM,
      });
      continue;
    }
    const releaseOn = parsed.releaseOn;
    try {
      const valid = await validateSessionBlocker({
        sessionId: input.sessionId,
        blockerSessionId,
        userId: input.userId,
        releaseOn,
      });
      if (!valid.ok) {
        reports.push({
          blockerSessionId,
          status: "failed",
          reason: valid.reason,
          ...(valid.reason === "release_differs"
            ? { message: RELEASE_DIFFERS_ERROR }
            : {}),
        });
        continue;
      }
      let receiptId: string | undefined;
      if (input.agentUserId) {
        const perm = await checkPermissionOrPropose({
          userId: input.userId,
          agentUserId: input.agentUserId,
          workspaceId: valid.workspaceId,
          subjectType: "link",
          action: "create",
          data: {
            title: linkProposalTitle({
              fromType: "session",
              linkType: DEPENDENCY_LINK_TYPE,
              toType: "session",
            }),
            fromType: "session",
            fromId: input.sessionId,
            toType: "session",
            toId: blockerSessionId,
            linkType: DEPENDENCY_LINK_TYPE,
            ...(releaseOn ? { metadata: { [RELEASE_ON_KEY]: releaseOn } } : {}),
          },
        });
        if ("denied" in perm && perm.denied) {
          reports.push({
            blockerSessionId,
            status: "failed",
            reason: "denied",
            message: perm.reason,
          });
          continue;
        }
        if ("proposalId" in perm) {
          reports.push({
            blockerSessionId,
            status: "proposed",
            proposalId: perm.proposalId,
          });
          continue;
        }
        receiptId = "granted" in perm ? perm.autoApprovedProposalId : undefined;
      }
      const result = await addSessionBlocker({
        sessionId: input.sessionId,
        blockerSessionId,
        userId: input.userId,
        ...(releaseOn ? { releaseOn } : {}),
        attribution: {
          agentUserId: input.agentUserId,
          proposalId: receiptId,
        },
      });
      // Undo record for the agent's auto-approved edge: the row this call
      // inserted, or nothing when the edge already existed.
      if (result.linked && receiptId) {
        await stampAutoApprovedCreate({
          receiptId,
          record: result.linkId ? { linkIds: [result.linkId] } : {},
          door: "addCreateTimeBlockers",
        });
      }
      reports.push(
        result.linked
          ? { blockerSessionId, status: "linked", inserted: result.inserted }
          : {
              blockerSessionId,
              status: "failed",
              reason: result.reason,
              ...(result.reason === "release_differs"
                ? { message: RELEASE_DIFFERS_ERROR }
                : {}),
            }
      );
    } catch (err) {
      reports.push({
        blockerSessionId,
        status: "failed",
        reason: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return reports;
}

/**
 * Drop the `blocked_by` edge: RELEASED with `reason` (L5), the row kept with
 * who, when and why. Reports whether an edge was actually holding.
 */
export async function removeSessionBlocker(
  input: BlockerEdgeInput
): Promise<RemoveBlockerResult> {
  if (input.sessionId === input.blockerSessionId) {
    return { removed: false, reason: "self_blocker" };
  }
  if (
    !(await bothOwned(input.sessionId, input.blockerSessionId, input.userId)).ok
  )
    return { removed: false, reason: "not_found" };

  const { removed } = await dropDependencyEdge({
    edge: {
      fromType: "session",
      fromId: input.sessionId,
      toType: "session",
      toId: input.blockerSessionId,
      linkType: DEPENDENCY_LINK_TYPE,
    },
    userId: input.userId,
    reason: input.reason ?? DROPPED_WITHOUT_REASON,
    attribution: input.attribution,
  });

  return removed > 0
    ? { removed: true }
    : { removed: false, reason: "no_edge" };
}

/** What happened to ONE blocker an agent asked to REMOVE. Per id, never folded. */
export type BlockerRemovalReport =
  | {
      blockerSessionId: string;
      status: "removed" | "absent";
      /** A release with no reason given (D6): accepted, and said so. */
      warning?: string;
    }
  | { blockerSessionId: string; status: "proposed"; proposalId: string }
  | {
      blockerSessionId: string;
      status: "failed";
      reason: "not_found" | "self_blocker" | "denied" | "error";
      message?: string;
    };

/**
 * Remove `blocked_by` edges from a RUNNING session (`synap_update_session`
 * `removeBlockedBySessionIds`) — how a dependent re-plans once a blocker was
 * dropped (or is simply no longer needed). One id at a time, each outcome
 * reported: `removed`, `absent` (there was no such edge — nothing pretended),
 * `proposed`, or `failed` with the reason.
 *
 * THE governed delete (`governedRemoveDependencyLink`): the floor is the
 * BLOCKED session — the caller must be able to see and write it, so a blocker
 * that was deleted or is not theirs can still be dropped — then
 * `checkPermissionOrPropose` `link/delete` in its workspace, with the agent
 * attributed. A deferred removal is `proposed`; its approval re-enters the
 * same door floored on the proposal's owner (`applyApprovedDependencyLink`).
 */
export async function removeSessionBlockers(input: {
  sessionId: string;
  blockerSessionIds: readonly string[];
  userId: string;
  agentUserId?: string | null;
  /** Why they stop holding (kept on each released edge, L5). */
  reason?: string;
}): Promise<BlockerRemovalReport[]> {
  const reports: BlockerRemovalReport[] = [];
  for (const blockerSessionId of [...new Set(input.blockerSessionIds)]) {
    if (blockerSessionId === input.sessionId) {
      reports.push({
        blockerSessionId,
        status: "failed",
        reason: "self_blocker",
      });
      continue;
    }
    try {
      const result = await governedRemoveDependencyLink({
        edge: {
          fromType: "session",
          fromId: input.sessionId,
          toType: "session",
          toId: blockerSessionId,
          linkType: DEPENDENCY_LINK_TYPE,
        },
        userId: input.userId,
        agentUserId: input.agentUserId,
        sessionId: input.sessionId,
        ...(input.reason ? { reason: input.reason } : {}),
        door: "removeSessionBlockers",
      });
      switch (result.status) {
        case "removed":
        case "absent":
          reports.push({
            blockerSessionId,
            status: result.status,
            ...(result.warning ? { warning: result.warning } : {}),
          });
          break;
        case "proposed":
          reports.push({
            blockerSessionId,
            status: "proposed",
            proposalId: result.proposalId,
          });
          break;
        case "denied":
          reports.push({
            blockerSessionId,
            status: "failed",
            reason: "denied",
            message: result.reason,
          });
          break;
        case "refused":
          reports.push({
            blockerSessionId,
            status: "failed",
            reason: "not_found",
            message: result.error,
          });
          break;
        default:
          reports.push({
            blockerSessionId,
            status: "failed",
            reason: "error",
            message: `unexpected outcome ${result.status}`,
          });
      }
    } catch (err) {
      reports.push({
        blockerSessionId,
        status: "failed",
        reason: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return reports;
}

/** Both directions of the dependency edge for one session. */
export interface SessionEdges {
  /** Sessions this one is waiting on (outbound `blocked_by`). */
  blockedBy: string[];
  /** Sessions waiting on this one (inbound `blocked_by`). */
  unblocks: string[];
}

const EMPTY_EDGES: SessionEdges = { blockedBy: [], unblocks: [] };

/**
 * Batch form — ONE query for a whole page, both directions (never N+1).
 * Sessions with no edges are absent from the map; callers default to empty.
 */
export async function getSessionEdges(
  sessionIds: readonly string[]
): Promise<Map<string, SessionEdges>> {
  const out = new Map<string, SessionEdges>();
  if (sessionIds.length === 0) return out;

  const ids = [...sessionIds];
  const rows = await db
    .select({ fromId: links.fromId, toId: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, "session"),
        eq(links.toType, "session"),
        eq(links.linkType, "blocked_by"),
        // One query, both directions: an edge is relevant to a page row when
        // EITHER end is on the page.
        or(inArray(links.fromId, ids), inArray(links.toId, ids))
      )
    );

  const page = new Set(ids);
  const bucket = (id: string): SessionEdges => {
    let e = out.get(id);
    if (!e) {
      e = { blockedBy: [], unblocks: [] };
      out.set(id, e);
    }
    return e;
  };
  for (const r of rows) {
    if (page.has(r.fromId)) bucket(r.fromId).blockedBy.push(r.toId);
    if (page.has(r.toId)) bucket(r.toId).unblocks.push(r.fromId);
  }
  return out;
}

/** Single-session form — for `get` and for one-off callers. */
export async function getSessionEdgesFor(
  sessionId: string
): Promise<SessionEdges> {
  const map = await getSessionEdges([sessionId]);
  return map.get(sessionId) ?? EMPTY_EDGES;
}

/**
 * Attach both edge directions to a page of session rows — the projection the
 * `list` door uses, mirroring `attachParentSessionIds`.
 */
export async function attachSessionEdges<T extends { id: string }>(
  sessions: readonly T[]
): Promise<Array<T & SessionEdges>> {
  if (sessions.length === 0) return [];
  const edges = await getSessionEdges(sessions.map((s) => s.id));
  return sessions.map((s) => ({ ...s, ...(edges.get(s.id) ?? EMPTY_EDGES) }));
}

/**
 * The blockers of `sessionId` that STILL HOLD IT — i.e. the reason it is
 * blocked right now: open ones, and DROPPED ones (cancelled / failed without
 * delivering — the session must re-plan before it is free). Empty ⇒ not
 * blocked (it may still carry DELIVERED blocker edges; those are history, and
 * are deliberately not deleted on close).
 *
 * This is the derivation, and there is ONE: `readDependencyState` over the
 * pure `deriveOpenBlockers` rule — so a session waiting on an ENTITY or a
 * TRACK (cross-kind `blocked_by`), or on a step that was REPLACED, is judged
 * by the same rule as one waiting on a session. Floored on the session's own
 * owner (every session end of a dependency edge is the caller's own). Ids are
 * returned bare whatever their kind; a hidden blocker is still listed.
 * Nothing stores it.
 */
export async function openBlockerIds(sessionId: string): Promise<string[]> {
  if (!isUuid(sessionId)) return [];
  const [owner] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  if (!owner) return [];
  const state = await readDependencyState(
    { kind: "session", id: sessionId },
    owner.userId
  );
  return state.openBlockers.map((b) => b.id);
}

/**
 * Sessions waiting on a session that `sessionId` REPLACES
 * (`sessionId --replaces--> X`, `dependent --blocked_by--> X`): when a
 * replacement closes, these dependents may now be free even though no edge
 * names the replacement directly. Session dependents only — the unblock
 * notification is a session-room event.
 */
export async function replacedBlockerDependents(
  sessionId: string
): Promise<string[]> {
  const replaced = await db
    .select({ id: links.toId })
    .from(links)
    .where(
      and(
        liveLinkWhere(),
        eq(links.fromType, "session"),
        eq(links.fromId, sessionId),
        eq(links.toType, "session"),
        // Literal on purpose: `links-type-ssot` derives LIVE link types from
        // typed readers (`linkType, "<type>"`) — this is `replaces`'s reader.
        eq(links.linkType, "replaces")
      )
    );
  if (replaced.length === 0) return [];
  const edges = await getSessionEdges(replaced.map((r) => r.id));
  return [...new Set([...edges.values()].flatMap((e) => e.unblocks))];
}

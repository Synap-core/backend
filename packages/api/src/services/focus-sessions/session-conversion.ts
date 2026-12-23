/**
 * SESSION → CONFIG CONVERSIONS: the rename, the receipt, and the undo.
 *
 * Two verbs turn a finished piece of work into reusable structure: promote
 * (session → playbook) and spawn (session → project). Both are STRUCTURE-ONLY —
 * goal shape and expected outputs travel, layout does not.
 *
 * WHY THE SOURCE IS RENAMED. Linear's "Convert to project" is the shipped prior
 * art: after a conversion the source object is retitled so the list it still
 * lives in says what happened to it. Without that, a session list shows a goal
 * that reads exactly like unfinished work, and the person re-opens it. The new
 * goal is `"<original goal> → playbook <name>"`, and the receipt names BOTH
 * sides so the caller can say "Promoted 'X' to playbook 'Y'" without a second
 * lookup.
 *
 * WHY THE UNDO IS AN INVERSE VERB, NOT A DELAYED EFFECT. Gmail's undo-send is
 * the nicer shape — hold the effect for N seconds, then commit — and pg-boss's
 * `startAfter` could carry it. It is the wrong shape HERE: a conversion's whole
 * point is that the caller gets the new object's id back immediately (the client
 * navigates to it), so the effect cannot be held. What is honest at this size is
 * the inverse verb: `revertConversion` restores the session's goal, retires the
 * created object, and drops the lineage edge — refusing once the object has been
 * touched or the window has passed.
 *
 * ONE TRANSACTION FOR THE UNDO. The archive write, the lineage-edge delete, and
 * the goal restore are a single `db.transaction`: this is one tRPC mutation in
 * one layer doing three writes, and a half-revert (goal restored but the created
 * object still live, or the object archived but the lineage link still present)
 * is worse than a revert that fails outright and can be retried. This does NOT
 * extend to session spawn on the promote/spawn side — that stays best-effort by
 * design (see `recordSessionSpawn` call sites): a lineage-edge failure there must
 * never fail the whole create, and one producer runs inside pg-boss where a throw
 * fails the entire job run.
 *
 * RETIRE, NOT DELETE. Revert ARCHIVES the created playbook/project rather than
 * hard-deleting it. Both kinds already have an `archived` status, archiving frees
 * the name (the playbooks unique index is on non-archived rows), and an undo that
 * destroys rows is a worse failure mode than one that hides them.
 */

import { db, and, eq, focusSessions } from "@synap/database";
import type { FocusSession } from "@synap/database";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { safeRevert } from "../reversibility/safe-revert.js";
import { deleteLinks, type LinkWrite } from "../links/links-service.js";
import { mergeSessionMetadata } from "./session-metadata.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_PROMOTE_ACTION,
  FOCUS_SESSION_REVERT_ACTION,
  FOCUS_SESSION_SPAWN_PROJECT_ACTION,
} from "./lifecycle-events.js";

/** The kinds a session can be converted INTO. */
export type ConversionKind = "playbook" | "project";

/**
 * How long the inverse verb stays available. 15 minutes, not 30 seconds: this
 * is not a send you regret in the same breath, it is a structural change whose
 * wrongness shows up when you open the thing you just made. The window is a
 * REFUSAL rule, not a scheduler — nothing expires it in the background.
 */
const CONVERSION_UNDO_WINDOW_MS = 15 * 60 * 1000;

/** The receipt every conversion verb returns. Frontend renders it verbatim. */
export interface ConversionReceipt {
  created: { kind: ConversionKind; id: string; name: string };
  /** The session's goal BEFORE the rename (null when the rename was skipped). */
  renamedFrom: string | null;
  /** The session's goal AFTER the rename. */
  renamedTo: string;
  /** ISO deadline after which `revertConversion` refuses. */
  undoUntil: string;
}

/** What is persisted on `focus_sessions.metadata.conversion`. */
interface StoredConversion {
  kind: ConversionKind;
  id: string;
  name: string;
  renamedFrom: string | null;
  at: string;
  by: string;
  revertedAt?: string;
}

/** `focus_sessions.goal` is capped at 2000 by every write door. */
const GOAL_MAX = 2000;

/**
 * The renamed goal. Idempotent: re-converting an already-renamed session does
 * not stack arrows, because the suffix is matched before it is appended.
 */
function conversionGoal(
  goal: string,
  kind: ConversionKind,
  name: string
): string {
  const suffix = ` → ${kind} ${name}`;
  if (goal.endsWith(suffix)) return goal;
  const head = goal.slice(0, Math.max(0, GOAL_MAX - suffix.length));
  return `${head}${suffix}`;
}

function readConversion(metadata: unknown): StoredConversion | null {
  const bag = (metadata ?? {}) as { conversion?: unknown };
  const c = bag.conversion as StoredConversion | undefined;
  if (!c || typeof c !== "object") return null;
  if (c.kind !== "playbook" && c.kind !== "project") return null;
  if (typeof c.id !== "string" || typeof c.at !== "string") return null;
  return c;
}

/**
 * Rename the session and stamp the conversion receipt. Called by BOTH verbs, so
 * promote and spawn can never disagree about the shape.
 */
export async function recordConversion(params: {
  session: Pick<FocusSession, "id" | "goal" | "workspaceId">;
  kind: ConversionKind;
  createdId: string;
  createdName: string;
  userId: string;
  /**
   * The conversion's event (`focus_session.spawned_project` /
   * `focus_session.promoted_playbook`, its verb named by `kind`): OWED in the
   * stamp's transaction (durable-events E2, FULL) and delivered after commit,
   * its history row first, then every reactor. `data` sees the receipt (the
   * rename).
   */
  event: {
    agentUserId?: string | null;
    source: string;
    data: (receipt: {
      renamedFrom: string | null;
      renamedTo: string;
    }) => Record<string, unknown>;
  };
}): Promise<ConversionReceipt> {
  const { session, kind, createdId, createdName, userId, event } = params;
  const renamedTo = conversionGoal(session.goal, kind, createdName);
  const renamed = renamedTo !== session.goal;
  const at = new Date();
  const stored: StoredConversion = {
    kind,
    id: createdId,
    name: createdName,
    renamedFrom: renamed ? session.goal : null,
    at: at.toISOString(),
    by: userId,
  };

  const owed = await db.transaction(async (tx) => {
    await tx
      .update(focusSessions)
      .set({
        goal: renamedTo,
        metadata: mergeSessionMetadata({ conversion: stored }),
        updatedAt: at,
      })
      .where(eq(focusSessions.id, session.id));
    return oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action:
        kind === "project"
          ? FOCUS_SESSION_SPAWN_PROJECT_ACTION
          : FOCUS_SESSION_PROMOTE_ACTION,
      subjectId: session.id,
      userId,
      workspaceId: session.workspaceId ?? null,
      sessionId: session.id,
      agentUserId: event.agentUserId ?? null,
      source: event.source,
      data: event.data({ renamedFrom: stored.renamedFrom, renamedTo }),
      delivery: "full",
    });
  });
  await dispatchOwed(owed);

  return {
    created: { kind, id: createdId, name: createdName },
    renamedFrom: stored.renamedFrom,
    renamedTo,
    undoUntil: new Date(at.getTime() + CONVERSION_UNDO_WINDOW_MS).toISOString(),
  };
}

export type RevertResult =
  | {
      ok: true;
      /** The goal the session was restored to. */
      goal: string;
      /** The created object, archived (a used object refuses with `object_in_use`). */
      retired: { kind: ConversionKind; id: string; name: string };
    }
  | {
      ok: false;
      reason:
        | "not_found"
        | "no_conversion"
        | "already_reverted"
        | "window_expired"
        | "object_in_use";
    };

/**
 * THE inverse verb — one door for both conversions. Restores the goal, archives
 * the created object when it is still untouched, and drops the lineage edge.
 *
 * Refuses (never partially applies) when the object has been used: a promotion
 * whose playbook already ran is history, and silently archiving it would be a
 * destructive undo wearing a friendly name.
 */
export async function revertConversion(params: {
  sessionId: string;
  userId: string;
}): Promise<RevertResult> {
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, params.sessionId),
      eq(focusSessions.userId, params.userId)
    ),
  });
  if (!session) return { ok: false, reason: "not_found" };

  const conversion = readConversion(session.metadata);
  if (!conversion) return { ok: false, reason: "no_conversion" };
  if (conversion.revertedAt) return { ok: false, reason: "already_reverted" };
  if (Date.now() - Date.parse(conversion.at) > CONVERSION_UNDO_WINDOW_MS) {
    return { ok: false, reason: "window_expired" };
  }

  // The archive, the lineage-edge drop, and the goal restore are one
  // transaction: a half-revert (goal restored but the created object still
  // live, or the object archived but the lineage link still present) is
  // worse than a revert that fails outright and can be retried. The
  // untouched check and the archive are the shared undo engine's
  // (`safeRevert`); all-or-nothing, because a used object refuses the whole
  // undo rather than half of it.
  //
  // `subjectEntityId`: `spawnProjectFromSession` carries it onto the new
  // project as `project --targets--> entity`, so that edge is the SPAWN'S OWN
  // and must not count as somebody else using the project — counting it made
  // revert refuse `object_in_use` for every spawn from a subject-bound
  // session, i.e. the undo never worked at all there.
  const restoredGoal = conversion.renamedFrom ?? session.goal;
  const revertedAt = new Date();
  let revertOwed: OwedEvent | undefined;
  let lineageDrop: LinkWrite | undefined;
  const outcome = await safeRevert({
    targets: [{ kind: conversion.kind, id: conversion.id }],
    mode: "all_or_nothing",
    sessionId: session.id,
    subjectEntityId: session.subjectEntityId ?? null,
    actor: { userId: params.userId, sessionId: session.id },
    alsoInTransaction: async (tx) => {
      // Drop the lineage edge — the conversion did not happen. A delete, not
      // a release (reason `revert`: an undo takes the thing back whole),
      // through THE link door, which owes `link.delete.completed` here.
      lineageDrop = await deleteLinks(
        tx,
        {
          edge: {
            fromType: "session",
            fromId: session.id,
            toType: conversion.kind,
            toId: conversion.id,
            linkType: "promoted_to",
          },
        },
        {
          actor: { userId: params.userId, sessionId: session.id },
          reason: "revert",
        }
      );

      await tx
        .update(focusSessions)
        .set({
          goal: restoredGoal,
          metadata: mergeSessionMetadata({
            conversion: { ...conversion, revertedAt: revertedAt.toISOString() },
          }),
          // A project spawn FILED the session into the project it created;
          // undoing the spawn unfiles it. Only when it still points there — a
          // person who re-filed it since keeps their choice.
          ...(conversion.kind === "project" &&
          session.projectId === conversion.id
            ? { projectId: null }
            : {}),
          updatedAt: revertedAt,
        })
        .where(eq(focusSessions.id, session.id));
      // The revert's event, OWED in the revert's transaction (durable-events
      // E2, FULL): it commits iff the undo does.
      revertOwed = await oweEvent(tx, {
        subjectType: FOCUS_SESSION_SUBJECT_TYPE,
        action: FOCUS_SESSION_REVERT_ACTION,
        subjectId: session.id,
        userId: params.userId,
        workspaceId: session.workspaceId ?? null,
        sessionId: session.id,
        source: "api",
        data: {
          sessionId: session.id,
          workspaceId: session.workspaceId,
          projectId: session.projectId,
          userId: params.userId,
          goal: restoredGoal,
          revertedKind: conversion.kind,
          revertedId: conversion.id,
          revertedName: conversion.name,
        },
        delivery: "full",
      });
    },
  });
  // Refused before anything was written: the object has been used.
  if (outcome.skipped.length > 0) return { ok: false, reason: "object_in_use" };
  // Delivered after commit: the history row first, then every reactor.
  if (revertOwed) await dispatchOwed(revertOwed);
  if (lineageDrop) await lineageDrop.afterCommit();

  return {
    ok: true,
    goal: restoredGoal,
    retired: {
      kind: conversion.kind,
      id: conversion.id,
      name: conversion.name,
    },
  };
}

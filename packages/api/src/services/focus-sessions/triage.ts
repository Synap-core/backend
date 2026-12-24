/**
 * TRIAGE — the lens for sessions somebody else opened for you.
 *
 * An agent or an automation can start a focus session. Until a person says "yes,
 * this is mine to work", such a session is a SUGGESTION, and mixing suggestions
 * into the working list is what makes a session list unreadable: the limit-50
 * page fills with drafts nobody asked for and the real work falls off the end.
 *
 * NO STORED STATUS, for the same reason `blocked` is not a status (see
 * `session-blocked-by.ts`): a triage session is still `active`/`forming`/
 * `scheduled`, and one column cannot hold both. Acceptance is therefore a
 * RECEIPT — `metadata.triage.acceptedAt` (+ `acceptedBy`) — and triage-pending
 * is DERIVED from it every time:
 *
 *   origin ∈ (agent, automation)  AND  metadata.triage.acceptedAt IS NULL
 *   AND status ∈ OPEN_SESSION_STATUSES
 *   AND not a receipt AND not an import run
 *
 * The predicate exists exactly TWICE and both copies are here: once as SQL (the
 * `list` door's lens, so triage rows never crowd the default page's limit) and
 * once in TypeScript (`isTriagePending`, the row projection the frontend reads
 * instead of re-deriving). They are kept in one file on purpose — a hand-mirrored
 * copy in a router is how the two forks.
 *
 * DISCARD IS CANCEL. There is no "delete a session": discarding routes to the
 * existing terminal status `cancelled` through `completeFocusSession` — the ONE
 * close door — so it retires the session's EPHEMERAL proposals and stamps the
 * outputs the human still owed, both of which were bound to work that is now not
 * happening. The older note here said `focusSessions.update({ status:
 * "cancelled" })` skipped all that; it no longer does — that door funnels a
 * terminal status into the same service (`routers/focus-sessions.ts`), so the
 * divergence this paragraph used to describe is CLOSED, and the note is
 * corrected rather than left to mislead the next reader.
 */

import {
  db,
  and,
  eq,
  inArray,
  isNull,
  not,
  or,
  drizzleSql,
  focusSessions,
} from "@synap/database";
import type { FocusSession, SQL } from "@synap/database";
import { notExists, type AnyColumn } from "drizzle-orm";
import { dispatchOwed, oweEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";
import {
  isPreApprovalHeldReason,
  type PreApprovalHeldReason,
} from "@synap-core/types/governance-rules";
import { completeFocusSession } from "./complete-session.js";
import { OPEN_SESSION_STATUSES } from "./session-statuses.js";
import { mergeSessionMetadata } from "./session-metadata.js";
import { AGENT_PROPOSAL_PACKAGE_KIND } from "./session-kind.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_TRIAGE_ACCEPT_ACTION,
  FOCUS_SESSION_TRIAGE_DISCARD_ACTION,
} from "./lifecycle-events.js";

const logger = createLogger({ module: "focus-sessions/triage" });

/** The origins whose sessions land in triage — nobody triages their own work. */
const TRIAGE_ORIGINS = ["agent", "automation"] as const;

/**
 * An IMPORT RUN (`metadata.intake.door`, stamped by `ensureIntakeSession`) is
 * not a draft either, whoever's key ran it: it records an import that already
 * read its files, and its gate is the review of the proposal it files, not a
 * second "accept the session" (S3 run 6121331d, 17 Dec 2026: the CLI's agent
 * key made the person's own import a draft, and the draft's proposal was left
 * out of the run's review: "Nothing from this job waits for you").
 */
const IMPORT_RUN_DOOR = "import";

/**
 * SQL: rows that are triage-pending right now.
 *
 * A receipt (an agent's proposal package, `session-kind.ts`) is agent-origin
 * but is NOT a draft anyone accepts — its review happens on the proposals it
 * holds. Excluded here, and in `projectTriage`, so the inbox lists drafts only.
 * An import run likewise ({@link IMPORT_RUN_DOOR}).
 */
export function triagePendingWhere(): SQL {
  return and(
    drizzleSql`${focusSessions.metadata} #>> '{kind}' IS DISTINCT FROM ${AGENT_PROPOSAL_PACKAGE_KIND}`,
    drizzleSql`${focusSessions.metadata} #>> '{intake,door}' IS DISTINCT FROM ${IMPORT_RUN_DOOR}`,
    inArray(focusSessions.origin, [...TRIAGE_ORIGINS]),
    inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
    drizzleSql`${focusSessions.metadata} #>> '{triage,acceptedAt}' IS NULL`
  ) as SQL;
}

/**
 * SQL: rows that are NOT triage-pending — the default lens. The exact
 * COMPLEMENT of {@link triagePendingWhere}: every row is in one lens and only
 * one (pinned by `triage-lenses-complement.pglite.test.ts`).
 *
 * `not(triagePendingWhere())` would be wrong on a NULL `origin` (an un-migrated
 * row): `NULL IN (...)` is NULL, and `NOT NULL` is NULL, so the row would vanish
 * from BOTH lenses. Spelled as an explicit OR so an unclassified session stays
 * in the working list, where it was before triage existed. Each clause negates
 * one clause of the pending predicate — the receipt one too: an open,
 * unaccepted receipt is not a draft, so it is here, and its owed asks reach
 * needs-you (ticket 37a6074a).
 */
export function notTriagePendingWhere(): SQL {
  return or(
    drizzleSql`${focusSessions.metadata} #>> '{kind}' IS NOT DISTINCT FROM ${AGENT_PROPOSAL_PACKAGE_KIND}`,
    drizzleSql`${focusSessions.metadata} #>> '{intake,door}' IS NOT DISTINCT FROM ${IMPORT_RUN_DOOR}`,
    isNull(focusSessions.origin),
    not(inArray(focusSessions.origin, [...TRIAGE_ORIGINS])),
    not(inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])),
    drizzleSql`${focusSessions.metadata} #>> '{triage,acceptedAt}' IS NOT NULL`
  ) as SQL;
}

/**
 * SQL: a row that references a session (`proposals.session_id`, …) is NOT
 * filed under a triage-pending draft — no session, or a session that is not
 * `triagePendingWhere()`. The same rule, reached through a foreign key, so a
 * decision filed under an undecided agent draft is left out of needs-you
 * exactly like the draft itself.
 */
export function notUnderTriagePendingSessionWhere(sessionId: AnyColumn): SQL {
  return or(
    isNull(sessionId),
    notExists(
      db
        .select({ one: drizzleSql`1` })
        .from(focusSessions)
        .where(and(eq(focusSessions.id, sessionId), triagePendingWhere()))
    )
  ) as SQL;
}

/** The row shape the derivation needs — anything session-like satisfies it. */
export interface TriageProjectable {
  origin?: string | null;
  status?: string | null;
  metadata?: unknown;
}

export interface TriageProjection {
  /** Waiting for a human to accept or discard it. */
  pending: boolean;
  /** When a human accepted it (ISO), or null. */
  acceptedAt: string | null;
  /** Who accepted it, or null. */
  acceptedBy: string | null;
  /**
   * Why a pending agent run is held although its person allowed the playbook
   * (or an earlier version of it) for agents (`PreApprovalHeldReason`), or
   * null. Only on a pending draft. Always set by {@link projectTriage};
   * optional so a row built elsewhere (a sample world) still types.
   */
  heldBecause?: PreApprovalHeldReason | null;
}

function triageReceipt(metadata: unknown): {
  acceptedAt: string | null;
  acceptedBy: string | null;
  heldBecause: PreApprovalHeldReason | null;
} {
  const bag = (metadata ?? {}) as { triage?: unknown };
  const t = (bag.triage ?? {}) as {
    acceptedAt?: unknown;
    acceptedBy?: unknown;
    heldBecause?: unknown;
  };
  return {
    acceptedAt: typeof t.acceptedAt === "string" ? t.acceptedAt : null,
    acceptedBy: typeof t.acceptedBy === "string" ? t.acceptedBy : null,
    heldBecause: isPreApprovalHeldReason(t.heldBecause) ? t.heldBecause : null,
  };
}

/**
 * THE derivation, in TypeScript — the SQL above and this must agree, which is
 * why they live in one file. Projected onto every `list`/`get` row so no
 * consumer re-implements the predicate.
 */
export function projectTriage(row: TriageProjectable): TriageProjection {
  const receipt = triageReceipt(row.metadata);
  const bag = (row.metadata ?? {}) as Record<string, unknown>;
  const intake = bag["intake"] as { door?: unknown } | null | undefined;
  const pending =
    bag["kind"] !== AGENT_PROPOSAL_PACKAGE_KIND &&
    !(
      intake &&
      typeof intake === "object" &&
      intake.door === IMPORT_RUN_DOOR
    ) &&
    !!row.origin &&
    (TRIAGE_ORIGINS as readonly string[]).includes(row.origin) &&
    !!row.status &&
    (OPEN_SESSION_STATUSES as readonly string[]).includes(row.status) &&
    receipt.acceptedAt === null;
  return {
    pending,
    acceptedAt: receipt.acceptedAt,
    acceptedBy: receipt.acceptedBy,
    heldBecause: pending ? receipt.heldBecause : null,
  };
}

/** Attach the projection to a page of rows (no extra query — pure). */
export function attachTriage<T extends TriageProjectable>(
  rows: readonly T[]
): Array<T & { triage: TriageProjection }> {
  return rows.map((r) => ({ ...r, triage: projectTriage(r) }));
}

export interface TriageDecisionInput {
  sessionId: string;
  /** Owner floor — triage is a decision only the session's owner can make. */
  userId: string;
}

export type TriageDecisionResult =
  | {
      ok: true;
      session: FocusSession;
      /**
       * The run an agent started and HELD on this draft (B6), as accepting it
       * left it: `started` (dispatched now), `failed` (the draft is accepted
       * but its run could not be started — see the log), or absent when the
       * draft held no run.
       */
      heldRun?: { status: "started"; runId: string } | { status: "failed" };
    }
  | { ok: false; reason: "not_found" | "not_pending" };

/** Load with the owner floor. `focus_sessions` is owner-private. */
async function loadOwned(
  sessionId: string,
  userId: string
): Promise<FocusSession | null> {
  const row = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, userId)
    ),
  });
  return (row as FocusSession | undefined) ?? null;
}

/**
 * "Accept as ready" — a human takes ownership of a session an agent or an
 * automation opened. Stamps the receipt; changes NO status (the session was
 * already active, and pretending otherwise would destroy its real state).
 */
export async function acceptFromTriage(
  input: TriageDecisionInput
): Promise<TriageDecisionResult> {
  const session = await loadOwned(input.sessionId, input.userId);
  if (!session) return { ok: false, reason: "not_found" };
  if (!projectTriage(session).pending) {
    return { ok: false, reason: "not_pending" };
  }

  const acceptedAt = new Date().toISOString();
  // The pending predicate rides the UPDATE too, so two engagements racing on
  // one draft (an answer and an attest, `acceptDraftOnEngagement`) stamp it
  // ONCE: the loser matches no row and reads `not_pending`, no second event.
  // The stamp and its event commit together (durable-events E2, FULL):
  // `focus_session.triage_accepted` is OWED in the stamp's transaction and
  // delivered after commit, the history row first, then every reactor.
  const stamped = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(focusSessions)
      .set({
        metadata: mergeSessionMetadata({
          triage: { acceptedAt, acceptedBy: input.userId },
        }),
        updatedAt: new Date(),
      })
      .where(and(eq(focusSessions.id, session.id), triagePendingWhere()))
      .returning();
    if (!row) return null;
    const owed = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_TRIAGE_ACCEPT_ACTION,
      subjectId: row.id,
      userId: input.userId,
      workspaceId: row.workspaceId,
      sessionId: row.id,
      source: "api",
      data: {
        sessionId: row.id,
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        userId: input.userId,
        origin: row.origin,
        goal: row.goal,
        acceptedAt,
      },
      delivery: "full",
    });
    return { row, owed };
  });
  if (!stamped) return { ok: false, reason: "not_pending" };
  const updated = stamped.row;
  await dispatchOwed(stamped.owed);

  // B6: an agent-started run waits, HELD, for exactly this acceptance — it
  // starts now, through the run's own dispatch path. Only the caller whose
  // stamp landed reaches here, and the start claims the hold, so it runs
  // once. Dynamic import: run-playbook's graph reaches back into this file.
  const heldRun = await startHeldRunOn(updated.id);
  return {
    ok: true,
    session: updated as FocusSession,
    ...(heldRun ? { heldRun } : {}),
  };
}

async function startHeldRunOn(
  sessionId: string
): Promise<{ status: "started"; runId: string } | { status: "failed" } | null> {
  try {
    const { startHeldRun } = await import("../playbooks/run-playbook.js");
    const out = await startHeldRun(sessionId);
    return out.status === "started"
      ? { status: "started", runId: out.run.id }
      : null;
  } catch (err) {
    logger.error(
      { err, sessionId },
      "triage accept: the held run could not be started (the draft is accepted)"
    );
    return { status: "failed" };
  }
}

export type TriageDiscardResult =
  | { ok: true; session: FocusSession; expiredEphemerals: number }
  | { ok: false; reason: "not_found" | "not_pending" };

/**
 * Discard — the negative half. Routes to the existing terminal status
 * `cancelled` (nothing is deleted: the session, its channel and its history
 * stay readable), stamps who discarded it and when, and retires the ephemeral
 * proposals that were bound to work now not happening.
 */
export async function discardFromTriage(
  input: TriageDecisionInput
): Promise<TriageDiscardResult> {
  const session = await loadOwned(input.sessionId, input.userId);
  if (!session) return { ok: false, reason: "not_found" };
  if (!projectTriage(session).pending) {
    return { ok: false, reason: "not_pending" };
  }

  // ONE close door: discard is a terminal exit like any other, so it runs the
  // pack + run close + ephemeral expiry + close event (the unblock reactor and
  // the automation matcher only listen there). A bare `status: "cancelled"`
  // write here was the dual path the tRPC/Hub doors were just cured of.
  const discardedAt = new Date();
  const closed = await completeFocusSession({
    sessionId: session.id,
    userId: input.userId,
    terminalStatus: "cancelled",
  });
  if (!closed) return { ok: false, reason: "not_found" };
  const expiredEphemerals = closed.counts.expiredEphemerals;
  // The stamp and its event commit together (durable-events E2, FULL).
  const stamped = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(focusSessions)
      .set({
        metadata: mergeSessionMetadata({
          triage: {
            discardedAt: discardedAt.toISOString(),
            discardedBy: input.userId,
          },
        }),
        updatedAt: discardedAt,
      })
      .where(eq(focusSessions.id, session.id))
      .returning();
    if (!row) return null;
    const owed = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_TRIAGE_DISCARD_ACTION,
      subjectId: row.id,
      userId: input.userId,
      workspaceId: row.workspaceId,
      sessionId: row.id,
      source: "api",
      data: {
        sessionId: row.id,
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        userId: input.userId,
        origin: row.origin,
        goal: row.goal,
        status: row.status,
        expiredEphemerals,
      },
      delivery: "full",
    });
    return { row, owed };
  });
  if (!stamped) return { ok: false, reason: "not_found" };
  const updated = stamped.row;
  await dispatchOwed(stamped.owed);

  return { ok: true, session: updated as FocusSession, expiredEphemerals };
}

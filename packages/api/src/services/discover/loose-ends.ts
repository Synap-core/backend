/**
 * orient's `startHere.looseEnds` (W-B2) — what THE CALLING AGENT left open,
 * each row with the exact call that ends it. Agents keep the books: the pod
 * never asked them to, so a person's queue filled with an agent's leftovers.
 *
 * Four populations, all the calling agent's OWN (never another agent's, never
 * the person's):
 *   - sessions it opened (`agentOpenedSessionsWhere`: ad hoc or from a
 *     playbook, never a run someone else started) idle over
 *     {@link LOOSE_END_IDLE_DAYS} days. Closing one is the agent's to do when
 *     no person touched it and it owes the person nothing (founder Q-B1);
 *     otherwise its asks are withdrawn or handed over first (Q-B2);
 *   - asks it left owed by the person on its ENDED sessions (closed, failed):
 *     nothing retires them, so they wait in the person's queue forever;
 *   - its proposals pending over {@link LOOSE_END_IDLE_DAYS} days;
 *   - automations it created that never fired — the automation-health
 *     warden's ONE rule (`detectZeroRunAutomations`, manual and draft excluded).
 *
 * Plus a fifth, NOT idle-gated (plan v5 F4): its open sessions whose next
 * move is `ready_to_close` by THE next-move rule — everything declared is
 * produced and nothing is owed — listed at once, not after a week, so work
 * whose PRs merged today stops looking open. The PERSON's side of the same
 * rule is the needs-you `review` population (`listSessionsAwaitingReview`).
 *
 * Plus a sixth, NOT idle-gated either (plan b38e5e64 §5.5): the things its
 * ENDED sessions left behind — a subject or target still open or active
 * after the session ended, with no work on it now (`readLeftBehind`, the
 * same read as Moving now's `leftBehind`, narrowed to the agent's own ended
 * sessions).
 *
 * Each section reads on its own; one that cannot be read is
 * `{ status: "unavailable" }`, never an empty list or a zero.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  or,
  inArray,
  lt,
  asc,
  desc,
  drizzleSql,
  focusSessions,
  playbookRuns,
  proposals,
  automations,
  ProposalStatus,
  owedSlotWhere,
  personTouchedSubjectIds,
  personalRequestVisibleWhere,
} from "@synap/database";
import {
  LIVE_RUN_SESSION_STATUSES,
  TERMINAL_SESSION_STATUSES,
  resolveSessionTitle,
} from "@synap-core/types/focus-sessions";
import { workClockIn } from "@synap-core/types/work-clock";
import type { ExpectedOutput } from "@synap/playbooks";
import { openLink } from "../../utils/deep-links.js";
import { isOwedSlot } from "../focus-sessions/owed-outputs.js";
import { attachNextMove } from "../focus-sessions/session-path-sections.js";
import { notReceiptWhere } from "../focus-sessions/session-kind.js";
import { slotKeyAt } from "../focus-sessions/slot-keys.js";
import {
  detectZeroRunAutomations,
  FIRING_STATUSES,
  PRODUCER_BACKED_TRIGGERS,
} from "../proposals/automation-health-predicate.js";
import { loadRunCounts } from "../proposals/automation-health.js";
import { leaveUnreadableRequestsUnnamed } from "../proposals/record-gate.js";

/** Idle this long, a session or a pending proposal is a loose end. */
export const LOOSE_END_IDLE_DAYS = workClockIn("stuck", "days");
/** Rows listed per section; `count` is the whole population. */
export const LOOSE_ENDS_ITEMS = 5;
/** Open sessions read for their next move before "at least this many". */
export const READY_TO_CLOSE_SCAN_CAP = 50;
/** Ended sessions read for their leftover asks before "at least this many". */
const ENDED_SESSIONS_READ_CAP = 100;
/** Ended without retiring its asks (`cancelled` retires them). */
const ENDED_STATUSES = TERMINAL_SESSION_STATUSES.filter(
  (s) => s !== "cancelled"
);

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const logger = createLogger({ module: "discover/loose-ends" });

type Unavailable = { status: "unavailable" };
const UNAVAILABLE: Unavailable = { status: "unavailable" };

/** A section that could not be read: logged, and reported as such. */
function unavailable(section: string, err: unknown): Unavailable {
  logger.warn({ err, section }, "orient: loose ends NOT read — unavailable");
  return UNAVAILABLE;
}

export interface LooseEnds {
  /** The population: the calling agent's own work, never anyone else's. */
  lens: "yours";
  idleDays: number;
  sessions:
    | {
        count: number;
        items: Array<{
          id: string;
          title: string;
          status: string;
          idleDays: number;
          /** Asks on it the person still owes. */
          owedByPerson: number;
          /** A person made a write on it: not yours alone to close. */
          personTouched: boolean;
          /** The call (or the step before it) that ends it. */
          close: string;
        }>;
      }
    | Unavailable;
  asks:
    | {
        count: number;
        /** True when the ended sessions read hit its cap. */
        countIsLowerBound: boolean;
        items: Array<{
          sessionId: string;
          sessionTitle: string;
          key: string;
          label: string;
          owedSince: string | null;
          close: string;
        }>;
      }
    | Unavailable;
  proposals:
    | {
        count: number;
        oldestDays: number | null;
        items: Array<{
          id: string;
          summary: string | null;
          ageDays: number;
          link: string;
          close: string;
        }>;
      }
    | Unavailable;
  automations:
    | {
        count: number;
        items: Array<{
          id: string;
          name: string;
          triggerType: string;
          ageDays: number;
          close: string;
        }>;
      }
    | Unavailable;
  /** Its open sessions ready to close now (see {@link ReadyToClose}). */
  readyToClose: ReadyToClose;
  /** The things its ended sessions left open (see {@link LeftBehindSection}). */
  leftBehind: LeftBehindSection;
}

/**
 * The things the calling agent's ENDED sessions left behind: the session's
 * subject or a target, still in an open or active status, with no session on
 * it now. Newest-ended first; `count` is the whole population.
 */
export type LeftBehindSection =
  | {
      count: number;
      items: Array<{
        entityId: string;
        title: string | null;
        profileSlug: string | null;
        status: string | null;
        category: "open" | "active";
        sessionId: string;
        sessionTitle: string;
        /** How the session ended: closed, cancelled or failed. */
        sessionStatus: string;
        closedAt: string;
        close: string;
      }>;
    }
  | Unavailable;

/**
 * The calling agent's open sessions whose next move is `ready_to_close` — at
 * once, never idle-gated.
 */
export type ReadyToClose =
  | {
      count: number;
      /** True when the open-session scan hit its cap. */
      countIsLowerBound: boolean;
      items: Array<{
        id: string;
        title: string;
        link: string;
        /** Why it reads ready — the next-move rule's own sentence. */
        reason: string;
        close: string;
      }>;
    }
  | Unavailable;

const wholeDays = (from: Date, to: Date) =>
  Math.floor((to.getTime() - from.getTime()) / MS_PER_DAY);

/**
 * Sessions this agent OPENED for this person, whatever process they follow.
 *
 * `origin` says how a session came to exist, not who opened it: a session an
 * agent starts FROM A PLAYBOOK (`synap_start_session` with `templateId`) is
 * `origin: "playbook"`, and narrowing to `"agent"` hid every such session's
 * loose ends from the agent that opened it (finding 47ef3d7a: a cancelled
 * "Win a deal" session's deal never reached the agent's `leftBehind`).
 *
 * The opener is read from typed facts, never from `metadata`:
 *   - `origin: "agent"` — an agent opened it ad hoc (or started a run on its
 *     own, `run-playbook.ts` `startedByAgent`); `agentIds` names WHICH agent
 *     (`create-session.ts` puts the opening agent on the roster);
 *   - `origin: "playbook"` — opened by whoever its `playbook_runs` row names
 *     in `created_by` (`agentUserId ?? userId` at `create-session.ts`). A run
 *     a PERSON started with this agent as executor carries the person there
 *     (`run-playbook.ts` writes the person): the agent merely runs it, so it
 *     is not the agent's loose end.
 * Automation and worker sessions (`origin: "automation"`) and a person's own
 * (`"human"`) never count, even with the agent on their roster.
 */
function agentOpenedSessionsWhere(userId: string, agentUserId: string) {
  return and(
    eq(focusSessions.userId, userId),
    drizzleSql`${agentUserId} = ANY(${focusSessions.agentIds})`,
    or(
      eq(focusSessions.origin, "agent"),
      and(
        eq(focusSessions.origin, "playbook"),
        drizzleSql`EXISTS (SELECT 1 FROM ${playbookRuns} WHERE ${playbookRuns.sessionId} = ${focusSessions.id} AND ${playbookRuns.createdBy} = ${agentUserId})`
      )
    )
  );
}

function readSlots(raw: unknown): ExpectedOutput[] {
  return Array.isArray(raw) ? (raw as ExpectedOutput[]) : [];
}

/**
 * The asks a session's person still owes, each named by the key that withdraws
 * it. Shared with the cleanup pack's `withdraw_ask` items (W-B4).
 */
export function owedAsks(raw: unknown): Array<{
  key: string;
  label: string;
  owedSince: string | null;
}> {
  const slots = readSlots(raw);
  return slots.flatMap((slot, i) =>
    isOwedSlot(slot, slots)
      ? [
          {
            key: slotKeyAt(slots, i) ?? slot.label,
            label: slot.label,
            owedSince: slot.owedSince ?? null,
          },
        ]
      : []
  );
}

/** The call that withdraws one ask (Q-B2: withdraw, or hand it over). */
function withdrawAskCall(sessionId: string, key: string): string {
  return `synap_update_session {"sessionId":"${sessionId}","retireOutput":"${key}"} to withdraw it, adding a "reason" the person reads (the person confirms), or tell them in its room it is theirs now.`;
}

/**
 * What a close left owed by the person (`synap_complete_session`'s
 * `leftOwed`, W-B2). Only `cancelled` retires asks; any other close leaves
 * them in the person's queue, so the closer withdraws or hands each one over
 * (founder Q-B2). Undefined when nothing is owed.
 */
export function leftOwedAfterClose(session: {
  id: string;
  status: string;
  expectedOutputs: unknown;
}):
  | {
      count: number;
      items: Array<{ key: string; label: string; close: string }>;
    }
  | undefined {
  if (session.status === "cancelled") return undefined;
  const asks = owedAsks(session.expectedOutputs);
  if (asks.length === 0) return undefined;
  return {
    count: asks.length,
    items: asks.map((a) => ({
      key: a.key,
      label: a.label,
      close: withdrawAskCall(session.id, a.key),
    })),
  };
}

/** The closing call for an idle session, by Q-B1 / Q-B2. */
export function sessionCloseCall(s: {
  id: string;
  owedByPerson: number;
  personTouched: boolean;
}): string {
  if (s.owedByPerson > 0) {
    return (
      `It still owes the person ${s.owedByPerson} ask${s.owedByPerson === 1 ? "" : "s"}: ` +
      `withdraw each one you no longer need (synap_update_session {"sessionId":"${s.id}","retireOutput":"<key>"} plus a "reason" — the person confirms), ` +
      `or tell them in its room it is theirs now; then synap_complete_session {"sessionId":"${s.id}"}.`
    );
  }
  if (s.personTouched) {
    return `A person worked in it: ask them in its room (synap_post_message) before you close it with synap_complete_session {"sessionId":"${s.id}"}.`;
  }
  return `synap_complete_session {"sessionId":"${s.id}"} — terminalStatus "cancelled" if the work was abandoned.`;
}

async function readIdleSessions(
  userId: string,
  agentUserId: string,
  now: Date
): Promise<LooseEnds["sessions"]> {
  try {
    const cutoff = new Date(now.getTime() - LOOSE_END_IDLE_DAYS * MS_PER_DAY);
    const where = and(
      agentOpenedSessionsWhere(userId, agentUserId),
      inArray(focusSessions.status, [...LIVE_RUN_SESSION_STATUSES]),
      lt(focusSessions.updatedAt, cutoff),
      // Receipts (metadata.kind = the agent-proposal-package marker) are
      // bookkeeping the reaper closes, never a leftover to act on.
      notReceiptWhere()
    );
    const [[total], rows] = await Promise.all([
      db
        .select({ n: drizzleSql<number>`cast(count(*) as integer)` })
        .from(focusSessions)
        .where(where),
      db
        .select({
          id: focusSessions.id,
          title: focusSessions.title,
          goal: focusSessions.goal,
          status: focusSessions.status,
          updatedAt: focusSessions.updatedAt,
          expectedOutputs: focusSessions.expectedOutputs,
        })
        .from(focusSessions)
        .where(where)
        // SESSION-KIND-LENS-EXEMPT: the agent's own work and runs; receipts are excluded in the WHERE (bookkeeping the reaper closes, never a leftover to act on).
        .orderBy(asc(focusSessions.updatedAt))
        .limit(LOOSE_ENDS_ITEMS),
    ]);
    const touched = await personTouchedSubjectIds(
      db,
      "focus_session",
      rows.map((r) => r.id)
    );
    return {
      count: Number(total?.n ?? 0),
      items: rows.map((r) => {
        const item = {
          id: r.id,
          title: resolveSessionTitle(r),
          status: r.status,
          idleDays: wholeDays(new Date(r.updatedAt), now),
          owedByPerson: owedAsks(r.expectedOutputs).length,
          personTouched: touched.has(r.id),
        };
        return { ...item, close: sessionCloseCall(item) };
      }),
    };
  } catch (err) {
    return unavailable("sessions", err);
  }
}

async function readLeftoverAsks(
  userId: string,
  agentUserId: string
): Promise<LooseEnds["asks"]> {
  try {
    const rows = await db
      .select({
        id: focusSessions.id,
        title: focusSessions.title,
        goal: focusSessions.goal,
        expectedOutputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(
        and(
          agentOpenedSessionsWhere(userId, agentUserId),
          inArray(focusSessions.status, [...ENDED_STATUSES]),
          owedSlotWhere()
        )
      )
      // SESSION-KIND-LENS-EXEMPT: the agent's own sessions, every kind.
      .orderBy(asc(focusSessions.updatedAt))
      .limit(ENDED_SESSIONS_READ_CAP);
    const asks = rows.flatMap((r) =>
      owedAsks(r.expectedOutputs).map((a) => ({
        sessionId: r.id,
        sessionTitle: resolveSessionTitle(r),
        ...a,
        close: withdrawAskCall(r.id, a.key),
      }))
    );
    return {
      count: asks.length,
      countIsLowerBound: rows.length >= ENDED_SESSIONS_READ_CAP,
      items: asks.slice(0, LOOSE_ENDS_ITEMS),
    };
  } catch (err) {
    return unavailable("asks", err);
  }
}

async function readOldProposals(
  userId: string,
  agentUserId: string,
  now: Date
): Promise<LooseEnds["proposals"]> {
  try {
    const cutoff = new Date(now.getTime() - LOOSE_END_IDLE_DAYS * MS_PER_DAY);
    const where = and(
      eq(proposals.agentUserId, agentUserId),
      eq(proposals.status, ProposalStatus.PENDING),
      personalRequestVisibleWhere(userId),
      lt(proposals.createdAt, cutoff)
    );
    const [[total], rows] = await Promise.all([
      db
        .select({ n: drizzleSql<number>`cast(count(*) as integer)` })
        .from(proposals)
        .where(where),
      db
        .select({
          id: proposals.id,
          summary: drizzleSql<string | null>`${proposals.data}->>'summary'`,
          createdAt: proposals.createdAt,
        })
        .from(proposals)
        .where(where)
        .orderBy(asc(proposals.createdAt))
        .limit(LOOSE_ENDS_ITEMS)
        .then((found) => leaveUnreadableRequestsUnnamed(found, { userId })),
    ]);
    const items = rows.map((r) => ({
      id: r.id,
      summary: r.summary,
      ageDays: wholeDays(new Date(r.createdAt), now),
      link: openLink(r.id),
      close: `If you no longer want it: synap_reject_proposal {"proposalId":"${r.id}","reason":"<why>"}. Otherwise it waits for the person.`,
    }));
    return {
      count: Number(total?.n ?? 0),
      oldestDays: items[0]?.ageDays ?? null,
      items,
    };
  } catch (err) {
    return unavailable("proposals", err);
  }
}

async function readNeverFiredAutomations(
  agentUserId: string,
  now: Date
): Promise<LooseEnds["automations"]> {
  try {
    const firing = await db
      .select({
        id: automations.id,
        name: automations.name,
        status: automations.status,
        triggerType: automations.triggerType,
        workspaceId: automations.workspaceId,
        createdBy: automations.createdBy,
        createdAt: automations.createdAt,
      })
      .from(automations)
      .where(
        and(
          // The agent's own automations: those it authored (their actor).
          eq(automations.agentUserId, agentUserId),
          inArray(automations.status, FIRING_STATUSES),
          inArray(automations.triggerType, PRODUCER_BACKED_TRIGGERS)
        )
      );
    const findings = detectZeroRunAutomations({
      automations: firing,
      runCountsByAutomationId: await loadRunCounts(firing.map((a) => a.id)),
      now,
    });
    return {
      count: findings.length,
      items: findings.slice(0, LOOSE_ENDS_ITEMS).map((f) => ({
        id: f.automationId,
        name: f.name,
        triggerType: f.triggerType,
        ageDays: f.ageDays,
        close: `synap_run_capability {"verbId":"automation.archive","parameters":{"automationId":"${f.automationId}"}} archives it now (you made it and it never ran; the person can switch it back on).`,
      })),
    };
  } catch (err) {
    return unavailable("automations", err);
  }
}

/**
 * The agent's open sessions ready to close by THE next-move rule
 * (`attachNextMove` → `deriveNextMove`), never a second "done" rule. Only
 * sessions that declared something are scanned (an empty one is `undeclared`,
 * never ready). Never throws.
 */
export async function readSessionsReadyToClose(p: {
  userId: string;
  agentUserId: string;
}): Promise<ReadyToClose> {
  try {
    const rows = await db
      .select()
      .from(focusSessions)
      .where(
        and(
          agentOpenedSessionsWhere(p.userId, p.agentUserId),
          inArray(focusSessions.status, [...LIVE_RUN_SESSION_STATUSES]),
          drizzleSql`jsonb_typeof(${focusSessions.expectedOutputs}) = 'array' AND jsonb_array_length(${focusSessions.expectedOutputs}) > 0`,
          notReceiptWhere()
        )
      )
      // SESSION-KIND-LENS-EXEMPT: projected to {id, title, reason, close} lines for orient, never a page of session rows; receipts are excluded in the WHERE.
      .orderBy(desc(focusSessions.updatedAt))
      .limit(READY_TO_CLOSE_SCAN_CAP);
    const moved = await attachNextMove(rows, { userId: p.userId });
    const ready = moved.filter((r) => r.nextMove.kind === "ready_to_close");
    return {
      count: ready.length,
      countIsLowerBound: rows.length >= READY_TO_CLOSE_SCAN_CAP,
      items: ready.slice(0, LOOSE_ENDS_ITEMS).map((r) => ({
        id: r.id,
        title: resolveSessionTitle(r),
        link: openLink(r.id),
        reason: r.nextMove.reason,
        close: `Grade it (synap_evaluate_session), then synap_complete_session {"sessionId":"${r.id}"}. If more work remains, declare it on the session instead.`,
      })),
    };
  } catch (err) {
    return unavailable("readyToClose", err);
  }
}

/** The call that settles a thing left behind: move it, or work it again. */
function leftBehindCloseCall(t: {
  entityId: string;
  status: string | null;
}): string {
  return (
    `If its work is finished or dropped, move it: synap_update_entity {"entityId":"${t.entityId}", the lifecycle property set to the option it reached, "expectedStatus":"${t.status ?? ""}"}. ` +
    `If work remains, start a session on it: synap_start_session with "subjectEntityId":"${t.entityId}".`
  );
}

/**
 * The things the agent's own ended sessions left open or active
 * (`readLeftBehind`, narrowed to its sessions). Never throws.
 */
async function readLeftBehindSection(
  userId: string,
  agentUserId: string
): Promise<LeftBehindSection> {
  try {
    // Lazy: keeps the lifecycle read graph out of every importer of orient.
    const { readLeftBehind } = await import("../lifecycle/left-behind.js");
    const read = await readLeftBehind(
      { userId, roster: false },
      {
        limit: LOOSE_ENDS_ITEMS,
        sessionWhere: agentOpenedSessionsWhere(userId, agentUserId),
      }
    );
    return {
      count: read.total,
      items: read.items.map((t) => ({
        entityId: t.entityId,
        title: t.title,
        profileSlug: t.profileSlug,
        status: t.status,
        category: t.category,
        sessionId: t.endedSession.id,
        sessionTitle: t.endedSession.label,
        sessionStatus: t.endedSession.status,
        closedAt: t.endedSession.closedAt,
        close: leftBehindCloseCall(t),
      })),
    };
  } catch (err) {
    return unavailable("leftBehind", err);
  }
}

/** The calling agent's loose ends. Never throws: each section reports itself. */
export async function readLooseEnds(p: {
  userId: string;
  agentUserId: string;
  now?: Date;
}): Promise<LooseEnds> {
  const now = p.now ?? new Date();
  const [
    sessions,
    asks,
    proposalsSection,
    automationsSection,
    readyToClose,
    leftBehind,
  ] = await Promise.all([
    readIdleSessions(p.userId, p.agentUserId, now),
    readLeftoverAsks(p.userId, p.agentUserId),
    readOldProposals(p.userId, p.agentUserId, now),
    readNeverFiredAutomations(p.agentUserId, now),
    readSessionsReadyToClose({
      userId: p.userId,
      agentUserId: p.agentUserId,
    }),
    readLeftBehindSection(p.userId, p.agentUserId),
  ]);
  return {
    lens: "yours",
    idleDays: LOOSE_END_IDLE_DAYS,
    sessions,
    asks,
    proposals: proposalsSection,
    automations: automationsSection,
    readyToClose,
    leftBehind,
  };
}

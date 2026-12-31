/**
 * SESSION ACTIVITY — "what did agents DO in this session, in order?" as ONE
 * bounded read. Served by `focusSessions.activity` (the session pages) and by
 * `runs.get` for session / playbook runs (run-detail's spine), so the two can
 * never tell a session's story differently.
 *
 * Before this, `runs.get` returned ONE lifecycle marker for exactly the runs
 * agents do ("the story is the channel"), and the session pages showed the
 * plan (intent) but never the record. Every source below was already durable;
 * nothing here needed a migration.
 *
 * ── Sources, merged by time ────────────────────────────────────────────────
 *   turns     — `chat_turns` in the session's room + their `chat_turn_events`
 *               (`step` → tool calls/results, through the ONE tool-run
 *               projection `projectToolRuns`; `error` frames). A turn whose
 *               status is `running` is the only "in flight" fact.
 *   events    — `events.session_id = :id` (0241 temporal spine) through
 *               `eventVisibleWhere`: every governed domain write by ANY agent,
 *               external MCP agents included. `.completed` phase only.
 *   proposals — `proposals.session_id = :id`: drafts awaiting, decided ones.
 *               Auto-approved receipts are skipped — the write event already
 *               says it; a human-approved decision REPLACES the write event it
 *               authorized (one row, not two).
 *   asks      — the session's owed slots (`isOwedSlot`): handed back to you.
 *   notes     — agent messages posted in the room that are not a turn's own
 *               reply (progress / questions via `post_message`).
 *
 * `live` (turn in flight + newest activity) comes from `loadSessionLiveness`,
 * the one liveness read the list rows share (D1).
 *
 * ── EMPTY vs FAILED ────────────────────────────────────────────────────────
 * Each source is read on its own. A source that throws is NAMED in
 * `unreadable` and the rest still render; it is never folded into "nothing
 * happened". A session the reader may not open returns `null` (the callers
 * turn that into NOT_FOUND / the private placeholder), never an empty list.
 *
 * ── Bounds ─────────────────────────────────────────────────────────────────
 * Every source has a cap; the merge keeps the newest `ACTIVITY_ITEM_CAP`.
 * Hitting any cap sets `truncated` — "Show all" then means "more exists".
 */

import {
  db,
  and,
  desc,
  eq,
  inArray,
  isNull,
  like,
  chatTurns,
  chatTurnEvents,
  focusSessions,
  messages,
  MessageAuthorType,
  proposals,
  users,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { events } from "@synap/database/schema";
import { notExists } from "drizzle-orm";
import { createLogger } from "@synap-core/core";
import { isTerminalSessionStatus } from "@synap-core/types/focus-sessions";
import {
  projectToolRuns,
  type SessionActivityActor,
  type SessionActivityStatus,
  type SessionActivitySource,
  type SessionActivityItem,
  type SessionActivityWire,
  type ToolRunStep,
} from "@synap-core/types/run-activity";
import type { ExpectedOutput } from "@synap/playbooks";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { eventVisibleWhere } from "../../access/event-visibility.js";
import { personGrantReadPredicate } from "../../access/grant-read.js";
import { proposalUserFloor } from "../../routers/proposals/scope-conditions.js";
import { isOwedSlot } from "../focus-sessions/owed-outputs.js";
import { SESSION_ACTIVITY_LEAD_MS } from "./session-liveness.js";
import { unreadableTargetSessionIds } from "../proposals/session-content-redaction.js";
import {
  loadSessionLiveness,
  SESSION_ACTIVITY_RULE,
} from "./session-liveness.js";
import { leaveUnreadableRequestsUnnamed } from "../proposals/record-gate.js";
import { reduceToolStep } from "../../utils/tool-step-visibility.js";

const logger = createLogger({ module: "session-activity" });

/** The merged list a surface receives — newest kept. */
export const ACTIVITY_ITEM_CAP = 300;
const TURN_CAP = 25;
const TURN_EVENT_CAP = 800;
const EVENT_CAP = 200;
const PROPOSAL_CAP = 100;
const NOTE_CAP = 40;
/** A note is one line; the conversation pane owns the full message. */
const NOTE_TITLE_MAX = 140;

/** Session lifecycle verbs worth a bookend row. Progress updates are not. */
const LIFECYCLE_ACTIONS: ReadonlySet<string> = new Set<string>(
  SESSION_ACTIVITY_RULE.lifecycleActions
);

const SESSION_SUBJECTS: ReadonlySet<string> = new Set<string>(
  SESSION_ACTIVITY_RULE.sessionSubjects
);

export interface SessionActivityReader {
  userId: string;
  /** Honour the human-roster read branch (a human door). */
  roster: boolean;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function rec(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function proposalStatus(status: string): SessionActivityStatus | null {
  switch (status) {
    case "pending":
      return "pending";
    case "approved":
      return "approved";
    case "rejected":
      return "rejected";
    case "approval_failed":
      return "failed";
    // auto_approved (a receipt — its write event tells it), reverted,
    // withdrawn, expired: not a decision anyone took in this session's story.
    default:
      return null;
  }
}

/** `entity.create.completed` → `{ subject: "entity", action: "create" }`. */
export function parseEventType(
  type: string
): { subject: string; action: string } | null {
  const parts = type.split(".");
  if (parts.length < 3 || parts[parts.length - 1] !== "completed") return null;
  return {
    subject: parts.slice(0, -2).join("."),
    action: parts[parts.length - 2]!,
  };
}

type ItemDraft = Omit<SessionActivityItem, "actor"> & {
  actorId: string | null;
  actorIsAgent: boolean;
};

function draft(
  over: Partial<ItemDraft> & Pick<ItemDraft, "id" | "at" | "kind">
): ItemDraft {
  return {
    status: null,
    turnId: null,
    action: null,
    objectKind: null,
    objectId: null,
    objectTitle: null,
    title: null,
    error: null,
    proposalId: null,
    actorId: null,
    actorIsAgent: false,
    ...over,
  };
}

/**
 * The session's activity, or `null` when the reader may not open the session.
 */
export async function loadSessionActivity(
  reader: SessionActivityReader,
  sessionId: string
): Promise<SessionActivityWire | null> {
  const { userId, roster } = reader;
  const [session] = await db
    .select({
      id: focusSessions.id,
      status: focusSessions.status,
      channelId: focusSessions.channelId,
      expectedOutputs: focusSessions.expectedOutputs,
      startedAt: focusSessions.startedAt,
      createdAt: focusSessions.createdAt,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        sessionReadableWhere({ userId, roster })
      )
    )
    .limit(1);
  if (!session) return null;

  const unreadable: SessionActivitySource[] = [];
  let truncated = false;
  const drafts: ItemDraft[] = [];
  let turnInFlight = false;
  let inFlightSince: Date | null = null;
  let inFlightTurnId: string | null = null;

  const attempt = async (
    source: SessionActivitySource,
    read: () => Promise<void>
  ): Promise<void> => {
    try {
      await read();
    } catch (err) {
      logger.warn(
        { err, sessionId, source },
        "session activity sub-read failed"
      );
      unreadable.push(source);
    }
  };

  const channelId = session.channelId ?? null;

  // ── turns ────────────────────────────────────────────────────────────────
  await attempt("turns", async () => {
    if (!channelId) return;
    const turns = await db
      .select({
        id: chatTurns.id,
        status: chatTurns.status,
        startedAt: chatTurns.startedAt,
        userId: chatTurns.userId,
      })
      .from(chatTurns)
      .where(eq(chatTurns.channelId, channelId))
      .orderBy(desc(chatTurns.startedAt))
      .limit(TURN_CAP + 1);
    if (turns.length > TURN_CAP) {
      truncated = true;
      turns.length = TURN_CAP;
    }
    for (const t of turns) {
      if (t.status === "running") {
        turnInFlight = true;
        if (!inFlightSince || t.startedAt > inFlightSince) {
          inFlightSince = t.startedAt;
          inFlightTurnId = t.id;
        }
      }
    }
    if (turns.length === 0) return;

    const rows = await db
      .select({
        turnId: chatTurnEvents.turnId,
        seq: chatTurnEvents.seq,
        type: chatTurnEvents.type,
        payload: chatTurnEvents.payload,
        createdAt: chatTurnEvents.createdAt,
      })
      .from(chatTurnEvents)
      .where(
        and(
          inArray(
            chatTurnEvents.turnId,
            turns.map((t) => t.id)
          ),
          inArray(chatTurnEvents.type, ["step", "error"])
        )
      )
      .orderBy(desc(chatTurnEvents.createdAt))
      .limit(TURN_EVENT_CAP + 1);
    if (rows.length > TURN_EVENT_CAP) {
      truncated = true;
      rows.length = TURN_EVENT_CAP;
    }

    const ownTurns = new Set(
      turns.filter((t) => t.userId === userId).map((t) => t.id)
    );
    const byTurn = new Map<string, typeof rows>();
    for (const r of rows) {
      const list = byTurn.get(r.turnId) ?? [];
      list.push(r);
      byTurn.set(r.turnId, list);
    }
    for (const [turnId, list] of byTurn) {
      list.sort((a, b) => a.seq - b.seq);
      const steps: ToolRunStep[] = [];
      const stepAt = new Map<string, Date>();
      for (const r of list) {
        const payload = rec(r.payload);
        if (r.type === "error") {
          // A cancellation is the person pressing Stop — terminal, not a fault.
          if (payload.code === "cancelled") continue;
          drafts.push(
            draft({
              id: `turn-error:${turnId}:${r.seq}`,
              at: r.createdAt,
              kind: "error",
              status: "failed",
              turnId,
              error: str(payload.message) ?? null,
            })
          );
          continue;
        }
        // Tool details go to the person the turn ran for.
        const step = ownTurns.has(turnId)
          ? rec(payload.step)
          : reduceToolStep(payload.step);
        const id = str(step.id);
        const type = str(step.type);
        if (!id || !type) continue;
        steps.push(step as unknown as ToolRunStep);
        stepAt.set(id, r.createdAt);
      }
      // THE one projection — the same rule relay's chat and the browser's
      // chat settle their tool rows by.
      for (const card of projectToolRuns(steps)) {
        drafts.push(
          draft({
            id: `tool:${turnId}:${card.id}`,
            at: stepAt.get(card.id) ?? list[0]!.createdAt,
            kind: "tool",
            status: card.status,
            turnId,
            action: card.toolName,
            title: card.label,
            error: card.status === "failed" ? (card.detail ?? null) : null,
            actorIsAgent: true,
          })
        );
      }
    }
  });

  // ── proposals (read BEFORE events: a decided one replaces its write) ─────
  const decidedProposalIds = new Set<string>();
  await attempt("proposals", async () => {
    const stored = await db
      .select({
        id: proposals.id,
        proposalType: proposals.proposalType,
        status: proposals.status,
        targetType: proposals.targetType,
        targetId: proposals.targetId,
        data: proposals.data,
        agentUserId: proposals.agentUserId,
        createdAt: proposals.createdAt,
        reviewedAt: proposals.reviewedAt,
      })
      .from(proposals)
      .where(
        and(
          eq(proposals.sessionId, sessionId),
          // The floor every proposal reader shares (LENS ∪ OWNERSHIP): a
          // pending proposal by the viewer's own agent outside a member
          // workspace is in Needs-you, so it is in "waiting on you" here too.
          proposalUserFloor(userId)
        )
      )
      .orderBy(desc(proposals.createdAt))
      .limit(PROPOSAL_CAP + 1);
    if (stored.length > PROPOSAL_CAP) {
      truncated = true;
      stored.length = PROPOSAL_CAP;
    }
    // Nor the name of a record the reader may not read.
    const rows = await leaveUnreadableRequestsUnnamed(stored, { userId });
    // A proposal ABOUT another session the reader cannot open keeps its verb,
    // never that session's name (decision D1).
    const withheld = await unreadableTargetSessionIds(rows, { userId, roster });
    for (const r of rows) {
      const status = proposalStatus(r.status);
      if (!status) continue;
      const request = rec(r.data);
      const payload = rec(request.data);
      if (status !== "pending") decidedProposalIds.add(r.id);
      drafts.push(
        draft({
          id: `proposal:${r.id}`,
          // A decision sits where it was DECIDED; a pending one where it was filed.
          at:
            status === "pending" ? r.createdAt : (r.reviewedAt ?? r.createdAt),
          kind: "decision",
          status,
          action: r.proposalType,
          objectKind:
            str(payload.profileSlug) ?? str(payload.type) ?? r.targetType,
          objectId: r.targetId,
          objectTitle: withheld.has(r.targetId)
            ? null
            : (str(request.targetName) ??
              str(payload.title) ??
              str(payload.name)),
          proposalId: r.id,
          actorId: r.agentUserId ?? null,
          actorIsAgent: !!r.agentUserId,
        })
      );
    }
  });

  // ── events ───────────────────────────────────────────────────────────────
  await attempt("events", async () => {
    // The session's creation less the lead an event recorded under it may
    // predate it (`SESSION_ACTIVITY_LEAD_MS`, the liveness read's floor too).
    const since = new Date(
      new Date(session.createdAt).getTime() - SESSION_ACTIVITY_LEAD_MS
    );
    const rows = await readEvents({ since }, (ev) =>
      db
        .select({
          id: ev.c.id,
          at: ev.c.timestamp,
          type: ev.c.type,
          subjectId: ev.c.subjectId,
          subjectType: ev.c.subjectType,
          data: ev.c.data,
          proposalId: ev.c.proposalId,
          agentUserId: ev.c.agentUserId,
          isAgent: ev.c.isAgent,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.sessionId, sessionId),
            like(ev.c.type, "%.completed"),
            eventVisibleWhere({ userId, roster }),
            // And the reader's team role (0597), as the timeline: a record
            // it does not read is not named by its events here either.
            personGrantReadPredicate(events, userId)
          )
        )
        .orderBy(desc(ev.c.timestamp))
        .limit(EVENT_CAP + 1)
    );
    if (rows.length > EVENT_CAP) {
      truncated = true;
      rows.length = EVENT_CAP;
    }
    for (const e of rows) {
      const parsed = parseEventType(e.type);
      if (!parsed) continue;
      const data = rec(e.data);
      const isSessionSubject =
        SESSION_SUBJECTS.has(parsed.subject) ||
        SESSION_SUBJECTS.has(e.subjectType);
      if (isSessionSubject) {
        if (!LIFECYCLE_ACTIONS.has(parsed.action)) continue;
        drafts.push(
          draft({
            id: `event:${e.id}`,
            at: e.at,
            kind: "lifecycle",
            status: "done",
            action: parsed.action,
            objectKind: "session",
            objectId: e.subjectId,
            actorId: e.agentUserId ?? null,
            actorIsAgent: !!e.isAgent,
          })
        );
        continue;
      }
      // The decision row already tells this write (approved by a person).
      if (e.proposalId && decidedProposalIds.has(e.proposalId)) continue;
      drafts.push(
        draft({
          id: `event:${e.id}`,
          at: e.at,
          kind: "write",
          status: "done",
          action: parsed.action,
          objectKind: str(data.profileSlug) ?? e.subjectType,
          objectId: e.subjectId,
          objectTitle: str(data.title) ?? str(data.name),
          proposalId: e.proposalId ?? null,
          actorId: e.agentUserId ?? null,
          actorIsAgent: !!e.isAgent,
        })
      );
    }
  });

  // ── asks (owed slots) ────────────────────────────────────────────────────
  await attempt("asks", async () => {
    const slots = Array.isArray(session.expectedOutputs)
      ? (session.expectedOutputs as ExpectedOutput[])
      : [];
    for (const slot of slots) {
      if (!slot || typeof slot !== "object" || !isOwedSlot(slot, slots)) {
        continue;
      }
      const label = str(slot.label);
      if (!label) continue;
      const owedSince = str((slot as { owedSince?: unknown }).owedSince);
      drafts.push(
        draft({
          id: `ask:${label}`,
          at: owedSince ? new Date(owedSince) : session.startedAt,
          kind: "ask",
          status: "pending",
          title: label,
        })
      );
    }
  });

  // ── notes (agent messages that are not a turn's own reply) ───────────────
  // A turn's reply is excluded in SQL against EVERY turn, not the `TURN_CAP`
  // newest the turns source read: a window smaller than this one's would let
  // the replies of older turns through as "notes".
  await attempt("notes", async () => {
    if (!channelId) return;
    const rows = await db
      .select({
        id: messages.id,
        content: messages.content,
        at: messages.timestamp,
        routedTeammateId: messages.routedTeammateId,
      })
      .from(messages)
      .where(
        and(
          eq(messages.channelId, channelId),
          eq(messages.authorType, MessageAuthorType.AI_AGENT),
          isNull(messages.deletedAt),
          notExists(
            db
              .select({ id: chatTurns.id })
              .from(chatTurns)
              .where(eq(chatTurns.assistantMessageId, messages.id))
          )
        )
      )
      .orderBy(desc(messages.timestamp))
      .limit(NOTE_CAP + 1);
    if (rows.length > NOTE_CAP) {
      truncated = true;
      rows.length = NOTE_CAP;
    }
    for (const m of rows) {
      const firstLine =
        m.content
          .split("\n")
          .find((l) => l.trim())
          ?.trim() ?? "";
      if (!firstLine) continue;
      drafts.push(
        draft({
          id: `note:${m.id}`,
          at: m.at,
          kind: "note",
          status: "done",
          title:
            firstLine.length > NOTE_TITLE_MAX
              ? `${firstLine.slice(0, NOTE_TITLE_MAX - 1)}…`
              : firstLine,
          objectId: m.id,
          actorId: m.routedTeammateId ?? null,
          actorIsAgent: true,
        })
      );
    }
  });

  // ── merge: oldest first, newest ACTIVITY_ITEM_CAP kept ───────────────────
  drafts.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  if (drafts.length > ACTIVITY_ITEM_CAP) {
    truncated = true;
    drafts.splice(0, drafts.length - ACTIVITY_ITEM_CAP);
  }

  const actors = await resolveActors([
    ...new Set(drafts.map((d) => d.actorId).filter((x): x is string => !!x)),
  ]);
  const items: SessionActivityItem[] = drafts.map(
    ({ actorId, actorIsAgent, ...rest }) => ({
      ...rest,
      actor: actorId
        ? (actors.get(actorId) ?? {
            id: actorId,
            name: null,
            isAgent: actorIsAgent,
          })
        : null,
    })
  );
  const last = items[items.length - 1];

  // `live` is THE liveness read (`loadSessionLiveness`) — the same function
  // the session list rows carry — so the page's header mark, its Now line and
  // the list mark all judge "working right now" (D1) off identical facts. If
  // that read fails, the facts this read gathered itself stand in: the
  // in-flight turn from the turns source and the newest item — both recorded,
  // neither invented.
  const measured = (
    await loadSessionLiveness({ userId, roster }, [session])
  ).get(session.id);

  return {
    sessionId,
    items,
    truncated,
    terminal: isTerminalSessionStatus(session.status),
    live: measured ?? {
      turnInFlight,
      turnId: inFlightTurnId,
      since: inFlightSince,
      lastAt: last ? last.at : null,
    },
    unreadable,
  };
}

/**
 * Names for the actors on the page — one batched read. A failure here costs
 * the NAMES only (each actor keeps its id), never the activity.
 */
async function resolveActors(
  ids: string[]
): Promise<Map<string, SessionActivityActor>> {
  const out = new Map<string, SessionActivityActor>();
  if (ids.length === 0) return out;
  try {
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        userType: users.userType,
        agentType: users.agentType,
      })
      .from(users)
      .where(inArray(users.id, ids));
    for (const u of rows) {
      out.set(u.id, {
        id: u.id,
        name: u.name ?? u.agentType ?? null,
        isAgent: u.userType !== "human",
      });
    }
  } catch (err) {
    logger.warn({ err }, "session activity actor names unreadable");
  }
  return out;
}

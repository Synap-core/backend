/**
 * A `proposed` decision IS a question for the person (the decision mesh: the
 * inverse of answer → decision, `decision-from-answer.ts`).
 *
 * THE SEAM: every entity create/update door ends in the side-effect fan-out
 * (the owed fact's delivery on the tRPC/MCP/Hub doors, the materializer on the
 * approval path) — it is how automations see entity writes at all. Hooking a
 * reactor there means ONE door, not one per router (the
 * `session-unblock-reactor.ts` IoC precedent: `@synap/events` cannot import
 * `@synap/api`, so the api process registers its own reactors at boot).
 *
 * `decisionStatus` is the decision's declared lifecycle, so a MOVE arrives on
 * the status door's transition (`entity.transition.completed`); the update the
 * door still dual-emits for it is skipped (`isDualEmittedStatusUpdate`), so a
 * move is seen once.
 *
 * ON ENTERING `decisionStatus: 'proposed'` (created so, or moved into it —
 * {@link entersProposed}; any other edit of a proposed decision asks nothing)
 * AND ONLY WHEN AN AGENT WROTE IT ({@link decisionHasAgentAuthor}: a person's
 * own proposed decision is their note, not a question) AND ONLY WHEN IT OFFERS
 * REAL ALTERNATIVES ({@link askForDecision}) — ensure ONE owed human slot
 * asks it:
 *   `{kind:'decision', owner:'human', blockedReason:'decision', ask, decisionId,
 *   ref → the decision}`. The ask is a `choose` over the decision's
 *   `decisionOptions` (recommended marked, or via `recommendedOption`), else
 *   over the decision itself and the alternatives its `alternatives` field
 *   lists. A decision with nothing to choose between files NO card (founder
 *   D1, 21 Dec 2026): accepting or rejecting it is a person-only status move
 *   taken on the decision itself, and its needs-you row is derived from its
 *   status (`signals/proposed-decisions.ts`). Stamped with the
 *   agent that wrote it and the decision as its cause (`stampAskProvenance`).
 *   HOME: the session it was created in (its `sourceSessionId`, else the
 *   writing request's session) when that session is the owner's and open;
 *   otherwise a minimal one-slot session named after the decision. Answering
 *   the slot UPDATES the decision (`slot.decisionId`).
 *
 * RECORDED FROM THE PERSON'S ANSWER (`cited-answer.ts`): the ask is one
 * CONFIRM instead, with their words, whatever alternatives it lists.
 *
 * ON ANY OTHER STATUS — an owed slot still asking about it is moot (decided on
 * the entity itself): retired `decision_resolved`. An ANSWERED slot is left
 * alone — the agent still has to pick its answer up.
 *
 * CLOSE: a one-slot session THIS reactor opened (marked
 * `metadata.decisionAskFor = <decisionId>`, {@link DECISION_ASK_SESSION_KEY})
 * exists only to ask; once the decision is no longer proposed (answered — the
 * answer updates it — or resolved elsewhere) and nothing else is owed there,
 * it is closed through the ONE close door (`completeFocusSession`). A session
 * the ask was merely HOMED in (the agent's own) is never closed here.
 *
 * IDEMPOTENT: never two open slots for one decision. Re-checked under the
 * session row lock.
 *
 * NEVER THROWS, NEVER SILENT: failures are logged at error level.
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  inArray,
  drizzleSql,
  entities,
  focusSessions,
} from "@synap/database";
import {
  dispatchOwed,
  isDualEmittedStatusUpdate,
  registerReactor,
  type OwedEvent,
  type Reactor,
} from "@synap/events";
import type { ExpectedOutput, SlotAsk, SlotAskCause } from "@synap/playbooks";
import {
  AskOptionSchema,
  AskSchema,
  askOptionKey,
  stripLeadingRestatement,
  ASK_LIMITS,
  type AskOption,
} from "@synap-core/types/ask";
import {
  OPEN_SESSION_STATUSES,
  SESSION_TITLE_MAX,
} from "@synap-core/types/focus-sessions";
import { stampDefaultOptionAuthor } from "./decision-timeout.js";
import { citedConfirm, citedWordsOfDecision } from "./cited-answer.js";
import { reconcileOwedSince } from "../focus-sessions/update-session.js";
import { updateExpectedOutputsLocked } from "../focus-sessions/delegate-output.js";
import { oweSlotsAsked } from "../focus-sessions/slot-asked-event.js";
import { fileAskList } from "../focus-sessions/file-ask-list.js";
import { normalizeExpectedLabel } from "../focus-sessions/expected-label.js";
import { mergeSessionMetadata } from "../focus-sessions/session-metadata.js";
import {
  deliverableOwedBy,
  isDeliverableOutstanding,
} from "@synap-core/types/units";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";

const logger = createLogger({ module: "decision-ask-reactor" });

export const DECISION_PROFILE_SLUG = "decision";
/**
 * `focus_sessions.metadata` key marking a session THIS reactor created to ask
 * one decision — the only sessions it may close. Value: the decision id.
 */
export const DECISION_ASK_SESSION_KEY = "decisionAskFor";
const LABEL_MAX = 120;
const RECOMMENDED_MARK = "(recommended)";

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export type DecisionRow = {
  id: string;
  userId: string;
  workspaceId: string | null;
  title: string | null;
  properties: Record<string, unknown>;
  createdByKind: string | null;
  agentUserId: string | null;
  /** ISO — when the decision was written (the ask cause's date). */
  createdAt?: string | null;
};

// ─── Pure ───────────────────────────────────────────────────────────────────

/**
 * The alternatives a decision's prose `alternatives` field lists, as ask
 * options: one per bullet or numbered line ("- Label — what it does", the
 * shape `decisionFromAnswer` writes), its " (recommended)" mark dropped. A
 * paragraph of prose lists nothing: only list lines are options. Pure.
 */
export function alternativesAsOptions(text: unknown): AskOption[] {
  if (typeof text !== "string") return [];
  const out: AskOption[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(?:[-*\u2022]|\d+[.)])\s+(.+)$/.exec(line);
    if (!m) continue;
    let item = m[1]!.trimEnd();
    if (item.toLowerCase().endsWith(RECOMMENDED_MARK)) {
      item = item.slice(0, -RECOMMENDED_MARK.length);
    }
    item = item.trim();
    const [head, ...rest] = item.split(" \u2014 ");
    const label = clip(head!.trim(), ASK_LIMITS.optionLabelMaxChars);
    if (!label) continue;
    const description = rest.join(" \u2014 ").trim();
    out.push({
      label,
      ...(description
        ? {
            description: clip(
              description,
              ASK_LIMITS.optionDescriptionMaxChars
            ),
          }
        : {}),
    });
  }
  return out;
}

/**
 * The ask for a proposed decision, ONLY when it offers real alternatives
 * (founder D1, 21 Dec 2026, plan aad5dabc S5): `decisionOptions` (≥ 2 valid
 * options) ⇒ a `choose`, with the recommendation taken from an option's own
 * flag or from `recommendedOption` (at most one kept); else the decision
 * itself (recommended) against the alternatives its `alternatives` field
 * lists. Nothing to choose between ⇒ `null`: no card is filed, the person
 * accepts or rejects it on the decision itself, and its needs-you row is
 * derived from its status (`proposed-decisions.ts`). Parsed with the ONE ask
 * schema — an option that does not parse is dropped, never stored.
 */
export function askForDecision(
  properties: Record<string, unknown>,
  title: string
): SlotAsk | null {
  const raw = Array.isArray(properties.decisionOptions)
    ? properties.decisionOptions
    : [];
  const recommendedKey =
    typeof properties.recommendedOption === "string"
      ? properties.recommendedOption
      : null;
  const options: AskOption[] = [];
  for (const o of raw) {
    const parsed = AskOptionSchema.safeParse(o);
    if (parsed.success) options.push(parsed.data);
    if (options.length >= ASK_LIMITS.optionsMax) break;
  }
  if (options.length >= 2) {
    let recommendedSeen = false;
    const marked = options.map((o) => {
      const rec =
        !recommendedSeen &&
        (recommendedKey !== null
          ? askOptionKey(o) === recommendedKey
          : o.recommended === true);
      if (rec) recommendedSeen = true;
      const { recommended: _r, ...rest } = o;
      return rec ? { ...rest, recommended: true } : rest;
    });
    const ask = AskSchema.safeParse({ mode: "choose", options: marked });
    if (ask.success) return ask.data as SlotAsk;
  }
  const proposal = clip(title, ASK_LIMITS.optionLabelMaxChars);
  const alternatives = alternativesAsOptions(properties.alternatives)
    .filter((o) => o.label !== proposal)
    .slice(0, ASK_LIMITS.optionsMax - 1);
  if (alternatives.length === 0) return null;
  const ask = AskSchema.safeParse({
    mode: "choose",
    options: [{ label: proposal, recommended: true }, ...alternatives],
  });
  return ask.success ? (ask.data as SlotAsk) : null;
}

/**
 * The title as a slot label no other slot of the session holds: "<title>",
 * else "<title> (2)", "(3)"… The label is the card's heading, so it is never
 * made unique with an id fragment. Pure.
 */
function uniqueLabel(title: string, taken: ReadonlySet<string>): string {
  const free = (label: string) =>
    !taken.has(normalizeExpectedLabel(label) ?? "");
  const label = clip(title, LABEL_MAX);
  if (free(label)) return label;
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const numbered = `${clip(title, LABEL_MAX - suffix.length)}${suffix}`;
    if (free(numbered)) return numbered;
  }
}

/** The decision's name as the person reads it. Pure. */
function decisionTitle(decision: Pick<DecisionRow, "title">): string {
  return (decision.title ?? "").trim() || "Untitled decision";
}

/**
 * The owed slot that asks a proposed decision. Pure. Said once: the label is
 * the decision's title (a key, never "Decide: <title>", and the card's
 * heading), the confirm's answers say what they do, and `why` is what the
 * summary says beyond the title.
 */
export function decisionSlot(
  decision: Pick<DecisionRow, "id" | "title" | "properties">,
  takenLabels: ReadonlySet<string>,
  ask: SlotAsk,
  now: Date = new Date(),
  /** Said instead of the summary: the words a cited decision came from. */
  said?: string
): ExpectedOutput {
  const title = decisionTitle(decision);
  const label = uniqueLabel(title, takenLabels);
  const summary =
    typeof decision.properties.summary === "string"
      ? decision.properties.summary.trim()
      : "";
  // The summary minus the title it opens with (a title cut from the summary's
  // first sentence, the 10-18 backfill), or nothing when that is all it says.
  const why = said ?? stripLeadingRestatement(summary, title);
  return reconcileOwedSince(
    {
      kind: "decision",
      label,
      status: "pending",
      owner: "human",
      blockedReason: "decision",
      ...(why ? { why: clip(why, 500) } : {}),
      ref: { kind: "entity", id: decision.id },
      ask,
      decisionId: decision.id,
    },
    now
  );
}

/** What raised the ask: the agent's decision, as the card's door. Pure. */
function decisionAskCause(
  decision: Pick<DecisionRow, "id" | "createdAt">
): SlotAskCause {
  return {
    kind: "decision",
    ref: { kind: "entity", id: decision.id },
    ...(decision.createdAt ? { at: decision.createdAt } : {}),
  };
}

/** Is this slot STILL ASKING about the decision (owed, unanswered)? Pure. */
export function isOpenDecisionAsk(
  slot: ExpectedOutput,
  decisionId: string
): boolean {
  // The slot alone: a decision ask is never a criterion's grade, the one
  // slot whose owed-ness reads its session's other outputs.
  return (
    slot?.decisionId === decisionId &&
    deliverableOwedBy(slot) === "you" &&
    !slot.answer
  );
}

/**
 * Did an AGENT write this decision? Only then is `proposed` a question for the
 * person (founder, 2026-10-26): a person's own proposed decision is
 * their note, and nobody is asking them anything. Pure.
 */
export function decisionHasAgentAuthor(
  decision: Pick<DecisionRow, "createdByKind" | "agentUserId">
): boolean {
  return !!decision.agentUserId || decision.createdByKind === "ai_agent";
}

/**
 * Did THIS write put the decision into `proposed`? A create, or a change of its
 * status from something else: a move through the status door (the
 * transition's `from` / `to`), or a write that sets the status outside it (a
 * revert, a sync) and reports `changed.<slug>` / `previous.<slug>` on the
 * update. Any other edit of a proposed decision (a renamed title, a backfill)
 * is not a new question. Pure.
 */
function entersProposed(payload: {
  action: string;
  data?: Record<string, unknown> | null;
}): boolean {
  if (payload.action === "create") return true;
  if (payload.action === "transition") {
    return payload.data?.to === "proposed" && payload.data?.from !== "proposed";
  }
  return (
    payload.action === "update" &&
    payload.data?.["changed.decisionStatus"] === true &&
    payload.data?.["previous.decisionStatus"] !== "proposed"
  );
}

/** Retire the slots still asking about a resolved decision. Pure; null = no change. */
export function retireResolvedDecisionAsks(
  outputs: ExpectedOutput[],
  decisionId: string,
  now: Date = new Date()
): ExpectedOutput[] | null {
  let changed = false;
  const next = outputs.map((o) => {
    if (!isOpenDecisionAsk(o, decisionId)) return o;
    changed = true;
    return {
      ...o,
      retiredAt: now.toISOString(),
      retiredReason: "decision_resolved" as const,
    };
  });
  return changed ? next : null;
}

/**
 * Is a reactor-made session done? Its decision's slot no longer asks
 * (answered, or retired) AND no OTHER slot is still outstanding — anything
 * else added there keeps it open. Pure.
 */
export function decisionSessionSettled(
  outputs: ExpectedOutput[],
  decisionId: string
): boolean {
  return !outputs.some((o) =>
    o?.decisionId === decisionId
      ? isOpenDecisionAsk(o, decisionId)
      : isDeliverableOutstanding(o)
  );
}

// ─── Effects ────────────────────────────────────────────────────────────────

async function loadDecision(id: string): Promise<DecisionRow | null> {
  const [row] = await db
    .select({
      id: entities.id,
      userId: entities.userId,
      workspaceId: entities.workspaceId,
      title: entities.title,
      properties: entities.properties,
      type: entities.type,
      createdByKind: entities.createdByKind,
      agentUserId: entities.agentUserId,
      createdAt: entities.createdAt,
      deletedAt: entities.deletedAt,
    })
    .from(entities)
    .where(eq(entities.id, id))
    .limit(1);
  if (!row || row.deletedAt || row.type !== DECISION_PROFILE_SLUG) return null;
  return {
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId ?? null,
    title: row.title ?? null,
    properties:
      row.properties && typeof row.properties === "object"
        ? (row.properties as Record<string, unknown>)
        : {},
    createdByKind: row.createdByKind ?? null,
    agentUserId: row.agentUserId ?? null,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
  };
}

/** The owner's OPEN sessions carrying a slot for this decision. */
async function sessionsCarrying(decision: DecisionRow) {
  return db
    .select({
      id: focusSessions.id,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, decision.userId),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
        drizzleSql`${focusSessions.expectedOutputs} @> ${JSON.stringify([
          { decisionId: decision.id },
        ])}::jsonb`
      )
    );
}

async function openHome(
  decision: DecisionRow,
  candidates: Array<string | null | undefined>
): Promise<string | null> {
  for (const id of candidates) {
    if (!id || typeof id !== "string") continue;
    const [row] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, id),
          eq(focusSessions.userId, decision.userId),
          inArray(focusSessions.status, [...OPEN_SESSION_STATUSES])
        )
      )
      .limit(1);
    if (row) return row.id;
  }
  return null;
}

/**
 * Ensure ONE owed slot asks this proposed decision. Returns the session id,
 * or null when nothing is asked: a decision with no real alternatives
 * ({@link askForDecision}) is accepted or rejected on itself.
 */
export async function ensureDecisionAsk(
  decision: DecisionRow,
  writingSessionId: string | null | undefined
): Promise<{ sessionId: string; created: boolean } | null> {
  const words = await citedWordsOfDecision(decision);
  const cited = words
    ? citedConfirm(decisionTitle(decision), decision.properties.summary, words)
    : null;
  const ask =
    cited?.ask ?? askForDecision(decision.properties, decisionTitle(decision));
  if (!ask) return null;
  const carrying = await sessionsCarrying(decision);
  for (const s of carrying) {
    const outs = Array.isArray(s.expectedOutputs)
      ? (s.expectedOutputs as ExpectedOutput[])
      : [];
    if (outs.some((o) => isOpenDecisionAsk(o, decision.id))) {
      return { sessionId: s.id, created: false };
    }
  }

  let homeId = await openHome(decision, [
    typeof decision.properties.sourceSessionId === "string"
      ? decision.properties.sourceSessionId
      : null,
    writingSessionId,
  ]);
  if (!homeId) {
    const { createFocusSession } =
      await import("../focus-sessions/create-session.js");
    const title = clip(decisionTitle(decision), SESSION_TITLE_MAX);
    const projectId =
      typeof decision.properties.projectId === "string"
        ? decision.properties.projectId
        : null;
    const res = await createFocusSession({
      userId: decision.userId,
      workspaceId: decision.workspaceId,
      ...(projectId ? { projectId } : {}),
      // The session is ABOUT this decision: its subject, so its work type is
      // the decision's kind (not only a `decisionAskFor` metadata marker).
      subjectEntityId: decision.id,
      title,
      goal: "Accept or reject this proposed decision.",
    });
    if (res.status !== "created" && res.status !== "deduped") {
      logger.error(
        { decisionId: decision.id, status: res.status },
        "proposed decision: the home session could not be created — nobody was asked"
      );
      return null;
    }
    homeId = res.session.id;
    // Mark it as ours ONLY when this call created it: a deduped twin may be a
    // session someone else opened, and this marker licenses closing it.
    if (res.status === "created") {
      try {
        await db
          .update(focusSessions)
          .set({
            metadata: mergeSessionMetadata({
              [DECISION_ASK_SESSION_KEY]: decision.id,
            }),
          })
          .where(eq(focusSessions.id, homeId));
      } catch (err) {
        logger.error(
          { err, decisionId: decision.id, sessionId: homeId },
          "proposed decision: marking the Decide session FAILED — it will not auto-close once decided"
        );
      }
    }
  }

  let wrote = false;
  // The ask AS POSED (`focus_session.slot_asked`), owed in the write's own
  // transaction (durable events E2) and delivered after it.
  let askedOwed: OwedEvent[] = [];
  let needsYou: OwedEvent | null = null;
  const { dispatchNeedsYou, oweSessionNeedsYou } =
    await import("../focus-sessions/needs-you-raised.js");
  await updateExpectedOutputsLocked(
    homeId,
    (current) => {
      // Re-checked under the lock: a concurrent emit may have just added it.
      if (current.some((o) => isOpenDecisionAsk(o, decision.id))) return null;
      const taken = new Set(
        current.map((o) => normalizeExpectedLabel(o?.label) ?? "")
      );
      // A slot that already carries this decision (answered, retired) is
      // re-asked IN PLACE rather than duplicated.
      const prior = current.findIndex((o) => o?.decisionId === decision.id);
      const fresh = decisionSlot(decision, taken, ask, new Date(), cited?.why);
      const asked =
        prior >= 0
          ? current.map((o, i) => {
              if (i !== prior) return o;
              const {
                retiredAt: _r,
                retiredReason: _rr,
                answerPickedUpAt: _p,
                ...rest
              } = o;
              const history = [
                ...(rest.answerHistory ?? []),
                ...(rest.answer ? [rest.answer] : []),
              ];
              const { answer: _a, ...kept } = rest;
              return {
                ...kept,
                ...(history.length
                  ? { answerHistory: history.slice(-10) }
                  : {}),
                owner: "human" as const,
                blockedReason: "decision" as const,
                why: fresh.why,
                ask: fresh.ask,
                owedSince: fresh.owedSince,
              };
            })
          : [...current, fresh];
      const after = fileAskList(current, asked, {
        door: "decision_reactor",
        provenance: {
          askedBy: decision.agentUserId,
          askCause: decisionAskCause(decision),
        },
      });
      wrote = true;
      return after;
    },
    {
      owe: async (tx, slots) => {
        askedOwed = await oweSlotsAsked(tx, {
          userId: decision.userId,
          sessionId: homeId,
          before: slots.before,
          after: slots.after,
          agentUserId: decision.agentUserId,
        });
        needsYou = await oweSessionNeedsYou(tx, {
          sessionId: homeId,
          // An agent proposing a decision is handing the person a question;
          // the person filing their own open decision is not news.
          byAgent: decision.createdByKind === "ai_agent",
          reason: { kind: "slots", ...slots },
        });
      },
    }
  );
  if (wrote) {
    await dispatchOwed(askedOwed);
    await dispatchNeedsYou(needsYou);
  }
  return { sessionId: homeId, created: wrote };
}

/** The decision was resolved elsewhere: retire every slot still asking it. */
export async function resolveDecisionAsks(
  decision: DecisionRow
): Promise<number> {
  let retired = 0;
  for (const s of await sessionsCarrying(decision)) {
    const ok = await updateExpectedOutputsLocked(s.id, (current) =>
      retireResolvedDecisionAsks(current, decision.id)
    );
    if (ok) retired += 1;
  }
  return retired;
}

/**
 * Close every OPEN session this reactor created for the decision, once
 * settled ({@link decisionSessionSettled}). Through the one close door, as
 * the person (no agent principal ⇒ never a proposal). Returns how many closed.
 */
export async function closeSettledDecisionSessions(
  decision: DecisionRow,
  opts: { summary?: string } = {}
): Promise<number> {
  const rows = await db
    .select({
      id: focusSessions.id,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.userId, decision.userId),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
        drizzleSql`${focusSessions.metadata} ->> ${DECISION_ASK_SESSION_KEY} = ${decision.id}`
      )
    );
  if (rows.length === 0) return 0;
  const { completeFocusSession } =
    await import("../focus-sessions/complete-session.js");
  const status = decision.properties.decisionStatus;
  let closed = 0;
  for (const row of rows) {
    const outs = Array.isArray(row.expectedOutputs)
      ? (row.expectedOutputs as ExpectedOutput[])
      : [];
    if (!decisionSessionSettled(outs, decision.id)) continue;
    const res = await completeFocusSession({
      sessionId: row.id,
      userId: decision.userId,
      ...(opts.summary
        ? { summary: opts.summary }
        : typeof status === "string" && status
          ? { summary: resolveStatusLabel(status) }
          : {}),
    });
    if (res) closed += 1;
  }
  return closed;
}

export const decisionAskReactor: Reactor = {
  id: "decision-ask",
  match: (payload) =>
    payload.subjectType === "entity" &&
    (payload.action === "create" ||
      (payload.action === "update" &&
        !isDualEmittedStatusUpdate(payload.data)) ||
      // The decision's OWN status move — not a role's on the same entity.
      (payload.action === "transition" &&
        payload.data?.lifecycleProfile === DECISION_PROFILE_SLUG)) &&
    // Cheap filter when the door named the kind; a door that did not is
    // checked on the row.
    (payload.data?.profileSlug === undefined ||
      payload.data?.profileSlug === DECISION_PROFILE_SLUG),
  async handler(payload) {
    try {
      const decision = await loadDecision(payload.subjectId);
      if (!decision) return;
      // Who set its default (the timeout arm, P5): the pod's own fact, read
      // off this write's `events` row.
      if (
        payload.action === "create" ||
        payload.data?.["changed.defaultOption"] === true
      ) {
        await stampDefaultOptionAuthor(decision.id, payload.eventId);
      }
      if (decision.properties.decisionStatus === "proposed") {
        if (entersProposed(payload) && decisionHasAgentAuthor(decision)) {
          await ensureDecisionAsk(decision, payload.sessionId ?? null);
        }
      } else {
        await resolveDecisionAsks(decision);
        await closeSettledDecisionSessions(decision);
      }
    } catch (err) {
      logger.error(
        { err, entityId: payload.subjectId, action: payload.action },
        "decision-ask reactor FAILED — a proposed decision may not have been asked, or a resolved one may still be asked"
      );
    }
  },
};

let registered = false;

/** Register the reactor. Called once at API boot (`apps/api/src/index.ts`). */
export function registerDecisionAskReactor(): void {
  if (registered) return;
  registered = true;
  registerReactor(decisionAskReactor);
  logger.info("Registered decision-ask reactor");
}

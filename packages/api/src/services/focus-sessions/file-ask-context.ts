/**
 * THE ONE READ behind the checks before filing (plan b4e8769a §11.4, A4):
 * what a writer hands `fileAskList` as its `context`, read ONCE per write,
 * batched, before the writer's lock (lead, review of #1917). The step itself
 * never queries.
 *
 * Read only for the slots that could be questions (owned by the person, with
 * an ask), and only what their checks need:
 *   - the session's stored run params, when one is a param question (1b);
 *   - the `decisionStatus` of each entity a confirm's `ref` names (1c);
 *   - the properties of each entity a form's `ref` names (2);
 *   - the owner's questions under the subject keys the write names, in
 *     their sessions touched in the last 30 days (1a, 4);
 *   - the owner's open asks for the same connection or act, in their other
 *     sessions (1d);
 *   - the lives the door vetted and stamps after the step (3);
 *   - the pod's facts that force a commitment (a pending gate, a pending
 *     human-only move): a commitment is never answered, parked or folded
 *     (review of #2014, F5);
 *   - this agent's asks today, for the fold's day cap (A5).
 *
 * OWNER-FLOORED: only the owner's own entities are read (`entities.user_id`).
 * Anything else is simply absent, and a check with nothing to read files the
 * question as asked: a narrower read costs at most one extra question, never
 * a wrong answer.
 */

import {
  db,
  entities,
  focusSessions,
  and,
  eq,
  desc,
  gte,
  inArray,
  notInArray,
  or,
  drizzleSql,
  getAskingApiKeyId,
} from "@synap/database";
import { accessRefusals, accessRequests } from "@synap/database/schema";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  askCauseKeyOf,
  askNotAskedAgainRoomLine,
  askNotAskedOnFileRoomLine,
} from "@synap-core/types/ask";
import { isUuid } from "@synap-core/types/property-render";
import {
  fileRequestForPermissionQuestions,
  type RefusedRequest,
} from "../access-requests/question-permission.js";
import {
  ASK_OPEN_PER_SESSION_CAP,
  ASK_PER_AGENT_PER_DAY_CAP,
  type AskCost,
} from "@synap-core/types/ask/envelope";
import { questionCountsOf } from "./question-counts.js";
import { readEvents } from "@synap/database/read-events";
import { FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE } from "./lifecycle-events.js";
import { deriveSlotKeys } from "@synap-core/types/units";
import { posedBy } from "./slot-asked-event.js";
import { createLogger } from "@synap-core/core";
import {
  isCommitmentSlot,
  NO_POD_STAKES_FACTS,
  readPodStakesFacts,
} from "./ask-stakes.js";
import { isFoldedHidden, isSetAside } from "@synap-core/types/needs-you";
import { isOwedSlot } from "./owed-outputs.js";
import { TERMINAL_SESSION_STATUSES } from "./session-statuses.js";
import {
  SAME_SUBJECT_WINDOW_DAYS,
  type FieldOnFile,
  type FileAskContext,
  type NotAskedQuestion,
  type SubjectQuestion,
} from "./file-ask-list.js";

/** At most this many sessions are read for the subject checks (1a, 4). */
const SUBJECT_SESSIONS_MAX = 200;

/** The session's stored run params (`metadata.params`). */
const RUN_PARAMS_KEY = "params";

const refIdOf = (slot: ExpectedOutput): string | null =>
  slot.ref && "id" in slot.ref && typeof slot.ref.id === "string"
    ? slot.ref.id
    : null;

export async function readFileAskContext(input: {
  /** The session's owner: the floor of every read. */
  userId: string;
  /** The session the slots are filed on, when it exists already. */
  sessionId?: string | null;
  /** The slots the write may pose. */
  slots: readonly (ExpectedOutput | null | undefined)[];
  /** The asking agent: its asks today are read for the fold's day cap (A5). */
  agentUserId?: string | null;
  /**
   * The session's stored slots, when the caller holds them: only a slot the
   * write newly POSES is read for (an echo of a stored question reads
   * nothing).
   */
  stored?: readonly ExpectedOutput[];
  /**
   * The question lives the door vetted and stamps after the step
   * (`askLife`): check 3 reads the ones still waiting (no receipt).
   */
  lives?: ReadonlyArray<{
    label: string;
    resolvesWhen: { moves: string };
    resolvedBy?: unknown;
  }>;
  now?: Date;
}): Promise<FileAskContext> {
  const posedNow = input.stored
    ? posedBy(
        input.stored,
        input.slots.filter((s): s is ExpectedOutput => !!s)
      )
    : null;
  const asks = input.slots.filter(
    (s): s is ExpectedOutput =>
      !!s &&
      s.owner === "human" &&
      (s.ask != null || "paramName" in s) &&
      (posedNow === null || posedNow(s))
  );
  const openAccessRequestId = await readOpenAccessRequestFor(
    input.sessionId,
    input.slots.filter(
      (s): s is ExpectedOutput => !!s && (posedNow === null || posedNow(s))
    )
  );
  const waiting = (input.lives ?? []).filter((l) => !l.resolvedBy);
  const context: FileAskContext = {
    now: input.now ?? new Date(),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(openAccessRequestId ? { openAccessRequestId } : {}),
    ...(waiting.length > 0
      ? {
          resolvesWhenByLabel: new Map(
            waiting.map((l) => [
              l.label.trim().toLowerCase(),
              { moves: l.resolvesWhen.moves },
            ])
          ),
        }
      : {}),
  };
  if (asks.length === 0) return context;

  const openAsks = await readOpenAsks({ ...input, slots: asks });
  if (openAsks.length > 0) context.openAsks = openAsks;

  Object.assign(
    context,
    await readFoldContext({
      sessionId: input.sessionId,
      agentUserId: input.agentUserId,
      slots: asks,
      now: context.now!,
    })
  );

  const keys = [
    ...new Set(
      asks
        .map((s) => s.subjectKey)
        .filter((k): k is string => typeof k === "string" && k.length > 0)
    ),
  ];
  if (keys.length > 0) {
    const since = new Date(
      context.now!.getTime() - SAME_SUBJECT_WINDOW_DAYS * 86_400_000
    );
    // SESSION-KIND-LENS-EXEMPT: reads the owner's stored questions (id + expectedOutputs) for the checks before filing; no session row reaches a consumer.
    const rows = await db
      .select({ id: focusSessions.id, outputs: focusSessions.expectedOutputs })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, input.userId),
          gte(focusSessions.updatedAt, since),
          or(
            ...keys.map(
              (k) =>
                drizzleSql`${focusSessions.expectedOutputs} @> ${JSON.stringify([{ subjectKey: k }])}::jsonb`
            )
          )
        )
      )
      // The newest first: the cap keeps the most recent answers.
      .orderBy(desc(focusSessions.updatedAt))
      .limit(SUBJECT_SESSIONS_MAX);
    const wanted = new Set(keys);
    const found: SubjectQuestion[] = [];
    for (const row of rows) {
      const outputs = Array.isArray(row.outputs)
        ? (row.outputs as ExpectedOutput[])
        : [];
      const slotKeys = deriveSlotKeys(outputs);
      outputs.forEach((slot, i) => {
        if (slot?.subjectKey && wanted.has(slot.subjectKey) && slotKeys[i]) {
          found.push({ sessionId: row.id, key: slotKeys[i]!, slot });
        }
      });
    }
    context.subjectQuestions = found;
  }

  const wantsParams = asks.some(
    (s) => typeof (s as { paramName?: unknown }).paramName === "string"
  );
  if (wantsParams && input.sessionId) {
    const [row] = await db
      .select({ metadata: focusSessions.metadata })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, input.sessionId),
          eq(focusSessions.userId, input.userId)
        )
      )
      .limit(1);
    const params = (row?.metadata as Record<string, unknown> | null)?.[
      RUN_PARAMS_KEY
    ];
    if (params && typeof params === "object" && !Array.isArray(params)) {
      context.sessionParams = params as Record<string, unknown>;
    }
  }

  const ids = [
    ...new Set(
      asks
        .filter((s) => s.ask?.mode === "confirm" || s.ask?.mode === "form")
        .map(refIdOf)
        .filter((id): id is string => !!id && isUuid(id))
    ),
  ];
  if (ids.length > 0) {
    const rows = await db
      .select({
        id: entities.id,
        properties: entities.properties,
        createdByKind: entities.createdByKind,
        agentUserId: entities.agentUserId,
      })
      .from(entities)
      .where(and(inArray(entities.id, ids), eq(entities.userId, input.userId)));
    const byAgent = new Set<string>();
    const statuses = new Map<string, string>();
    const props = new Map<string, Readonly<Record<string, unknown>>>();
    for (const row of rows) {
      const p = (row.properties ?? {}) as Record<string, unknown>;
      props.set(row.id, p);
      if (row.createdByKind === "ai_agent" || row.agentUserId) {
        byAgent.add(row.id);
      }
      if (typeof p.decisionStatus === "string") {
        statuses.set(row.id, p.decisionStatus);
      }
    }
    context.decisionStatuses = statuses;
    context.entityProperties = props;
    context.entityWrittenByAgent = byAgent;
  }
  return context;
}

const logger = createLogger({ module: "file-ask-context" });

/**
 * The asking key's ONE open access request, when it already asks what THIS
 * session was refused: read only when a slot this write poses is handed to
 * the person on a missing `permission` (check 0 folds it into the request).
 * The request counts only when this session carries a refusal of this key
 * (`access_refusals.last_session_id`, 0484) whose permissions overlap the
 * request's: a `permission` ask about anything else (a governance rule, a
 * permission nothing refused here) stays a card unless it NAMES its permission
 * and the key lacks it (`fileRequestForPermissionQuestions`: the pod files
 * the request itself, then the question joins it). A question that names a
 * permission never joins a request that does not ask it. The key is the request's
 * own, or the one bounding a delegated turn (`getAskingApiKeyId`): a session
 * login reads nothing. A failed read
 * files the question as asked (logged), never stops the write.
 */
export async function readOpenAccessRequestFor(
  sessionId: string | null | undefined,
  slots: readonly ExpectedOutput[]
): Promise<string | undefined> {
  if (
    !slots.some((s) => s.owner === "human" && s.blockedReason === "permission")
  )
    return undefined;
  const keyId = getAskingApiKeyId();
  if (!keyId) return undefined;
  const refused = sessionId
    ? await readRefusedRequest(sessionId, keyId)
    : undefined;
  return fileRequestForPermissionQuestions(slots, refused);
}

async function readRefusedRequest(
  sessionId: string,
  keyId: string
): Promise<RefusedRequest | undefined> {
  try {
    const [open] = await db
      .select({
        id: accessRequests.id,
        permissions: accessRequests.permissions,
      })
      .from(accessRequests)
      .innerJoin(
        accessRefusals,
        and(
          eq(accessRefusals.apiKeyId, accessRequests.apiKeyId),
          eq(accessRefusals.lastSessionId, sessionId),
          drizzleSql`${accessRefusals.permissions} && ${accessRequests.permissions}`
        )
      )
      .where(
        and(
          eq(accessRequests.apiKeyId, keyId),
          eq(accessRequests.status, "open")
        )
      )
      .limit(1);
    return open;
  } catch (err) {
    logger.warn(
      { err },
      "open access request not read (the permission question is filed as asked)"
    );
    return undefined;
  }
}

/**
 * The person's open asks that have a cause, in their OTHER live sessions,
 * oldest first (check 1d); read only when a posed slot has one. Only an ask
 * they see as a card counts: not parked, folded, set aside or answered. A
 * failed read files the question as asked (logged).
 */
async function readOpenAsks(input: {
  userId: string;
  sessionId?: string | null;
  slots: readonly ExpectedOutput[];
  now?: Date;
}): Promise<SubjectQuestion[]> {
  const causes = new Set(input.slots.map(askCauseKeyOf).filter(Boolean));
  if (causes.size === 0) return [];
  const modes = new Set(
    input.slots.filter(askCauseKeyOf).map((s) => s.ask!.mode)
  );
  const now = input.now ?? new Date();
  try {
    // SESSION-KIND-LENS-EXEMPT: reads the owner's stored questions (id + expectedOutputs) for the checks before filing; no session row reaches a consumer.
    const rows = await db
      .select({ id: focusSessions.id, outputs: focusSessions.expectedOutputs })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, input.userId),
          notInArray(focusSessions.status, [...TERMINAL_SESSION_STATUSES]),
          or(
            ...[...modes].map(
              (mode) =>
                drizzleSql`${focusSessions.expectedOutputs} @> ${JSON.stringify([{ ask: { mode } }])}::jsonb`
            )
          )
        )
      )
      .orderBy(desc(focusSessions.updatedAt))
      .limit(SUBJECT_SESSIONS_MAX);
    return rows
      .filter((row) => row.id !== input.sessionId)
      .flatMap((row) => {
        const outputs = (row.outputs ?? []) as ExpectedOutput[];
        const keys = deriveSlotKeys(outputs);
        return outputs.flatMap((slot, i) =>
          slot &&
          keys[i] &&
          causes.has(askCauseKeyOf(slot)) &&
          isOwedSlot(slot, outputs) &&
          !slot.answer &&
          !slot.parkedAt &&
          !isSetAside(slot.laterUntil, now) &&
          !isFoldedHidden(slot, outputs as never) &&
          !isCommitmentSlot(slot)
            ? [{ sessionId: row.id, key: keys[i]!, slot }]
            : []
        );
      })
      .sort((a, b) =>
        String(a.slot.owedSince ?? "").localeCompare(
          String(b.slot.owedSince ?? "")
        )
      );
  } catch (err) {
    logger.warn({ err }, "open asks not read (the question is filed as asked)");
    return [];
  }
}

/**
 * What the fold and the stakes rule read for a write that poses `slots`
 * (F5, F6): the pod's facts that force a commitment, and this agent's asks
 * today (UTC) for the fold's day cap. Shared by every door that files a
 * question, the block door included, so the day cap holds there too.
 */
async function readFoldContext(input: {
  sessionId?: string | null;
  agentUserId?: string | null;
  slots: readonly ExpectedOutput[];
  now: Date;
}): Promise<Pick<FileAskContext, "podFacts" | "askedTodayByAgent">> {
  const [podFacts, today] = await Promise.all([
    // A failed read never stops a filing: no pod facts, only what the slot
    // itself shows (its ask, a gate cause) raises its stakes, as the day cap
    // below falls back to none (review of #2027, item 5).
    readPodStakesFacts(input.sessionId, input.slots).catch((err: unknown) => {
      logger.warn({ err }, "pod stakes facts not read (the slot's own stakes)");
      return NO_POD_STAKES_FACTS;
    }),
    input.agentUserId
      ? askedTodayBy(input.agentUserId, input.now)
      : Promise.resolve(null),
  ]);
  return { podFacts, ...(today !== null ? { askedTodayByAgent: today } : {}) };
}

/**
 * THE BLOCK DOOR's read (`blockExpectedOutput`), before its lock: the
 * checks that need no read of the session's other questions (check 3 parks,
 * the fold), with the effective stakes (F5) and the day cap (F6).
 */
export async function readBlockAskContext(input: {
  userId: string;
  sessionId: string;
  agentUserId?: string | null;
  slot: ExpectedOutput;
  now?: Date;
}): Promise<FileAskContext> {
  const now = input.now ?? new Date();
  const openAccessRequestId = await readOpenAccessRequestFor(input.sessionId, [
    input.slot,
  ]);
  const openAsks = await readOpenAsks({ ...input, slots: [input.slot], now });
  return {
    now,
    ...(openAsks.length > 0 ? { openAsks } : {}),
    ...(openAccessRequestId ? { openAccessRequestId } : {}),
    ...(await readFoldContext({
      sessionId: input.sessionId,
      agentUserId: input.agentUserId,
      slots: [input.slot],
      now,
    })),
  };
}

/**
 * The room line of each question NOT asked again (A4 check 1a, lead
 * decision 14 Dec): "Not asked again: … You answered this on <date>:
 * <answer>". Auditable by the person, who can answer anew. After the write;
 * a failed line is logged, never fails the write (the question is filed).
 */
export async function tellRoomNotAskedAgain(input: {
  session: { id: string; userId: string; channelId: string | null };
  notAsked: readonly NotAskedQuestion[];
  context: FileAskContext | undefined;
  /** Check 2's questions skipped whole: every field already on file. */
  onFile?: ReadonlyArray<{ label: string; fields: readonly FieldOnFile[] }>;
}): Promise<void> {
  const again = input.notAsked.filter((q) => q.from === "same_subject");
  const onFile = input.onFile ?? [];
  if ((again.length === 0 && onFile.length === 0) || !input.session.channelId)
    return;
  try {
    const { ownerWords } = await import("./close-ask.js");
    const words = await ownerWords(input.session.userId);
    const { roomLine } = await import("../playbooks/stage-child.js");
    for (const q of again) {
      const source = input.context?.subjectQuestions?.find(
        (s) => `answer:${s.sessionId}/${s.key}` === q.ref
      );
      const answer = source?.slot.answer;
      if (!answer?.text || !answer.answeredAt) continue;
      await roomLine(
        input.session,
        askNotAskedAgainRoomLine(q.label, answer.text, answer.answeredAt, {
          locale: words.locale,
          timeZone: words.timeZone,
        }),
        `ask-not-asked-again:${input.session.id}:${q.label}:${q.ref}`
      );
    }
    for (const f of onFile) {
      await roomLine(
        input.session,
        askNotAskedOnFileRoomLine(
          f.label,
          f.fields.map((x) => ({
            label: x.label,
            value:
              typeof x.value === "string" ? x.value : JSON.stringify(x.value),
            byAgent: x.writtenBy === "agent",
          })),
          { locale: words.locale }
        ),
        `ask-not-asked-on-file:${input.session.id}:${f.label}`
      );
    }
  } catch (err) {
    logger.warn(
      { err, sessionId: input.session.id },
      "not-asked-again room line failed (the question was not asked)"
    );
  }
}

/**
 * WHAT ASKING COSTS (A5 friction, §11.4): said back to the agent on every
 * write that poses a question. `openInSession` is read off the list the
 * write stored; `askedTodayByAgent` from the durable record of posed asks
 * (`focus_session.slot_asked.completed`, today in UTC), this write's own
 * included: the write OWES its asks in its transaction (`oweSlotsAsked`) and
 * delivers them before this reads (`dispatchOwed`), and `owedAskIds` names
 * them, so one whose delivery is still owed (left for the sweeper) is
 * counted all the same. A failed read is said as unknown (null), never as
 * zero.
 *
 * ONE COUNT PER ASKING WRITE (F6): a door that already read this agent's
 * asks today before its write (the fold's day cap, `askedTodayBefore`)
 * passes it, and the cost is that count plus this write's own asks, with no
 * second read of `events`.
 */
export async function readAskCost(input: {
  agentUserId: string;
  outputs: readonly ExpectedOutput[];
  /**
   * The ids of the NEW questions THIS write owed (`newQuestionIds`: a
   * re-pose of an open question is not one).
   */
  owedAskIds?: readonly string[];
  /** This agent's asks today as read BEFORE this write, when the door read it. */
  askedTodayBefore?: number;
  now?: Date;
}): Promise<AskCost | null> {
  try {
    const asked =
      input.askedTodayBefore !== undefined
        ? input.askedTodayBefore + new Set(input.owedAskIds ?? []).size
        : await countAskedToday(
            input.agentUserId,
            input.now ?? new Date(),
            input.owedAskIds ?? []
          );
    return {
      openInSession: questionCountsOf(input.outputs).open,
      openPerSessionCap: ASK_OPEN_PER_SESSION_CAP,
      askedTodayByAgent: asked,
      perAgentPerDayCap: ASK_PER_AGENT_PER_DAY_CAP,
    };
  } catch (err) {
    logger.warn({ err }, "ask cost not read (the question is filed)");
    return null;
  }
}

/** The line for a cost over a soft cap, or null under both. Pure. */
export function askCostWarning(cost: AskCost): string | null {
  const over: string[] = [];
  if (cost.openInSession > cost.openPerSessionCap)
    over.push(
      `${cost.openInSession} questions are open in this session (soft cap ${cost.openPerSessionCap})`
    );
  if (cost.askedTodayByAgent > cost.perAgentPerDayCap)
    over.push(
      `you asked ${cost.askedTodayByAgent} questions today (soft cap ${cost.perAgentPerDayCap})`
    );
  if (over.length === 0) return null;
  return `Asking costs the person: ${over.join("; ")}. Fold what you can into one question, answer what the pod already knows, and ask only what blocks you.`;
}

/** The asks this agent posed today (UTC), from their durable record; null when unread. */
async function askedTodayBy(
  agentUserId: string,
  now: Date
): Promise<number | null> {
  try {
    return await countAskedToday(agentUserId, now, []);
  } catch (err) {
    logger.warn({ err }, "asks today not read (no day cap for this write)");
    return null;
  }
}

/**
 * The `slot_asked` rows of `events` this agent posed today (UTC), re-poses
 * left out (`repose`, `slot-asked-event.ts`), plus every
 * fact of `owed` (this write's own, `OwedEvent.id` = its `events` row id)
 * not delivered yet: owed in the write's transaction, its row appears only
 * when `dispatchOwed` delivers it, which a failure leaves to the sweeper.
 * Throws what the read throws.
 */
async function countAskedToday(
  agentUserId: string,
  now: Date,
  owed: readonly string[]
): Promise<number> {
  const dayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const owedIds = [...new Set(owed)];
  const [row] = await readEvents(
    { types: [FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE], since: dayStart },
    (ev) =>
      db
        .select({
          n: drizzleSql<number>`count(*)::int`,
          delivered:
            owedIds.length > 0
              ? drizzleSql<number>`(count(*) filter (where ${inArray(ev.c.id, owedIds)}))::int`
              : drizzleSql<number>`0`,
        })
        .from(ev.from)
        .where(
          and(
            ev.where,
            drizzleSql`${ev.c.data} ->> 'askedByAgentUserId' = ${agentUserId}`,
            // A re-pose (new words on a question already open) is not a question.
            drizzleSql`${ev.c.data} ->> 'repose' IS DISTINCT FROM 'true'`
          )
        )
  );
  return Number(row?.n ?? 0) + owedIds.length - Number(row?.delivered ?? 0);
}

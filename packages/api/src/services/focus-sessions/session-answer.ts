/**
 * THE ANSWER LOOP — the return half of "agents talk in the session room"
 * (founder-validated 2026-09-25; research brief M3 + M5).
 *
 * An agent asks in the room (`post_message kind:'question'`, optionally naming
 * the owed slot with `slotLabel`) or hands a slot to the person
 * (`block_output`). The person answers from the phone or the browser, in one of
 * two places, and BOTH land here so they cannot diverge:
 *
 *   - `recordOwnerRoomReply` — the session OWNER's plain reply in the room
 *     (tRPC `channels.sendMessage`, Hub `POST /threads/:id/messages` without an
 *     agent key);
 *   - `answerSessionSlot` — the direct door (tRPC `focusSessions.answerOutput`,
 *     Hub `POST /focus-sessions/:id/outputs/answer`), which also posts the
 *     answer into the room so the conversation stays whole.
 *
 * Each one: resolves the question it answers, records the answer on the slot
 * (`answerExpectedOutput` — the ONE slot write + the ONE event), and wakes the
 * agent that asked when the pod can run it.
 *
 * ── WHICH QUESTION A REPLY ANSWERS (the linkage, and its limit) ─────────────
 * No client sends a reply-to today (`channelSendMessageInputSchema` carries
 * only `anchor`; `messages.parentId` is message BRANCHING, not reply). So the
 * rule is: the owner's next message in the room answers the NEWEST OPEN agent
 * question there. "Open" is a server-owned marker (`metadata.roomPost.answer`).
 * Each question is answered exactly once and each reply answers at most one,
 * even under concurrent sends: a reply that answers a slot is guarded by the
 * slot's lock (and refused when the question was revised since the card's
 * `askVersion`); any other claims the card atomically
 * (`UPDATE … WHERE NOT (… ? 'answer')`). Limit, stated: with two open questions a plain reply
 * answers the newer one (chat semantics — you reply to what is last); a future
 * reply-to on the send input would make it exact, and `findOpenQuestion` is
 * the one place to teach it.
 *
 * ── WHOSE REPLY COUNTS (v1) ────────────────────────────────────────────────
 * ONLY the session owner's. A second human in the room must not resolve the
 * owner's slot nor spend the owner's agent turn: whose principal a co-member's
 * reply speaks for is an OPEN founder decision (AI principal). Until it is
 * decided, a non-owner reply is an ordinary room message and nothing more.
 *
 * ── WHO IS WOKEN ────────────────────────────────────────────────────────────
 * The agent that ASKED (the question's author), through the ONE turn door
 * `triggerAutoRespond` with its agent type named (session rooms are GROUP
 * rooms, which wake only a named agent). With no question to go on (the direct
 * door on a slot nobody asked about in the room) it falls back to the slot's
 * `delegatedTo`, then the first pod-run agent staffed on the session.
 * An agent the pod cannot run — Claude Code, claude.ai, Raycast, any agent
 * that holds its own door key — is NOT woken: an IS turn under its name would
 * be an impersonation. It reads the answer on its next turn instead
 * (continuation packet `aiCanDo[].answer`, the `answered` nudge, or the poll
 * door `GET /focus-sessions/:id/answers`).
 *
 * ── A FREE MESSAGE (founder, 9 Nov 2026) ────────────────────────────────────
 * The owner's message with NO open question wakes the session's agent too
 * (`wakeOnFreeMessage`), while the session is `active`: the first staffed
 * agent the pod can reach gets ONE turn (pod-run) or its binding's `send`
 * (dispatch); an agent on a computer reads it as the `owner_message` change it
 * already got. A burst is one turn: at most one wake per session per
 * `FREE_MESSAGE_WAKE_WINDOW_MS`; the woken turn reads the room, so the later
 * messages of the window reach it. Each woken turn costs credits.
 *
 * Side-effect helpers never throw into the caller's send: a failure here is
 * logged and the message the person sent still stands.
 */

import { randomUUID } from "crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { findSlotIndex, slotKeyAt, slotRefAt } from "./slot-keys.js";
import { askRevised } from "./ask-version.js";
import {
  db,
  messages,
  users,
  focusSessions,
  getRequestGrant,
  and,
  eq,
  desc,
  drizzleSql,
  playbookRuns,
  liveRunStatusWhere,
  isNull,
  MessageAuthorType,
  gte,
  lte,
  openRoomQuestionConditions as sharedOpenRoomQuestionConditions,
} from "@synap/database";
import type { SQL } from "@synap/database";
import { createLogger } from "@synap-core/core";
import type {
  ExpectedOutput,
  SlotAnswer,
  SlotAnswerProvenance,
  SlotAnswerValue,
  SlotAsk,
  SlotAskSnapshot,
  SlotPendingRelay,
} from "@synap/playbooks";
import {
  ASK_COPY,
  ASK_LIMITS,
  AskAnswerValueSchema,
  RELAY_SURFACE_MAX_CHARS,
  askCardSlotOf,
  askCardView,
  askFingerprint,
  decisionChoiceLabel,
  decisionTapRoomLine,
  effectiveAskStakes,
  effectiveSlotAsk,
  isDeclinedValue,
  resolveAskResolution,
  summarizeAnswer,
  validateAnswerAgainstAsk,
  ASK_CHANGED_PREFIX,
  ASK_INVALID_PREFIX,
  SLOT_MOVED_ON_PHRASES,
  type Ask,
  type AskAnswerValue,
  type AskAnswerRefusalCode,
  type AskStakes,
  type ProvideSecretGrant,
  type ProvideSecretUses,
  type QuestionClosed,
} from "@synap-core/types/ask";
import { vaultSecretIdOf } from "@synap-core/types/vault";
import { holderOfGrant, parsePlace } from "@synap-core/types/grants";
import {
  ROOM_POST_META_KEY,
  readRoomPostMeta,
  type RoomPostMeta,
} from "../messaging/room-post-kind.js";
import { resolveRoomSession } from "../messaging/room-session.js";
import { holderSessionOf } from "./conversation-holder.js";
import {
  postChannelMessage,
  postedMessageIdFor,
} from "../messaging/post-message.js";
import { findNewestSlotThreadSeed } from "./slot-thread.js";
import { typedYesNo } from "./typed-yes-no.js";
import { triggerAutoRespond } from "../../utils/trigger-auto-respond.js";
import {
  roomPostLacks,
  roomPostPath,
} from "../messaging/room-post-slot-sql.js";
import {
  attestPostKey,
  attestReceiptText,
  projectRoomAsksNow,
} from "./room-projector.js";
import { emitPodMessageChanged } from "../../utils/chat-message-changed.js";
import {
  endRefusedRunOnKeepGoing,
  readRunTurns,
  runTurnForAnswer,
} from "../runs/run-turn-end.js";
import { runWorkerOf } from "../runs/run-holder.js";
import { newestRunOf } from "../runs/newest-run.js";
import { resolveAgentReach } from "../agent-dispatch/agent-binding.js";
import { agentsOperatedBy } from "../agent-presence.js";
import { wakeExternalAgent } from "../agent-dispatch/wake-external-agent.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import { isTerminalSessionStatus } from "./session-statuses.js";
import { MESSAGE_WAKE_META_KEY } from "./session-metadata.js";
import {
  endAnswerWakes,
  recordAnswerReached,
  takeAnswerWakes,
  type AnswerWakeTake,
} from "./session-wake-waits.js";
import {
  attestExpectedOutput,
  criterionMetBy,
  type AttestExpectedOutputResult,
} from "./satisfy-expected-output.js";
import { readCriteria } from "@synap/playbooks";
import { grantWriteDenial } from "../../utils/grant-write-check.js";
import { sessionGrantWorkspaceId } from "../../access/session-counted-spaces.js";
import { dispatchNeedsYou, oweSessionNeedsYou } from "./needs-you-raised.js";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";
import { checkProvideRef } from "./provide-ref.js";
import {
  grantProvidedSecret,
  planProvidedSecretGrant,
  recordProvidedSecretAnswer,
  withdrawProvidedSecretGrant,
  type ProvidedSecretRecord,
} from "./provide-secret-grant.js";
import { paramValueFromAnswer } from "./param-slots.js";
import { criterionVerdictOf } from "./evaluations/record.js";
import {
  answerExpectedOutput,
  selectSlotToAnswer,
  retiredQuestionSaid,
  SLOT_ANSWER_TEXT_MAX,
  type AnswerExpectedOutputResult,
} from "./answer-slot.js";
import {
  stampBlocked,
  stampUnblocked,
  unblockExpectedOutput,
  type BlockExpectedOutputResult,
} from "./block-output.js";
import { updateExpectedOutputsLocked } from "./delegate-output.js";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_RELAY_CORRECT_ACTION,
  FOCUS_SESSION_QUESTION_WITHDRAW_ACTION,
  FOCUS_SESSION_SLOT_HAND_BACK_ACTION,
} from "./lifecycle-events.js";
import { isUuid } from "@synap-core/types/property-render";
import { shortenTitle } from "@synap-core/types/titles";
import { clip } from "../../utils/section-excerpt.js";
import { materializeApprovedDocument } from "../proposals/materialize-approved-document.js";
import { assertRoleMayAnswerSession } from "../../utils/role-interaction.js";
import {
  NO_POD_STAKES_FACTS,
  podForcesCommitment,
  readPodStakesFacts,
  type PodStakesFacts,
  type StakesAsk,
} from "./ask-stakes.js";

const logger = createLogger({ module: "session-answer" });

/**
 * The person's words, WHOLE, as a document of theirs in the session's space
 * (ticket 2771d2bc). Part of the relay's own write, not a separate agent
 * write: the words are the person's answer, and the relay door's stakes rule
 * (a commitment waits for their tap) is what governs it.
 */
async function storeWholeQuote(p: {
  userId: string;
  workspaceId: string | null;
  sessionId: string;
  /** The slot or question it answers, for the title. */
  about: string | null;
  words: string;
}): Promise<string> {
  const { id } = await materializeApprovedDocument({
    documentId: randomUUID(),
    title: shortenTitle(`In their words: ${p.about ?? "an answer"}`),
    type: "markdown",
    content: p.words,
    userId: p.userId,
    workspaceId: p.workspaceId,
    sessionId: p.sessionId,
    sourceProposalId: null,
    // The person's own words: kept as written.
    draftedByAgentUserId: null,
  });
  return id;
}

// ── Questions ────────────────────────────────────────────────────────────────

export interface OpenQuestion {
  id: string;
  content: string;
  /** The agent that asked (`messages.routed_teammate_id`). */
  agentUserId: string | null;
  slotLabel: string | null;
  /**
   * The provider tool call this question is the approval card for (set only
   * by the external-agent status poll). Only a typed confirm of the card's
   * slot settles it — never a reply in words.
   */
  confirmationId: string | null;
  /** The ask version the card shows (`roomPost.askVersion`; absent = 1). */
  askVersion: number;
  /** The session holding its slot, when not the room's (`roomPost.askSessionId`). */
  askSessionId?: string;
  timestamp: Date;
}

/**
 * THE "open agent question" predicate on `messages`, as SQL — ONE definition
 * for every reader (this file, the needs-you union's live-state read). An
 * AI-agent message, not deleted, whose server-owned `roomPost` marker says
 * `question` and carries no `answer` stamp.
 */
export function openRoomQuestionConditions(): SQL[] {
  // ONE rule, shared with the reapers (`@synap/database` open-room-question).
  return sharedOpenRoomQuestionConditions(messages);
}

/**
 * The newest OPEN question in a room whose slot asks a CONFIRM, still owed
 * and unanswered: what the owner's typed yes or no answers ({@link
 * typedYesNo}). `null` when there is none, or when an approval card
 * (`confirmationId`, answered only from the card) is newer than any: a bare
 * "yes" there is never sent past it to an older question.
 */
async function findOpenConfirmQuestion(
  channelId: string,
  roomSessionId: string | null
): Promise<OpenQuestion | null> {
  const rows = await db
    .select({
      id: messages.id,
      content: messages.content,
      metadata: messages.metadata,
      routedTeammateId: messages.routedTeammateId,
      timestamp: messages.timestamp,
    })
    .from(messages)
    .where(
      and(eq(messages.channelId, channelId), ...openRoomQuestionConditions())
    )
    .orderBy(desc(messages.timestamp))
    // Bounded as `findOpenQuestion`'s slot filter.
    .limit(50);
  const slotsOf = new Map<string, ExpectedOutput[]>();
  for (const row of rows) {
    const meta = readRoomPostMeta(row.metadata);
    if (!meta) continue;
    if (meta.confirmationId) return null;
    const sessionId = meta.askSessionId ?? roomSessionId;
    if (!sessionId || !meta.slotLabel) continue;
    let outputs = slotsOf.get(sessionId);
    if (!outputs) {
      const held = await db.query.focusSessions.findFirst({
        where: eq(focusSessions.id, sessionId),
        columns: { expectedOutputs: true },
      });
      outputs = Array.isArray(held?.expectedOutputs)
        ? (held.expectedOutputs as ExpectedOutput[])
        : [];
      slotsOf.set(sessionId, outputs);
    }
    const slot =
      outputs[
        findSlotIndex(outputs, { key: meta.slotKey, label: meta.slotLabel })
      ];
    if (
      slot?.ask?.mode !== "confirm" ||
      slot.answer ||
      slot.retiredAt ||
      slot.owner !== "human"
    ) {
      continue;
    }
    return {
      id: row.id,
      content: row.content,
      agentUserId: row.routedTeammateId ?? null,
      slotLabel: meta.slotLabel,
      confirmationId: null,
      askVersion: meta.askVersion ?? 1,
      ...(meta.askSessionId ? { askSessionId: meta.askSessionId } : {}),
      timestamp: row.timestamp,
    };
  }
  return null;
}

/**
 * The newest OPEN agent question in a room — optionally about one slot.
 * "Open" = a persisted `roomPost.kind === 'question'` with no `answer` stamp.
 */
export async function findOpenQuestion(
  channelId: string,
  /** `slotKey` decides over the label when the post carries one too. */
  opts: { slotLabel?: string; slotKey?: string } = {}
): Promise<OpenQuestion | null> {
  const rows = await db
    .select({
      id: messages.id,
      content: messages.content,
      metadata: messages.metadata,
      routedTeammateId: messages.routedTeammateId,
      timestamp: messages.timestamp,
    })
    .from(messages)
    .where(
      and(eq(messages.channelId, channelId), ...openRoomQuestionConditions())
    )
    .orderBy(desc(messages.timestamp))
    // Bounded: a slot filter is applied below in TS (labels are normalized),
    // and a room does not hold hundreds of simultaneously open questions.
    .limit(opts.slotLabel ? 50 : 1);

  const wanted = opts.slotLabel ? normalizeExpectedLabel(opts.slotLabel) : null;
  for (const row of rows) {
    const meta = readRoomPostMeta(row.metadata);
    if (!meta) continue;
    if (wanted) {
      const same =
        opts.slotKey && meta.slotKey
          ? meta.slotKey === opts.slotKey
          : normalizeExpectedLabel(meta.slotLabel) === wanted;
      if (!same) continue;
    }
    return {
      id: row.id,
      content: row.content,
      agentUserId: row.routedTeammateId ?? null,
      slotLabel: meta.slotLabel ?? null,
      confirmationId: meta.confirmationId ?? null,
      askVersion: meta.askVersion ?? 1,
      ...(meta.askSessionId ? { askSessionId: meta.askSessionId } : {}),
      timestamp: row.timestamp,
    };
  }
  return null;
}

/**
 * The room questions a write stamped, told to the room's live viewers only
 * once the write is COMMITTED: a stamp written in a caller's transaction is
 * held here (`later`) and told by the caller after its commit
 * (`tellRoomStamps`); a stamp written on its own is told at once. A viewer
 * that hears it re-reads the message on its own floor.
 */
type RoomStamps = Array<{ channelId: string; messageId: string }>;

function roomStamped(
  rows: ReadonlyArray<{ id: string; channelId: string | null }>,
  later?: RoomStamps
): void {
  const stamps = rows.flatMap((r) =>
    r.channelId ? [{ channelId: r.channelId, messageId: r.id }] : []
  );
  if (later) later.push(...stamps);
  else tellRoomStamps(stamps);
}

/** Tell the room's live viewers the stamped questions changed (after commit). */
function tellRoomStamps(stamps: RoomStamps): void {
  for (const s of stamps) emitPodMessageChanged({ ...s, change: "edited" });
}

/**
 * Stamp the question answered — ATOMICALLY. Returns `false` when another reply
 * got there first (the question was no longer open, or was closed), so a
 * question is answered exactly once. A relay that waited for the person's tap
 * (`pendingRelay`) goes in the same write: an answer settles it. Hash-safe:
 * `computeMessageHash` covers (id, content) only.
 */
export async function claimQuestionAnswered(
  questionId: string,
  answer: NonNullable<RoomPostMeta["answer"]>
): Promise<boolean> {
  const claimed = await db
    .update(messages)
    .set({
      metadata: drizzleSql`jsonb_set(${messages.metadata} #- ${roomPostPath("pendingRelay")}::text[], ${roomPostPath("answer")}::text[], ${JSON.stringify(answer)}::jsonb, true)`,
    })
    .where(
      and(
        eq(messages.id, questionId),
        roomPostLacks("answer"),
        roomPostLacks("closed")
      )
    )
    .returning({ id: messages.id, channelId: messages.channelId });
  roomStamped(claimed);
  return claimed.length > 0;
}

/**
 * Close a question that is still OPEN (no answer, not closed): the relayed
 * WITHDRAW, whose note no slot keeps. Atomic, like the answer claim; `false` ⇒
 * the question moved on first.
 */
async function stampOpenQuestion(
  questionId: string,
  closed: QuestionClosed,
  /** The withdraw's own transaction, its fact owed with the stamp. */
  executor: Pick<typeof db, "update">,
  /** Where the stamp waits to be told after that commit. */
  later: RoomStamps
): Promise<boolean> {
  const stamped = await executor
    .update(messages)
    .set({
      metadata: drizzleSql`jsonb_set(${messages.metadata}, ${roomPostPath("closed")}::text[], ${JSON.stringify(closed)}::jsonb, true)`,
    })
    .where(
      and(
        eq(messages.id, questionId),
        roomPostLacks("answer"),
        roomPostLacks("closed")
      )
    )
    .returning({ id: messages.id, channelId: messages.channelId });
  roomStamped(stamped, later);
  return stamped.length > 0;
}

/**
 * Undo a RELAYED answer nobody confirmed ("Not what I said"; a tap is never
 * dropped this way): the card is open again. The one stamp the room projector
 * does not own, since it only ever adds. `false` ⇒ nothing to drop.
 */
async function dropRelayedQuestionStamp(
  questionId: string,
  /** The correction's transaction, its fact owed with the drop. */
  executor: Pick<typeof db, "update">,
  /** Where the change waits to be told after that commit. */
  later: RoomStamps
): Promise<boolean> {
  const answerPath = drizzleSql`${messages.metadata}->${ROOM_POST_META_KEY}->'answer'`;
  const dropped = await executor
    .update(messages)
    .set({
      metadata: drizzleSql`${messages.metadata} #- ${roomPostPath("answer")}::text[] #- ${roomPostPath("state")}::text[] #- ${roomPostPath("settledBy")}::text[]`,
    })
    .where(
      and(
        eq(messages.id, questionId),
        drizzleSql`${answerPath}->>'via' = 'relayed' AND NOT ((${answerPath}) ? 'confirmedAt')`
      )
    )
    .returning({ id: messages.id, channelId: messages.channelId });
  roomStamped(dropped, later);
  return dropped.length > 0;
}

/**
 * The full id of the ONE agent question of this room whose id starts with a
 * `Q-<id8>` short id (`questionShortId`), or null when none or more than one
 * does. A uuid RANGE on the id (its first 8 hex digits fixed), never a text
 * cast of the key: uuids order as their hex spelling.
 */
async function resolveQuestionShortId(
  channelId: string,
  shortId: string
): Promise<string | null> {
  const head = shortId.slice(2).toLowerCase();
  const rows = await db
    .select({ id: messages.id, metadata: messages.metadata })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channelId),
        gte(messages.id, `${head}-0000-0000-0000-000000000000`),
        lte(messages.id, `${head}-ffff-ffff-ffff-ffffffffffff`),
        eq(messages.authorType, MessageAuthorType.AI_AGENT),
        isNull(messages.deletedAt)
      )
    )
    .limit(2);
  const questions = rows.filter(
    (r) => readRoomPostMeta(r.metadata)?.kind === "question"
  );
  return questions.length === 1 ? questions[0]!.id : null;
}

/**
 * ONE agent question in this room, by id — whatever state it is in (the
 * caller reads `meta` to tell open from answered / closed). `null` when the
 * id names no persisted, undeleted agent question of this room.
 */
async function findRoomQuestion(
  channelId: string,
  messageId: string
): Promise<(OpenQuestion & { meta: RoomPostMeta }) | null> {
  if (!isUuid(messageId)) return null;
  const [row] = await db
    .select({
      id: messages.id,
      content: messages.content,
      metadata: messages.metadata,
      routedTeammateId: messages.routedTeammateId,
      timestamp: messages.timestamp,
    })
    .from(messages)
    .where(
      and(
        eq(messages.id, messageId),
        eq(messages.channelId, channelId),
        eq(messages.authorType, MessageAuthorType.AI_AGENT),
        isNull(messages.deletedAt)
      )
    )
    .limit(1);
  const meta = row ? readRoomPostMeta(row.metadata) : null;
  if (!row || meta?.kind !== "question") return null;
  return {
    id: row.id,
    content: row.content,
    agentUserId: row.routedTeammateId ?? null,
    slotLabel: meta.slotLabel ?? null,
    confirmationId: meta.confirmationId ?? null,
    askVersion: meta.askVersion ?? 1,
    ...(meta.askSessionId ? { askSessionId: meta.askSessionId } : {}),
    timestamp: row.timestamp,
    meta,
  };
}

/**
 * ONE agent question of a SESSION, by id or `Q-<id8>`: in its own room, or in
 * a room its ask was asked in (`metadata.askRooms`). A question naming another
 * session (`roomPost.askSessionId`) is that session's, wherever it sits.
 */
async function findSessionQuestion(
  session: { id: string; channelId: string | null; metadata: unknown },
  messageId: string
): Promise<(OpenQuestion & { meta: RoomPostMeta }) | null> {
  const asked = (session.metadata as { askRooms?: unknown } | null)?.askRooms;
  const rooms = [
    ...(session.channelId ? [session.channelId] : []),
    ...(Array.isArray(asked)
      ? asked.filter((r): r is string => typeof r === "string")
      : []),
  ];
  for (const room of rooms) {
    const found = await findRoomQuestion(
      room,
      QUESTION_SHORT_ID_RE.test(messageId)
        ? ((await resolveQuestionShortId(room, messageId)) ?? "")
        : messageId
    );
    if (!found) continue;
    const mine = found.askSessionId
      ? found.askSessionId === session.id
      : room === session.channelId;
    if (mine) return found;
  }
  return null;
}

// ── Who is woken ─────────────────────────────────────────────────────────────

/**
 * Can the POD run this agent (an Intelligence-Service agent), as opposed to an
 * agent that works through its own door key?
 *
 * Built on THE reach rule (`resolveAgentReach`, `services/agent-dispatch`):
 * only reach `'pod'` returns its agent type. An external agent — one that owns
 * a non-internal key (live or revoked: `provisionSurfaceAgentKey` mints
 * `api_keys.user_id = agentUser`; a pod-run agent acts only through the IS's
 * `is_internal` key) or one bound for dispatch (`dispatched_via`) — is never
 * given an IS turn: that would be an impersonation.
 */
export async function podRunAgentType(
  agentUserId: string
): Promise<string | null> {
  if ((await resolveAgentReach(agentUserId)) !== "pod") return null;
  const [agent] = await db
    .select({ agentType: users.agentType })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  return agent?.agentType?.trim() || null;
}

/**
 * WHO an answer wakes, and HOW — reach-aware.
 *   `{ reach: 'pod', agentType }`         an IS turn (`triggerAutoRespond`);
 *   `{ reach: 'dispatch', agentUserId }`  the agent's binding `send` verb
 *                                         (`wakeExternalAgent`);
 *   `null`                                nobody — a `'pull'` agent reads the
 *                                         answer itself on its next turn.
 */
export type WakeTarget =
  | { reach: "pod"; agentType: string }
  | { reach: "dispatch"; agentUserId: string; agentType: string | null };

/**
 * The asker wins outright — when a question exists, only its author may be
 * woken (never a bystander agent answering someone else's question). Without
 * one: the slot's `delegatedTo` (an agent TYPE the pod runs), then the first
 * staffed agent the pod can reach (pod-run or dispatch; pull agents are skipped).
 *
 * ONE exception to "only the asker": a dispatched agent reports back through
 * its OWN MCP connector, which is a different identity than the agent the pod
 * dispatched to (a Claude Code routine writes as the person's claude.ai
 * connector agent, not as the bound agent). So when the asker cannot be woken
 * itself (reach `pull`), is operated BY the session's owner, and the session
 * has a LIVE run handed to a dispatch agent, the answer goes to that run's
 * agent — it is who the work was handed to. Without `session` the rule is the
 * strict one.
 */
export async function resolveWakeTarget(p: {
  askingAgentUserId?: string | null;
  slot?: ExpectedOutput | null;
  agentIds?: string[];
  /** The room's session + its owner — enables the dispatched-run fallback. */
  session?: { id: string; ownerId: string };
}): Promise<WakeTarget | null> {
  const targetFor = async (agentUserId: string): Promise<WakeTarget | null> => {
    const reach = await resolveAgentReach(agentUserId);
    if (reach === "dispatch") {
      const [agent] = await db
        .select({ agentType: users.agentType })
        .from(users)
        .where(eq(users.id, agentUserId))
        .limit(1);
      return {
        reach,
        agentUserId,
        agentType: agent?.agentType?.trim() || null,
      };
    }
    if (reach === "pod") {
      const agentType = await podRunAgentType(agentUserId);
      return agentType ? { reach, agentType } : null;
    }
    return null;
  };
  if (p.askingAgentUserId) {
    const asker = await targetFor(p.askingAgentUserId);
    if (asker || !p.session) return asker;
    return dispatchedRunWakeTarget(p.askingAgentUserId, p.session, targetFor);
  }
  const delegated = p.slot?.delegatedTo?.trim();
  if (delegated) return { reach: "pod", agentType: delegated };
  for (const agentId of p.agentIds ?? []) {
    const target = await targetFor(agentId);
    if (target) return target;
  }
  return null;
}

/**
 * The dispatched-run fallback of `resolveWakeTarget` (see its docblock): the
 * newest LIVE run of this session handed to an external agent, when the asker
 * is an agent the session's owner operates. `null` otherwise.
 */
async function dispatchedRunWakeTarget(
  askingAgentUserId: string,
  session: { id: string; ownerId: string },
  targetFor: (agentUserId: string) => Promise<WakeTarget | null>
): Promise<WakeTarget | null> {
  const operated = await agentsOperatedBy(session.ownerId, [askingAgentUserId]);
  if (!operated.has(askingAgentUserId)) return null;
  const [run] = await db
    .select({
      agentUserId: drizzleSql<
        string | null
      >`${playbookRuns.externalAgent}->>'agentUserId'`,
    })
    .from(playbookRuns)
    .where(
      and(
        eq(playbookRuns.sessionId, session.id),
        liveRunStatusWhere(playbookRuns.status),
        drizzleSql`${playbookRuns.externalAgent}->>'externalId' IS NOT NULL`
      )
    )
    .orderBy(desc(playbookRuns.startedAt))
    .limit(1);
  if (!run?.agentUserId || run.agentUserId === askingAgentUserId) return null;
  const target = await targetFor(run.agentUserId);
  return target?.reach === "dispatch" ? target : null;
}

/**
 * The agent TYPE to wake with an IS turn, or `null` for "nobody the pod runs".
 * A dispatch target is NOT a type — callers that can reach one use
 * `resolveWakeTarget`; this stays for the IS-only doors (ask-about-slot).
 */
export async function resolveWakeAgentType(p: {
  askingAgentUserId?: string | null;
  slot?: ExpectedOutput | null;
  agentIds?: string[];
}): Promise<string | null> {
  const target = await resolveWakeTarget(p);
  return target?.reach === "pod" ? target.agentType : null;
}

/** The agent type a wake target names — the result's `wokeAgentType`. */
function wakeTargetLabel(target: WakeTarget | null): string | null {
  return target?.agentType ?? null;
}

/** The answer is a YES to keep a run going that a gate refused: it ended. */
function refusedRunStopsAnswer(p: {
  sessionId: string;
  slotLabel?: string | null;
  value?: SlotAnswerValue;
}): Promise<boolean> {
  return endRefusedRunOnKeepGoing({
    sessionId: p.sessionId,
    slotLabel: p.slotLabel,
    approved: p.value?.type === "confirm" && p.value.confirmed,
  });
}

/**
 * Wake a resolved target at a message already in the session room: an IS turn
 * (with the live run's turn context) or the dispatch agent's `send`. True when
 * the turn was queued or the send went out. Also the pod-run half of
 * `wakeSessionHolder` (a resume a hold asked to wake on).
 */
export async function wake(p: {
  channelId: string;
  messageId: string;
  content: string;
  ownerId: string;
  sessionId: string;
  target: WakeTarget | null;
  /** What the answer was about, for the external agent's `send`. */
  slotLabel?: string | null;
  /**
   * A typed approve / reject of an APPROVAL CARD (`OpenQuestion.confirmationId`):
   * the external agent gets a decision naming that provider tool call. Absent
   * ⇒ the words go to the agent as an answer, which never settles a call.
   */
  confirmation?: { confirmationId: string; decision: "approved" | "rejected" };
  /** The answer's typed value, when it has one: a confirmed YES continues a stopped run. */
  value?: SlotAnswerValue;
  /** The owner's FREE message (no open question): it answers nothing. */
  freeMessage?: boolean;
}): Promise<boolean> {
  if (!p.target) return false;
  // A YES to keep a run going that a gate refused wakes nobody: the run ends
  // saying what to allow (`endRefusedRunOnKeepGoing`, root causes ed69d327).
  if (await refusedRunStopsAnswer(p)) return false;
  if (p.target.reach === "dispatch") {
    // An external agent the pod dispatches to: its binding's `send` verb, the
    // ONE loop-back door. Never an IS turn under its name.
    const sent = await wakeExternalAgent({
      sessionId: p.sessionId,
      agentUserId: p.target.agentUserId,
      ...(p.confirmation
        ? {
            kind: "decision" as const,
            decision: p.confirmation.decision,
            confirmationId: p.confirmation.confirmationId,
          }
        : { kind: p.freeMessage ? ("message" as const) : ("answer" as const) }),
      text: p.content,
      ...(p.slotLabel ? { slotKey: p.slotLabel } : {}),
      idempotencyKey: `${p.freeMessage ? "message" : "answer"}:${p.messageId}`,
    });
    return sent.status === "sent";
  }
  // In a LIVE run's room the woken turn is a run turn: the run's declared
  // tools (and, for a YES to "Keep the run going", its checkpoint as turn
  // context), the one resolver the kickoff and the automatic continuation use.
  // The person's words go to the agent as they are.
  const runTurn = await runTurnForAnswer({
    sessionId: p.sessionId,
    userId: p.ownerId,
    slotLabel: p.slotLabel,
    approved: p.value?.type === "confirm" && p.value.confirmed,
    ...(p.value ? { value: p.value } : {}),
  });
  return triggerAutoRespond({
    channelId: p.channelId,
    userMessageId: p.messageId,
    content: p.content,
    sourceUserId: p.ownerId,
    focusSessionId: p.sessionId,
    agentType: p.target.agentType,
    ...(runTurn.liveRun === "found"
      ? {
          run: runTurn.run,
          ...(runTurn.turnContext ? { turnContext: runTurn.turnContext } : {}),
        }
      : {}),
  });
}

/**
 * The answer door's inline wake, ONCE (plan "One wake door", D4a): a run that
 * ended blocked on this question left a Wait to wake its agent on the answer
 * (`session-wake-waits.ts`). With someone to reach at once, the door CLAIMS
 * that Wait first (`takeAnswerWakes`), wakes, and ends it only once its wake
 * went out: the agent is woken by the door or by the Wait, never both. A Wait
 * already being run (or fired since the answer) wakes it, and the door does
 * not; a wake that failed leaves the claim to run out, and the Wait wakes the
 * agent then. With nobody to reach, the door wakes nothing and the Wait wakes
 * the agent. A failed take is logged and the door wakes as before: a second
 * wake is better than none.
 */
async function wakeOnAnswer(
  p: Parameters<typeof wake>[0] & { answeredAt: Date }
): Promise<boolean> {
  const { answeredAt, ...input } = p;
  if (!input.slotLabel) return wake(input);
  const slotLabel = input.slotLabel;
  // Woken: say the agent has this answer, for a run-end job still queued.
  const reached = async (woke: boolean) => {
    if (woke) {
      await recordAnswerReached(input.sessionId, slotLabel, answeredAt);
    }
    return woke;
  };
  if (!input.target) return reached(await wake(input));
  // The run a gate refused ended on this YES: its Wait must not wake the
  // agent later either, so it is ended here, untaken by any wake.
  if (await refusedRunStopsAnswer(input)) {
    await endAnswerWakesWithoutWake(
      input.sessionId,
      input.slotLabel,
      answeredAt,
      "answer_run_refused"
    );
    return false;
  }
  let take: AnswerWakeTake;
  try {
    take = await takeAnswerWakes(input.sessionId, input.slotLabel, answeredAt);
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "answer: taking the blocked run's wake failed — the door wakes the agent itself"
    );
    return reached(await wake(input));
  }
  const woke = await reached(take.waking || (await wake(input)));
  if (!woke) return false;
  try {
    await endAnswerWakes(take.claimed, "answer_woke");
  } catch (err) {
    logger.warn(
      { err, sessionId: input.sessionId },
      "answer: ending the blocked run's wake failed — its claim runs out and it wakes the agent once more"
    );
    return true;
  }
  return true;
}

/**
 * The agent already has the answer without a wake from this door (the room
 * send starts its own turn; a relaying agent carried it): the slot's answer
 * wake Waits are taken and ended with `outcomeCode`, so none wakes it again.
 * Best-effort: the answer stands either way.
 */
async function endAnswerWakesWithoutWake(
  sessionId: string,
  slotLabel: string,
  answeredAt: Date,
  outcomeCode: "answer_turn" | "answer_relayed" | "answer_run_refused"
): Promise<void> {
  await recordAnswerReached(sessionId, slotLabel, answeredAt);
  try {
    const take = await takeAnswerWakes(sessionId, slotLabel, answeredAt);
    await endAnswerWakes(take.claimed, outcomeCode);
    // empty-ok: the answer is recorded; an untaken Wait wakes the agent once more at worst
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "answer: ending the blocked run's wake failed — it may wake the agent once more"
    );
  }
}

/**
 * How long one wake of the owner's FREE message covers (founder, 9 Nov 2026,
 * outcome `wake-on-message` on session 4e027878): a burst of messages is ONE
 * turn. The woken turn reads the room, so a message sent inside the window
 * reaches it without a turn of its own.
 */
export const FREE_MESSAGE_WAKE_WINDOW_MS = 60_000;

/**
 * Take the session's wake window, atomically: true when no wake of this
 * session started in the last `FREE_MESSAGE_WAKE_WINDOW_MS` (or `force`, the
 * answer path, which always wakes and only opens the window), and the session
 * is `active`. Two concurrent sends cannot both take it (one UPDATE). The stamp
 * is server-owned (`MESSAGE_WAKE_META_KEY`): a forged future date would mute
 * the agent.
 */
async function takeMessageWakeWindow(
  sessionId: string,
  now: Date,
  force = false
): Promise<boolean> {
  const cutoff = new Date(now.getTime() - FREE_MESSAGE_WAKE_WINDOW_MS);
  const at = drizzleSql`(${focusSessions.metadata} -> ${MESSAGE_WAKE_META_KEY} ->> 'at')`;
  const rows = await db
    .update(focusSessions)
    .set({
      metadata: drizzleSql`COALESCE(${focusSessions.metadata}, '{}'::jsonb) || jsonb_build_object(${MESSAGE_WAKE_META_KEY}::text, jsonb_build_object('at', ${now.toISOString()}::text))`,
    })
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.status, "active"),
        force
          ? undefined
          : drizzleSql`(${at} IS NULL OR ${at}::timestamptz <= ${cutoff.toISOString()}::timestamptz)`
      )
    )
    .returning({ id: focusSessions.id });
  return rows.length > 0;
}

/**
 * The owner's FREE message (no open question) wakes the session's agent
 * (founder, 9 Nov 2026): only while the session is `active`, the first staffed
 * agent the pod can reach (`resolveWakeTarget`, no asker), else the run's own
 * runner (`liveRunWakeTarget`: a run the person started on Synap AI has an
 * empty roster), at most once per window (`takeMessageWakeWindow`). An agent
 * on a computer (`pull`) is not woken here: it reads the message as the
 * `owner_message` change. Never throws: the message stands whatever happens.
 * `held`: an agent could be woken, but this window's wake is already taken.
 */
async function wakeOnFreeMessage(p: {
  channelId: string;
  messageId: string;
  content: string;
  ownerId: string;
  sessionId: string;
}): Promise<"woke" | "held" | "no"> {
  try {
    const [row] = await db
      .select({
        status: focusSessions.status,
        agentIds: focusSessions.agentIds,
        metadata: focusSessions.metadata,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, p.sessionId))
      .limit(1);
    if (row?.status !== "active") return "no";
    const target =
      (await resolveWakeTarget({ agentIds: row.agentIds ?? [] })) ??
      sendableWakeTarget(await liveRunWakeTarget(p.sessionId, row.metadata));
    if (!target) return "no";
    if (!(await takeMessageWakeWindow(p.sessionId, new Date()))) return "held";
    return (await wake({ ...p, target, freeMessage: true })) ? "woke" : "no";
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId, messageId: p.messageId },
      "owner room message: waking the session's agent failed — the message stands"
    );
    return "no";
  }
}

/**
 * The live run's own worker, as a wake target: who `liveRunWakeTarget` names.
 * `pull` is an agent the pod reaches only through its room (its note there is
 * its doorbell): never an IS turn, never a binding `send`.
 */
export type RunWakeTarget = WakeTarget | { reach: "pull"; agentUserId: string };

/** A run target as an IS turn or binding `send` can use it: a pull agent is nobody here. */
export function sendableWakeTarget(t: RunWakeTarget | null): WakeTarget | null {
  return t && t.reach !== "pull" ? t : null;
}

/**
 * The run's own worker, when the roster names nobody the pod can reach: who
 * works the session's newest LIVE run now (`runWorkerOf`, the holder first).
 * A run the person starts from an app has an empty roster (`executeSingleRun`:
 * no starting agent, no hand-off), so without this the person's message in
 * their own run's room would wake nobody.
 *   - Synap AI: an IS turn, with the agent type its last turn reported
 *     (`runTurns`, the ledger `complete-run` keeps), else the kickoff's
 *     default "meta" (`is-agent-executor.ts`), as the automatic continuation
 *     does.
 *   - An agent: by its own reach (`resolveAgentReach`): pod → an IS turn of its
 *     type (else the reported type, else "meta"); dispatch → its binding;
 *     pull → `{reach:'pull'}`, roster or not: its room is how it is reached.
 *   - Anyone else (an agent not named yet, a person, nobody): `null`.
 *
 * The holder counts (finding dd19a067): live, session 5e2a465b (28 Nov
 * 2026), the founder's answer on a "Run a wave" run (executor is-agent) held
 * by the claude-web agent that started it (pull, cannot be woken) woke a
 * "meta" turn here, read off the executor alone; that turn broke and failed
 * the agent's run. The answer stays on the slot for the agent's next pull.
 */
export async function liveRunWakeTarget(
  sessionId: string,
  metadata: unknown
): Promise<RunWakeTarget | null> {
  const run = await newestRunOf(sessionId, { live: true });
  if (!run) return null;
  const worker = runWorkerOf(run);
  if (worker.kind === "none") return null;
  const reportedType = (): string => {
    const turns = readRunTurns(metadata, run.id);
    const reported = [turns.firstTurn, ...turns.turns]
      .reverse()
      .find((t) => t?.agentType?.trim())?.agentType;
    return reported?.trim() || "meta";
  };
  if (worker.kind === "synap_ai") {
    return { reach: "pod", agentType: reportedType() };
  }
  const agentUserId = worker.agentUserId;
  const reach = await resolveAgentReach(agentUserId);
  if (reach === "pull") return { reach: "pull", agentUserId };
  const [agent] = await db
    .select({ agentType: users.agentType })
    .from(users)
    .where(eq(users.id, agentUserId))
    .limit(1);
  const agentType = agent?.agentType?.trim() || null;
  return reach === "dispatch"
    ? { reach, agentUserId, agentType }
    : { reach: "pod", agentType: agentType ?? reportedType() };
}

/**
 * WHO an answer to a slot wakes when no room question names its asker: the
 * roster's agent the pod can reach (`resolveWakeTarget`), else — the roster
 * names nobody the pod can wake — the session's own live run on Synap AI
 * (`liveRunWakeTarget`), the fallback a FREE message already had.
 *
 * Live, session cf60123c (17-18 Nov 2026): a pod-run agent (run d35f877d,
 * is-agent) stopped after its two automatic continuations and filed its
 * questions as slots (`update_run`, no room question). The session's roster
 * held only the agent that STARTED it, Hermes, a pull agent on a computer,
 * which `resolveWakeTarget` rightly never wakes. The person then answered
 * every card (and "Keep the run going": Yes) and no turn followed: the run
 * that owed the work was never asked, because this door, unlike the free
 * message, had no way to reach a run its roster does not name.
 *
 * A question's asker still wins outright (`resolveWakeTarget`): this fallback
 * runs only when there is no asker. No loop: each wake is one person's answer
 * (the answer door's at-most-once claim), and an automatic continuation is
 * still capped by the run (`MAX_AUTO_CONTINUATIONS`).
 */
async function answerWakeTarget(p: {
  askingAgentUserId: string | null | undefined;
  slot: ExpectedOutput | null;
  agentIds: string[];
  session: { id: string; ownerId: string };
}): Promise<WakeTarget | null> {
  const target = await resolveWakeTarget(p);
  if (target || p.askingAgentUserId) return target;
  // No asker and nobody on the roster the pod can wake: the answer wakes the
  // session's live pod run, while the session is active (as a free message).
  const [row] = await db
    .select({ status: focusSessions.status, metadata: focusSessions.metadata })
    .from(focusSessions)
    .where(eq(focusSessions.id, p.session.id))
    .limit(1);
  if (row?.status !== "active") return null;
  return sendableWakeTarget(
    await liveRunWakeTarget(p.session.id, row.metadata)
  );
}

/** An answer's wake opens the window too: the messages right after it are read by that turn. */
async function openWakeWindowAfterAnswer(sessionId: string): Promise<void> {
  try {
    await takeMessageWakeWindow(sessionId, new Date(), true);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "owner room reply: the wake window was not stamped"
    );
  }
}

// ── Entrance 1: the owner's reply in the room ────────────────────────────────

/**
 * What a room reply did to the slot its question named. `kept_owed` ⇒ the
 * reply answered the QUESTION only — the slot's typed ask does not take free
 * words, or the reply was a follow-up in an "ask about it" thread.
 */
export type OwnerRoomReplySlotStatus =
  AnswerExpectedOutputResult["status"] | "kept_owed";

export type OwnerRoomReplyResult =
  | { status: "no_session" | "not_owner" | "failed" }
  | {
      status: "no_open_question";
      /** A free message that woke the session's agent (`wakeOnFreeMessage`); absent otherwise. */
      woke?: true;
      /** An agent could be woken, but was woken moments ago: it is not woken again yet. */
      held?: true;
    }
  | {
      status: "answered";
      questionId: string;
      /** The slot outcome when the question named one; absent otherwise. */
      slot?: OwnerRoomReplySlotStatus;
      woke: boolean;
    }
  /** The question was revised while they replied: nothing was recorded. */
  | { status: "ask_revised"; questionId?: string };

/** The pod's one line for a reply to a question revised meanwhile. */
const ASK_REVISED_ROOM_LINE =
  "The question changed while you replied; here is the new one.";
/** The line's key: one per refused reply, and the record that it was refused. */
const askStaleLineKey = (replyMessageId: string): string =>
  `ask-stale:${replyMessageId}`;

/** A reply refused once stays refused: its line is in the room. */
async function wasRefusedAsRevised(
  channelId: string,
  replyMessageId: string
): Promise<boolean> {
  const [line] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      eq(
        messages.id,
        postedMessageIdFor(channelId, askStaleLineKey(replyMessageId))
      )
    )
    .limit(1);
  return !!line;
}

/**
 * May the owner's plain room reply ANSWER the slot the agent's question named,
 * and as what? Two cases say no, and both leave the slot owed:
 *
 *   - TYPED ASK: a slot whose ask is not legacy takes what the ask takes. A
 *     reply in words is validated as `{type:'text'}` by the ONE rule
 *     (`resolveAnswer`): a closed choose, a form, a confirm, a provide, an act
 *     all refuse it — the person answers those from the card, never by typing
 *     "the EU one" and having it handed to the agent as if it were the pick.
 *     A choose with `allowOther` accepts it, as the typed text answer. ONE
 *     exception (founder, 28 Dec 2026): a confirm takes a reply that is only
 *     a yes or a no ({@link typedYesNo}) as that tap. A confirm's own words
 *     ("Something else") come from its card, never from a room reply.
 *   - "ASK ABOUT IT" THREAD: the person opened a thread about this step
 *     (`askAboutSlot`) during the slot's current owed episode, before this
 *     question — the question is the agent's reply in that conversation, and
 *     the person's words are conversation too. The agent's slot-thread prompt
 *     says the same: it never answers for them.
 *
 * A legacy slot outside a thread answers exactly as before.
 */
async function readRoomReplyAsAnswer(p: {
  channelId: string;
  sessionId: string;
  userId: string;
  slotLabel: string;
  questionAt: Date;
  text: string;
}): Promise<
  | { keepOwed: true }
  | {
      keepOwed: false;
      /** No slot the answer door would take: it names the refusal. */
      noSlot?: true;
      text: string;
      value?: SlotAnswerValue;
      askFingerprint?: string;
    }
> {
  const row = await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, p.sessionId),
    columns: { expectedOutputs: true },
  });
  const outputs: ExpectedOutput[] = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  const chosen = selectSlotToAnswer(outputs, p.slotLabel);
  // A refused slot (unknown / done / retired) is reported by the answer door
  // itself, exactly as before.
  if ("refused" in chosen) {
    return { keepOwed: false, noSlot: true, text: p.text };
  }
  const slot = outputs[chosen.index]!;

  if (slot.owner === "human") {
    const seed = await findNewestSlotThreadSeed({
      channelId: p.channelId,
      sessionId: p.sessionId,
      label: slot.label,
      userId: p.userId,
    });
    const episodeStart = slot.owedSince ? Date.parse(slot.owedSince) : NaN;
    if (
      seed &&
      seed.timestamp.getTime() <= p.questionAt.getTime() &&
      (Number.isNaN(episodeStart) || seed.timestamp.getTime() >= episodeStart)
    ) {
      return { keepOwed: true };
    }
  }

  // The STORED ask, not the derived decision confirm (`effectiveSlotAsk`): a
  // decision filed without an ask was often an open question ("EU or US?"),
  // and the person's words in the room ARE their choice — recorded as the
  // answer, and filed as a decision by the answer door. Only a bare "I did
  // this" is refused on it.
  const ask = slot.ask ?? null;
  if (resolveAskResolution(ask) === "legacy") {
    return { keepOwed: false, text: p.text };
  }
  const yesNo = ask?.mode === "confirm" ? typedYesNo(p.text) : null;
  // A confirm may take the person's own words from its card, but a plain room
  // reply that is not a yes or a no stays conversation: the slot stays owed.
  if (ask?.mode === "confirm" && yesNo === null) return { keepOwed: true };
  const resolved =
    yesNo === null
      ? resolveAnswer(ask, { type: "text" }, p.text)
      : // The tap it stands for: its summary, never "Yes — yes".
        resolveAnswer(ask, { type: "confirm", confirmed: yesNo }, "");
  if ("refused" in resolved) return { keepOwed: true };
  return {
    keepOwed: false,
    text: resolved.text,
    ...(resolved.value ? { value: resolved.value } : {}),
    // Re-checked under the lock: the agent re-asking in between refuses the
    // reply as an answer (`ask_changed`) instead of landing it on a new ask.
    askFingerprint: askFingerprint(ask),
  };
}

/**
 * Call AFTER a HUMAN's message landed in a room (never for an agent's post —
 * the caller guarantees that from its verified auth context).
 *
 * `wake: false` when the send already starts an agent turn on its own (an
 * @mention the routing engine resolved, an anchored comment, `autoRespond`):
 * the answer is still recorded, but a second turn would double-answer.
 */
export async function recordOwnerRoomReply(p: {
  channelId: string;
  messageId: string;
  content: string;
  /** The human who sent it. */
  userId: string;
  wake: boolean;
  /**
   * WHICH question these words may answer. Absent: the newest open one, as
   * ever (every existing caller). `null`: none; the words are sent BESIDE an
   * open question and neither answer, close nor change it. An id: only that
   * question, and when it is no longer the open one the words answer nothing.
   */
  answering?: string | null;
}): Promise<OwnerRoomReplyResult> {
  try {
    // An object's room (a goal's, a record's) is no session's room: there the
    // person's words are for the session in charge of the object.
    const roomSession =
      (await resolveRoomSession(p.channelId)) ??
      (await holderSessionOf(p.channelId));
    // A bare yes or no answers the newest open CONFIRM card (founder, 28 Dec
    // 2026), even when a newer question in words is open beside it.
    let question =
      p.answering === null
        ? null
        : ((typedYesNo(p.content) !== null
            ? await findOpenConfirmQuestion(
                p.channelId,
                roomSession?.id ?? null
              )
            : null) ?? (await findOpenQuestion(p.channelId)));
    if (typeof p.answering === "string" && question?.id !== p.answering) {
      const newest = await findOpenQuestion(p.channelId);
      question = newest?.id === p.answering ? newest : null;
    }
    // A question asked outside its session's room is answered on THAT session,
    // by a key that may answer its asks.
    let session: { id: string; userId: string } | null = roomSession;
    if (question?.askSessionId) {
      const [held] = await db
        .select({ id: focusSessions.id, userId: focusSessions.userId })
        .from(focusSessions)
        .where(eq(focusSessions.id, question.askSessionId))
        .limit(1);
      const denied = held
        ? await grantWriteDenial(await answerGrantWrite(held.id))
        : null;
      if (held && !denied) session = held;
      else if (!roomSession) return { status: "no_session" };
    }
    if (!session) return { status: "no_session" };
    // v1: the OWNER only — see the module docblock (open AI-principal decision).
    if (session.userId !== p.userId) return { status: "not_owner" };

    // A redelivery of a refused reply: the card may show the new version by
    // now, which these words never saw.
    if (await wasRefusedAsRevised(p.channelId, p.messageId)) {
      return {
        status: "ask_revised",
        ...(question ? { questionId: question.id } : {}),
      };
    }
    // A FREE message (founder, 9 Nov 2026, outcome `wake-on-message` on
    // session 4e027878): it answers nothing, and wakes the session's agent,
    // once per window (`wakeOnFreeMessage`), for both send doors.
    if (!question) {
      const free = p.wake
        ? await wakeOnFreeMessage({
            channelId: p.channelId,
            messageId: p.messageId,
            content: p.content,
            ownerId: p.userId,
            sessionId: session.id,
          })
        : "no";
      return {
        status: "no_open_question",
        ...(free === "woke" ? { woke: true as const } : {}),
        ...(free === "held" ? { held: true as const } : {}),
      };
    }

    if (question.confirmationId) {
      // An APPROVAL CARD is answered from the card (a typed approve / reject),
      // never by words: the card stays open and its slot owed. The words still
      // reach the agent — as an answer, which settles nothing.
      const woke = p.wake
        ? await wake({
            channelId: p.channelId,
            messageId: p.messageId,
            content: p.content,
            ownerId: p.userId,
            sessionId: session.id,
            target: await resolveWakeTarget({
              askingAgentUserId: question.agentUserId,
              session: { id: session.id, ownerId: p.userId },
            }),
            slotLabel: question.slotLabel,
          })
        : false;
      if (woke) await openWakeWindowAfterAnswer(session.id);
      return {
        status: "answered",
        questionId: question.id,
        slot: "kept_owed",
        woke,
      };
    }

    const answeredAt = new Date();
    const text = p.content.trim().slice(0, SLOT_ANSWER_TEXT_MAX);
    const reading = question.slotLabel
      ? await readRoomReplyAsAnswer({
          channelId: p.channelId,
          sessionId: session.id,
          userId: p.userId,
          slotLabel: question.slotLabel,
          questionAt: question.timestamp,
          text,
        })
      : null;
    // A reply that answers a slot is exactly-once under the SLOT's lock, and
    // the room projector stamps the card from the slot. A reply to a question
    // about no slot claims the card itself. A reply the slot's ask refused
    // (kept owed) stamps nothing: the card stays open, the person still
    // answers it there (founder, 28 Dec 2026: never "answered" unless it was).
    const bySlot = !!reading && !reading.keepOwed && !reading.noSlot;
    if (!bySlot && !reading?.keepOwed) {
      const claimed = await claimQuestionAnswered(question.id, {
        messageId: p.messageId,
        answeredBy: p.userId,
        answeredAt: answeredAt.toISOString(),
        text,
      });
      if (!claimed) return { status: "no_open_question" };
    }

    let slot: OwnerRoomReplySlotStatus | undefined;
    let answeredValue: SlotAnswerValue | undefined;
    if (reading?.keepOwed) {
      // The reply reaches the agent that asked (woken below) — but it is not
      // an answer the slot's ask accepts, or it is conversation inside an
      // "ask about it" thread. The slot stays the person's and its card
      // stays open: the step itself is where they answer it.
      slot = "kept_owed";
    } else if (reading && question.slotLabel) {
      const answered = await answerExpectedOutput({
        sessionId: session.id,
        userId: p.userId,
        expectedLabel: question.slotLabel,
        text: reading.text,
        messageId: p.messageId,
        question: question.content,
        now: answeredAt,
        ...(reading.value ? { value: reading.value } : {}),
        ...(reading.askFingerprint !== undefined
          ? { askFingerprint: reading.askFingerprint }
          : {}),
        ...(bySlot
          ? { requireUnanswered: true, askVersion: question.askVersion }
          : {}),
      });
      // Another reply answered first.
      if (bySlot && answered.status === "not_open") {
        return { status: "no_open_question" };
      }
      if (
        answered.status === "ask_revised" ||
        answered.status === "ask_changed"
      ) {
        // Lazy: the stage runner imports the session doors.
        const { roomLine } = await import("../playbooks/stage-child.js");
        const posted = await roomLine(
          {
            id: session.id,
            userId: session.userId,
            channelId: p.channelId,
          },
          ASK_REVISED_ROOM_LINE,
          askStaleLineKey(p.messageId)
        );
        // Converged now, so "here is the new one" is true even for a card no
        // pending fact will move. Never without the line: it is what keeps a
        // redelivery from answering the new version.
        if (posted !== null) await projectRoomAsksNow(session.id);
        return { status: "ask_revised", questionId: question.id };
      }
      slot = answered.status;
      if (answered.status === "answered") answeredValue = reading.value;
      if (bySlot) await projectRoomAsksNow(session.id);
    }

    const wakeInput = p.wake
      ? {
          channelId: p.channelId,
          messageId: p.messageId,
          content: p.content,
          ownerId: p.userId,
          sessionId: session.id,
          target: await resolveWakeTarget({
            askingAgentUserId: question.agentUserId,
            session: { id: session.id, ownerId: p.userId },
          }),
          slotLabel: question.slotLabel,
          ...(answeredValue ? { value: answeredValue } : {}),
        }
      : null;
    // Only an answered slot met a blocked run's Wait: a reply kept owed
    // takes nothing. With `wake: false` the send starts its own turn, which
    // is the agent's wake: the Wait is taken so it does not start a second.
    let woke = false;
    if (slot === "answered" && question.slotLabel) {
      if (wakeInput) {
        woke = await wakeOnAnswer({ ...wakeInput, answeredAt });
      } else {
        await endAnswerWakesWithoutWake(
          session.id,
          question.slotLabel,
          answeredAt,
          "answer_turn"
        );
      }
    } else if (wakeInput) {
      woke = await wake(wakeInput);
    }
    if (woke) await openWakeWindowAfterAnswer(session.id);

    return {
      status: "answered",
      questionId: question.id,
      ...(slot ? { slot } : {}),
      woke,
    };
  } catch (err) {
    logger.warn(
      { err, channelId: p.channelId, messageId: p.messageId },
      "owner room reply: recording the answer failed — the message stands"
    );
    return { status: "failed" };
  }
}

// ── Entrance 2: the direct door (needs-you tray) ─────────────────────────────

export type AnswerSessionSlotResult =
  | Exclude<AnswerExpectedOutputResult, { status: "answered" }>
  /** The answer does not fit the slot's ask (or the ask resolves by attest). */
  | { status: "ask_invalid"; code: AskAnswerRefusalCode; message: string }
  /** `confirmRelayed` on a slot with no relay waiting for the person's tap. */
  | { status: "no_pending_relay" }
  | {
      status: "answered";
      expectedLabel: string;
      kind: string;
      answer: Extract<
        AnswerExpectedOutputResult,
        { status: "answered" }
      >["answer"];
      handedBack: boolean;
      /** The room message now carrying the answer; `null` when no room. */
      messageId: string | null;
      /** The agent question this answered, when one was open for the slot. */
      questionId: string | null;
      /** The agent type woken (an IS turn, or a dispatched agent's `send`), or `null` when none the pod can reach. */
      wokeAgentType: string | null;
      triggered: boolean;
      /**
       * A CRITERION slot's answer is a grade: present when the pass/fail went
       * through the grade door (`gradeCriterionAsOwner`), which discharged
       * the slot. Also present, always `pass`, when the answer handed over a
       * person's task that meets a criterion (`criterionMetBy`). `recorded`
       * false ⇒ the answer stands but the grade did not land (the criterion
       * was removed in between) — said, never hidden.
       */
      graded?: {
        verdict: "pass" | "fail";
        recorded: boolean;
        resumed: boolean;
      };
      /** The `decision` entity this answer filed or updated. */
      decision?: Extract<
        AnswerExpectedOutputResult,
        { status: "answered" }
      >["decision"];
      /**
       * A handed-over SECRET only: whether the agent that asked may now read
       * it (`@synap-core/types/ask` `ProvideSecretGrant`) — the receipt.
       */
      secretGrant?: ProvideSecretGrant;
    };

/**
 * The direct door's answer, typed or not.
 *
 * - `value` — the typed answer (`@synap-core/types/ask`). Parsed HERE with
 *   `AskAnswerValueSchema` whatever door it came through, so a form's secret
 *   values are redacted before anything (slot, room post, event) sees them.
 * - `text` — free text; for a typed value, an optional note.
 * - `askFingerprint` — `askFingerprint(ask)` of the ask the client RENDERED.
 *   A mismatch with the slot's ask is `ask_changed` (the agent re-asked).
 *
 * A slot WITHOUT an ask keeps today's rule exactly: free text only, no value
 * stored. A slot WITH one is validated by the ONE rule
 * (`validateAnswerAgainstAsk`); `text` then becomes the answer's summary
 * (`summarizeAnswer`) — what the room post says and what every text-only
 * reader (CLI, continuation packet) reads.
 */

/**
 * The grant request an ANSWER is, for the key half of both answer doors (tRPC
 * `focusSessions.answerOutput`, Hub `POST /focus-sessions/:id/outputs/answer`):
 * an update of the session IN ITS OWN SPACE AND PROJECT (a project-only
 * session: in a space its project uses, `sessionGrantWorkspaceId`). Without
 * them a key
 * bounded to some spaces — a person's "Sign in with Synap" token — could
 * answer nowhere, and one with a pinned project would fail closed everywhere.
 * Read before the owner floor on purpose: a session the caller cannot answer
 * is refused the same way whether or not it exists.
 */
export async function answerGrantWrite(sessionId: string): Promise<{
  subjectType: "focus_session";
  action: "update";
  workspaceId: string | null;
  projectId: string | null;
  storedProjectIds?: string[] | null;
}> {
  // Only a key bounded by space or project needs the session's place; a
  // signed-in person (no grant) and an unbounded key are answered as before.
  // A pod-wide read is placed too: it never covers the update on its own,
  // so its holder is answered at the session's place like any narrowed key.
  const grant = getRequestGrant();
  const placed =
    grant?.scopes.some(
      (s) =>
        parsePlace(s, holderOfGrant(grant)).kind !== "unbounded" || s.projectIds
    ) ?? false;
  const [row] =
    placed && isUuid(sessionId)
      ? await db
          .select({
            workspaceId: focusSessions.workspaceId,
            projectId: focusSessions.projectId,
            metadata: focusSessions.metadata,
          })
          .from(focusSessions)
          .where(eq(focusSessions.id, sessionId))
          .limit(1)
      : [];
  const write = {
    subjectType: "focus_session" as const,
    action: "update" as const,
    projectId: row?.projectId ?? null,
    // Read from the row itself: where the session lives now (the filing
    // rule, `grant-write-check.ts`), not a lens.
    ...(row
      ? { storedProjectIds: row.projectId ? [row.projectId] : null }
      : {}),
  };
  return {
    ...write,
    // A project-only session counts in its project's spaces (founder, 18 Nov
    // 2026): the ONE rule, `session-counted-spaces.ts`.
    workspaceId: row ? await sessionGrantWorkspaceId(row, write, grant) : null,
  };
}

/**
 * What the person's answer says in the room, as them: its words, except on a
 * slot that asks a decision, where it says the decision ("Antoine decided
 * “Pricing model”: Accept", founder 28 Dec 2026) so the room's text, which
 * every AI reads, keeps what was decided and not a bare "Yes". A note they
 * added follows. Never throws: the answer's own words stand instead.
 */
async function answerRoomWords(p: {
  slot: ExpectedOutput;
  ask: Ask | null | undefined;
  value: SlotAnswerValue | undefined;
  text: string;
  userId: string;
}): Promise<string> {
  if (!p.slot.decisionId || !p.value || isDeclinedValue(p.value)) {
    return p.text;
  }
  try {
    // Lazy: the closer imports the room projector.
    const { ownerWords } = await import("./close-ask.js");
    const { locale } = await ownerWords(p.userId);
    const choice = decisionChoiceLabel(p.ask, p.value, p.text, locale);
    if (!choice) return p.text;
    const [person] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, p.userId))
      .limit(1);
    const head = summarizeAnswer(p.ask, p.value, "");
    const note =
      head && p.text.startsWith(`${head} — `)
        ? p.text.slice(head.length + 3).trim()
        : "";
    const { heading } = askCardView(askCardSlotOf(p.slot));
    const line = decisionTapRoomLine(
      { name: person?.name ?? null, title: heading, choice },
      locale
    );
    return note ? `${line}\n\n${note}` : line;
  } catch (err) {
    logger.warn(
      { err, decisionId: p.slot.decisionId },
      "answer: the decision's room words failed — the answer's own words are posted"
    );
    return p.text;
  }
}

export async function answerSessionSlot(p: {
  sessionId: string;
  /** Owner floor AND the answering person. */
  userId: string;
  expectedLabel: string;
  text?: string;
  value?: AskAnswerValue | SlotAnswerValue;
  askFingerprint?: string;
  /**
   * A secret answer: the agent the person was shown as the one who will read
   * it (`provideOptions`). The read is granted only when it is still the
   * asker; absent, the server's asker stands alone.
   */
  expectedGranteeId?: string;
  /**
   * A secret answer: the reads the person picked (`once` | `session`);
   * absent, the ask's own `provide.uses`, else `session`.
   */
  secretUses?: ProvideSecretUses;
  /**
   * The person's ONE TAP on a relay that waited for it (`pendingRelay`, a
   * `commitment` an agent relayed — `relaySessionAnswer`): the answer is the
   * relayed one, recorded as theirs (`via: 'tap'` + `confirmedAt`, keeping
   * `relayedBy` / `relaySurface` / `quote`), and everything a tap does follows
   * (hand-back, room post, decision, wake). `text` / `value` are not read.
   */
  confirmRelayed?: boolean;
  /**
   * Answer only a question still OPEN (owed to the person, unanswered, no
   * relay waiting), re-checked under the answer's lock
   * (`answerExpectedOutput`): an answer given meanwhile refuses this one
   * (`not_open`, nothing written or posted). A block's action asks it, so a
   * second answer from a stale card is refused, never archived over the
   * first. Absent: a re-answer archives the first, as on the session page.
   */
  requireOpenAsk?: boolean;
  /**
   * A REPLY in a document's comment thread (`answerFromThread`): read as a
   * room reply is. Under a yes / no, a typed yes or no stands for that tap,
   * and other words stay conversation (`other_not_allowed`): the person's own
   * words ("Other…") come from the card.
   */
  fromReply?: boolean;
  /**
   * The `askVersion` of the card the person answered (the card's or slot's;
   * absent there = 1). A revised question refuses (`ask_revised`), here
   * before anything is granted or posted, and again under the lock.
   */
  askVersion?: number;
}): Promise<AnswerSessionSlotResult> {
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, p.sessionId),
      eq(focusSessions.userId, p.userId)
    ),
    columns: {
      id: true,
      channelId: true,
      expectedOutputs: true,
      criteria: true,
    },
  });
  if (!session) return { status: "not_found" };

  // Refuse BEFORE posting: a refusal must leave no message in the room.
  const outputs: ExpectedOutput[] = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  const chosen = selectSlotToAnswer(outputs, p.expectedLabel);
  if ("refused" in chosen) {
    return chosen.refused === "retired"
      ? {
          status: "retired",
          said: retiredQuestionSaid(outputs, p.expectedLabel),
        }
      : { status: chosen.refused };
  }
  const slot = outputs[chosen.index]!;
  const label = slot.label;
  // Every write below names the slot by KEY: labels are not unique, so its
  // label could land the answer on a namesake.
  const slotKey = slotKeyAt(outputs, chosen.index) ?? label;
  // Only an open question (a block's action): refused here before anything
  // is granted or posted, and again under the lock.
  if (
    p.requireOpenAsk &&
    (slot.owner !== "human" || !!slot.answer || !!slot.pendingRelay)
  ) {
    return { status: "not_open" };
  }
  // A decision slot stored without an ask answers its derived confirm.
  const ask = effectiveSlotAsk(slot);
  const seenAsk = askFingerprint(ask);
  if (askRevised(slot, p.askVersion)) {
    return { status: "ask_revised" };
  }
  if (p.askFingerprint !== undefined && p.askFingerprint !== seenAsk) {
    return { status: "ask_changed" };
  }

  // CONFIRM — the relayed answer, re-checked against the ask like any other,
  // with the words it was relayed with: a free-text answer (a `text` value) is
  // its words, and checked without them it is refused as empty. Its text is
  // kept as relayed: re-summarizing it would fold the summary into itself
  // ("Yes — Yes").
  const pending = p.confirmRelayed ? slot.pendingRelay : undefined;
  if (p.confirmRelayed && !pending) return { status: "no_pending_relay" };
  const confirmedAt = pending ? new Date() : undefined;
  const provenance: SlotAnswerProvenance | undefined =
    pending && confirmedAt
      ? {
          via: "tap",
          relayedBy: pending.relayedBy,
          ...(pending.relaySurface
            ? { relaySurface: pending.relaySurface }
            : {}),
          ...(pending.quote ? { quote: pending.quote } : {}),
          ...(pending.quoteDocumentId
            ? { quoteDocumentId: pending.quoteDocumentId }
            : {}),
          confirmedAt: confirmedAt.toISOString(),
        }
      : undefined;

  const replyYesNo =
    p.fromReply && !pending && ask?.mode === "confirm" && p.value === undefined
      ? typedYesNo(p.text ?? "")
      : undefined;
  if (replyYesNo === null) {
    return {
      status: "ask_invalid",
      code: "other_not_allowed",
      message:
        "A reply in words under a yes / no stays conversation: answer yes or no, or use the card's Other….",
    };
  }
  const resolved = pending
    ? resolveAnswer(ask, pending.value, pending.text)
    : replyYesNo !== undefined
      ? // The tap it stands for: its summary, never "Yes — yes".
        resolveAnswer(ask, { type: "confirm", confirmed: replyYesNo }, "")
      : resolveAnswer(ask, p.value, p.text);
  if ("refused" in resolved) return resolved.refused;
  let summary = pending ? pending.text : resolved.text;
  const value = resolved.value;

  // PROVIDE — the pod's half of the rule: the reference must name a row the
  // person owns (or, for a file, can see), and a connection must be for the
  // asked service. The shape already refused a plaintext credential; this
  // refuses someone else's secret or another service's connection.
  if (value?.type === "provide") {
    const check =
      ask?.mode === "provide"
        ? await checkProvideRef({
            userId: p.userId,
            ref: value.ref,
            asked: ask.provide,
          })
        : ({
            ok: false,
            message: "This question does not ask you to hand anything over.",
          } as const);
    if (!check.ok) {
      return {
        status: "ask_invalid",
        code: "provide_unreachable",
        message: check.message,
      };
    }
    if (check.refName) {
      summary = summarizeAnswer(ask, value, p.text, {
        refName: check.refName,
      });
    }
  }

  let text = summary.trim().slice(0, SLOT_ANSWER_TEXT_MAX);
  if (!text) return { status: "empty_answer" };

  // PARAM — the answer becomes the run's param value (`answer-slot.ts`); a
  // value that cannot be read as the param's type is refused HERE, before
  // anything is posted.
  const param = paramValueFromAnswer(slot, value, text);
  if (param.status === "invalid") {
    return {
      status: "ask_invalid",
      code: "invalid_field",
      message: param.message,
    };
  }

  // CRITERION — the answer is a GRADE, and it goes through the grade door.
  // The criterion must still be declared, checked BEFORE posting so a stale
  // slot leaves no "Pass" in the room.
  const verdict =
    slot.kind === CRITERION_SLOT_KIND && slot.criterionKey
      ? criterionVerdictOf(value)
      : null;
  if (
    verdict &&
    !readCriteria(session.criteria).some((c) => c.key === slot.criterionKey)
  ) {
    return {
      status: "ask_invalid",
      code: "invalid_field",
      message: "This check is no longer one of the session's criteria.",
    };
  }
  // A PERSON'S TASK that meets a criterion (a provide under the criterion's
  // key, `criterionMetBy`): handing it over grades it pass, after the commit,
  // through the same grade door. Unlike a criterion slot it is not a grade:
  // the slot follows its own answer rule (hand-back included).
  const met = verdict
    ? null
    : criterionMetBy(
        outputs,
        chosen.index,
        readCriteria(session.criteria),
        value
      );

  // SECRET — handing it over also lets the agent that asked read it, for this
  // session (`provide-secret-grant.ts`). Written BEFORE the answer commits so
  // the receipt says exactly what exists, and taken back below if the commit
  // is refused; the slot's link to it and its "used by" row are written only
  // after the commit (`secretRecord`). An agent the pod cannot name gets no
  // read; the hand-over still stands, and the receipt says no agent can read
  // it.
  let secretGrant: ProvideSecretGrant | undefined;
  let createdGrantId: string | null = null;
  let secretRecord: ProvidedSecretRecord | null = null;
  if (value?.type === "provide" && value.ref.kind === "secret") {
    const secretId = vaultSecretIdOf(value.ref.vaultRef);
    if (secretId) {
      const plan = await planProvidedSecretGrant({
        sessionId: session.id,
        expectedLabel: label,
        askFingerprint: seenAsk,
        secretId,
        ...(p.expectedGranteeId !== undefined
          ? { expectedGranteeId: p.expectedGranteeId }
          : {}),
      });
      const secretAsk =
        ask?.mode === "provide" && ask.provide.kind === "secret"
          ? ask.provide
          : null;
      ({
        grant: secretGrant,
        createdGrantId,
        record: secretRecord,
      } = await grantProvidedSecret({
        plan,
        secretId,
        ownerId: p.userId,
        sessionId: session.id,
        expectedLabel: label,
        uses: p.secretUses ?? secretAsk?.uses ?? "session",
        purpose: secretAsk?.purpose ?? null,
      }));
      text = summarizeAnswer(ask, value, p.text, {
        secretAccess: { grant: secretGrant, now: Date.now() },
      })
        .trim()
        .slice(0, SLOT_ANSWER_TEXT_MAX);
    }
  }

  // The answer is said IN the room, as the person, so the conversation the
  // agent reads is whole. The message id is MINTED here and the post lands
  // only AFTER the answer commits: a refusal at the lock (`ask_changed`, an
  // `already_done` race) must leave no answer sitting in the room, and the
  // stamp still names the message it will be (`postedMessageIdFor` is the
  // derivation `postChannelMessage` itself uses for this key).
  let messageId: string | null = null;
  let postKey: string | null = null;
  let question: OpenQuestion | null = null;
  if (session.channelId) {
    question = await findOpenQuestion(session.channelId, { slotLabel: label });
    // A fresh key: two identical answers ("yes") to two questions are two
    // answers, never a content-dedup collapse.
    postKey = `slot-answer:${randomUUID()}`;
    messageId = postedMessageIdFor(session.channelId, postKey);
  }

  const answered = await answerExpectedOutput({
    sessionId: session.id,
    userId: p.userId,
    expectedLabel: slotKey,
    text,
    messageId,
    ...(question ? { question: question.content } : {}),
    ...(value ? { value } : {}),
    // The ask THIS answer was validated against — re-checked under the lock.
    askFingerprint: seenAsk,
    // A grade keeps the slot the person's: the grade door discharges it.
    ...(verdict ? { handBack: false } : {}),
    ...(provenance ? { provenance, now: confirmedAt } : {}),
    // A Confirm confirms the relay the person was shown, re-checked under the
    // lock: a "Not what I said" or a re-ask in between refuses it.
    ...(pending ? { confirmsRelayAt: pending.relayedAt } : {}),
    // Only an open question, re-checked under the lock (a block's action).
    ...(p.requireOpenAsk ? { requireOpenAsk: true } : {}),
    ...(p.askVersion !== undefined ? { askVersion: p.askVersion } : {}),
  });
  if (answered.status !== "answered") {
    await withdrawProvidedSecretGrant(createdGrantId);
    return answered;
  }

  // Everything below runs AFTER the answer committed, and is best-effort like
  // attest's tail: a failure is logged and reported in the result, never
  // thrown — a committed answer must not come back as a 500 that invites the
  // person to answer twice.
  await recordProvidedSecretAnswer(secretRecord);
  let posted = false;
  if (session.channelId && postKey) {
    try {
      await postChannelMessage({
        channelId: session.channelId,
        content: await answerRoomWords({
          slot,
          ask,
          value,
          text,
          userId: p.userId,
        }),
        role: "user",
        triggerAI: false,
        userId: p.userId,
        idempotencyKey: postKey,
      });
      posted = true;
    } catch (err) {
      logger.warn(
        { err, sessionId: session.id, messageId },
        "answer: the room post failed — the answer is recorded, its message id names no message"
      );
    }
  }

  // The grade, after the answer committed, through THE owner grade door: a
  // criterion slot's pass/fail, or pass for a task that meets a criterion.
  const grade =
    verdict && slot.criterionKey
      ? { criterionKey: slot.criterionKey, verdict }
      : met
        ? { criterionKey: met, verdict: "pass" as const }
        : null;
  let graded:
    | { verdict: "pass" | "fail"; recorded: boolean; resumed: boolean }
    | undefined;
  if (grade) {
    const { gradeCriterionAfterAct } =
      await import("./evaluations/evaluate.js");
    graded = await gradeCriterionAfterAct({
      sessionId: session.id,
      userId: p.userId,
      ...grade,
      // The typed note (if any) is the rationale — never the summary line.
      rationale: p.text?.trim() || null,
    });
  }

  // The card is stamped from the slot by the room projector (answered here
  // already, or converged now so the door returns with it stamped).
  await projectRoomAsksNow(session.id);
  let questionId: string | null = null;
  let wokeAgentType: string | null = null;
  let triggered = false;
  if (session.channelId && messageId && posted) {
    try {
      questionId = question?.id ?? null;
      const target = await answerWakeTarget({
        askingAgentUserId: questionId ? question?.agentUserId : null,
        slot: answered.before,
        agentIds: answered.session.agentIds,
        session: { id: session.id, ownerId: p.userId },
      });
      wokeAgentType = wakeTargetLabel(target);
      triggered = await wakeOnAnswer({
        answeredAt: new Date(answered.answer.answeredAt),
        channelId: session.channelId,
        messageId,
        content: text,
        ownerId: p.userId,
        sessionId: session.id,
        target,
        slotLabel: answered.expectedLabel,
        ...(value ? { value } : {}),
        // Only the claimed approval card's OWN typed confirm names the call.
        ...(questionId && question?.confirmationId && value?.type === "confirm"
          ? {
              confirmation: {
                confirmationId: question.confirmationId,
                decision: value.confirmed ? "approved" : "rejected",
              },
            }
          : {}),
      });
    } catch (err) {
      logger.warn(
        { err, sessionId: session.id },
        "answer: closing the question / waking the agent failed — the answer is recorded"
      );
    }
  }

  return {
    status: "answered",
    expectedLabel: answered.expectedLabel,
    kind: answered.kind,
    answer: answered.answer,
    handedBack: answered.handedBack,
    messageId: posted ? messageId : null,
    questionId,
    wokeAgentType,
    triggered,
    ...(graded ? { graded } : {}),
    // The decision this answer filed/updated — `failed` said, never hidden.
    ...(answered.decision ? { decision: answered.decision } : {}),
    ...(secretGrant ? { secretGrant } : {}),
  };
}

// ── Entrance 3: "I did this" (attest) ───────────────────────────────────────

export { attestReceiptText };

export type AttestSessionSlotResult =
  | Exclude<AttestExpectedOutputResult, { status: "attested" }>
  | {
      status: "attested";
      expectedLabel: string;
      kind: string;
      /** The receipt posted in the room; `null` when the session has no room. */
      messageId: string | null;
      /** The agent question about this slot the receipt closed, if one was open. */
      questionId: string | null;
      wokeAgentType: string | null;
      triggered: boolean;
      /** The grade of the criterion this deed met (`criterionMetBy`), when any. */
      graded?: { verdict: "pass"; recorded: boolean; resumed: boolean };
    };

/**
 * ATTEST, whole: the ONE `done` stamp (`attestExpectedOutput`, which also
 * appends `focus_session.slot_attested.completed`), then — only once it
 * committed — the receipt IN the room as the person ("Done: <label>") and the
 * wake of the agent that handed the work over, through the ONE turn door.
 *
 * Before this, "I did this" wrote the row and nothing else: the agent that was
 * blocked on the person was never told, and sat until something else woke it.
 *
 * Ordered AFTER the stamp (like the answer door, which pre-mints its message
 * id because its stamp points at the message): a refused attestation must
 * leave no "Done" in the room, and nothing points back at the receipt. An open agent
 * question about the slot is closed by the receipt, so an agent the pod cannot
 * wake still sees it on its poll door (`GET /focus-sessions/:id/answers`).
 * Side effects after the stamp are best-effort: the slot is done either way.
 */
export async function attestSessionSlot(p: {
  sessionId: string;
  /** Owner floor AND the attesting person. */
  userId: string;
  expectedLabel: string;
  /**
   * `askFingerprint(ask)` of the ask the person SAW — the lock-screen "I did
   * it" is sent without reading the pod first, so it must be bound to the
   * question it answered (same rule as the answer door). Omit ⇒ unbound, as
   * before.
   */
  askFingerprint?: string;
  /** The version of the question the person saw (see `askRevised`). */
  askVersion?: number;
}): Promise<AttestSessionSlotResult> {
  // The fingerprint is compared INSIDE the attest door's locked read.
  const attested = await attestExpectedOutput({
    sessionId: p.sessionId,
    userId: p.userId,
    expectedLabel: p.expectedLabel,
    askFingerprint: p.askFingerprint,
    askVersion: p.askVersion,
  });
  if (attested.status !== "attested") return attested;

  const channelId = attested.session.channelId;
  let messageId: string | null = null;
  let questionId: string | null = null;
  let wokeAgentType: string | null = null;
  let triggered = false;
  if (channelId) {
    try {
      const question = await findOpenQuestion(channelId, {
        slotLabel: attested.expectedLabel,
      });
      const content = attestReceiptText(attested.expectedLabel);
      const posted = await postChannelMessage({
        channelId,
        content,
        role: "user",
        triggerAI: false,
        userId: p.userId,
        idempotencyKey: attestPostKey(
          attested.session.id,
          attested.attestedAt,
          attested.expectedLabel
        ),
      });
      messageId = posted.messageId;
      await projectRoomAsksNow(attested.session.id);
      questionId = question?.id ?? null;
      const target = await answerWakeTarget({
        askingAgentUserId: questionId ? question?.agentUserId : null,
        slot: attested.before,
        agentIds: attested.session.agentIds,
        session: { id: attested.session.id, ownerId: p.userId },
      });
      wokeAgentType = wakeTargetLabel(target);
      // "I did this" answers an act ask (`answerWaitMet`): one wake.
      triggered = await wakeOnAnswer({
        answeredAt: new Date(attested.attestedAt),
        channelId,
        messageId,
        content,
        ownerId: p.userId,
        sessionId: attested.session.id,
        target,
        slotLabel: attested.expectedLabel,
      });
    } catch (err) {
      logger.warn(
        { err, sessionId: attested.session.id },
        "attest: the room receipt / agent wake failed — the slot is done"
      );
    }
  }

  return {
    status: "attested",
    expectedLabel: attested.expectedLabel,
    kind: attested.kind,
    messageId,
    questionId,
    wokeAgentType,
    triggered,
    ...(attested.graded ? { graded: attested.graded } : {}),
  };
}

// ── Entrance 4: "Not mine" ──────────────────────────────────────────────────

/**
 * "NOT MINE", whole: the person hands a slot an agent gave them back,
 * unanswered (`unblockExpectedOutput`, the ONE hand-back stamp), and the door
 * now SAYS so (finding 278a866a): one `focus_session.slot_handed_back` history
 * row and one room line as the person ("Not mine: <label>"), so the agent
 * reads why the slot came back instead of finding it bare. No wake, no
 * answer, no question claimed: "Not mine" is not an answer (a no to the ask
 * is Refuse, `{ type: "declined" }`). Both are written only when the slot
 * really was the person's; the tail is best-effort, after the stamp, like
 * attest's: a committed hand-back never comes back as a 500.
 */
export async function notMineSessionSlot(p: {
  sessionId: string;
  /** Owner floor AND the person handing it back. */
  userId: string;
  expectedLabel: string;
  /** The version of the question the person saw (see `askRevised`). */
  askVersion?: number;
}): Promise<BlockExpectedOutputResult> {
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, p.sessionId),
      eq(focusSessions.userId, p.userId)
    ),
    columns: { id: true, channelId: true, workspaceId: true },
  });
  const at = new Date().toISOString();
  // The hand-back's event (durable-events E2, FULL), OWED in the hand-back's
  // own transaction when the slot really was the person's: it commits iff
  // the stamp does, and is delivered below (its history row, then every
  // reactor). The room line is posted after commit, so the fact does not
  // name its message.
  let handBackOwed: OwedEvent | undefined;
  const result = await unblockExpectedOutput(p, {
    owe: async (tx, held) => {
      if (!session || held?.owner !== "human") return;
      handBackOwed = await oweEvent(tx, {
        subjectType: FOCUS_SESSION_SUBJECT_TYPE,
        action: FOCUS_SESSION_SLOT_HAND_BACK_ACTION,
        subjectId: session.id,
        userId: p.userId,
        workspaceId: session.workspaceId ?? null,
        sessionId: session.id,
        source: "api",
        data: {
          sessionId: session.id,
          expectedLabel: held.label,
          kind: held.kind,
          blockedReason: held.blockedReason ?? null,
          askMode: held.ask?.mode ?? null,
          askedBy: held.askedBy ?? null,
          handedBackBy: p.userId,
          handedBackAt: at,
        },
        delivery: "full",
      });
    },
  });
  if (handBackOwed) await dispatchOwed(handBackOwed);
  if (result.status !== "unblocked" || !session) return result;
  // Who held it, read under the unblock's own lock (never a read before it).
  const slot = result.before;
  if (slot?.owner !== "human") return result;

  if (session.channelId) {
    try {
      await postChannelMessage({
        channelId: session.channelId,
        content: ASK_COPY.notMineReceipt(result.expectedLabel),
        role: "user",
        triggerAI: false,
        userId: p.userId,
        // No key: a key holding the time never dedups, and a key without it
        // would swallow a later, real hand-back of the same slot.
      });
    } catch (err) {
      logger.warn(
        { err, sessionId: session.id },
        "not mine: the room line failed — the slot is handed back"
      );
    }
  }
  return result;
}

/**
 * The answer to STORE for a slot's ask, or the refusal. Pure.
 *
 * No ask ⇒ today's rule: free text, no typed value (a typed value on an
 * ask-less slot is refused rather than silently dropped). With an ask ⇒ the
 * value (default: free text) is re-parsed — redaction holds whichever door
 * called — then validated, and the text becomes its summary.
 */
export function resolveAnswer(
  ask: ExpectedOutput["ask"],
  rawValue: AskAnswerValue | SlotAnswerValue | undefined,
  rawText: string | undefined
):
  | { text: string; value: SlotAnswerValue | undefined }
  | {
      refused: Extract<AnswerSessionSlotResult, { status: "ask_invalid" }>;
    } {
  const text = rawText ?? "";
  if (!ask && rawValue === undefined) return { text, value: undefined };
  const parsed = AskAnswerValueSchema.safeParse(rawValue ?? { type: "text" });
  if (!parsed.success) {
    return {
      refused: {
        status: "ask_invalid",
        code: "type_mismatch",
        message: parsed.error.issues[0]?.message ?? "Invalid answer value",
      },
    };
  }
  const checked = validateAnswerAgainstAsk(ask ?? null, parsed.data, text);
  if (!checked.ok) {
    return {
      refused: {
        status: "ask_invalid",
        code: checked.code,
        message: checked.message,
      },
    };
  }
  // An ask-less slot answered with `{type:'text'}` stays a legacy answer. A
  // REFUSAL keeps its value on any slot: it is what tells the agent "no".
  if (!ask && !isDeclinedValue(checked.value)) {
    return { text, value: undefined };
  }
  return {
    text: summarizeAnswer(ask, checked.value, text),
    value: checked.value,
  };
}

/**
 * Every way a slot door (answer, ask-about) refuses — the answer door's
 * refusals plus "this session has no room" (`askAboutSlot`).
 */
export type SlotDoorRefusal =
  | Exclude<AnswerSessionSlotResult, { status: "answered" }>
  | { status: "no_room" }
  | { status: "no_relayed_answer" }
  | { status: "session_ended" };

/**
 * The ONE wording of a slot-door refusal, for every door (tRPC answer +
 * ask-about, Hub answer), so a client reads the same sentence — and the same
 * machine prefix (`ask_changed:` / `ask_invalid:`, `SLOT_MOVED_ON_PHRASES`) —
 * whichever it called. Takes a REFUSAL only: callers narrow success away
 * first, so there is no "unknown" arm to invent.
 */
export function describeAnswerRefusal(
  result: SlotDoorRefusal,
  expectedLabel: string,
  sessionId: string
): {
  code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT";
  message: string;
} {
  switch (result.status) {
    case "not_found":
      return {
        code: "NOT_FOUND",
        message: `Focus session ${sessionId} not found`,
      };
    case "unknown_label":
      return {
        code: "NOT_FOUND",
        message: `This session ${SLOT_MOVED_ON_PHRASES.unknownLabel} "${expectedLabel}"`,
      };
    case "already_done":
      return {
        code: "BAD_REQUEST",
        message: `"${expectedLabel}" ${SLOT_MOVED_ON_PHRASES.alreadyDone}`,
      };
    case "retired":
      return {
        code: "BAD_REQUEST",
        message: `"${expectedLabel}" ${SLOT_MOVED_ON_PHRASES.retired}${"said" in result && result.said ? `: ${result.said}` : "."}`,
      };
    case "empty_answer":
      return { code: "BAD_REQUEST", message: "The answer is empty" };
    case "ask_changed":
      return {
        code: "CONFLICT",
        message: `${ASK_CHANGED_PREFIX} the question on "${expectedLabel}" changed since you opened it — here is the current one`,
      };
    // The `ask_changed:` prefix: clients already refetch and redraw on it.
    case "ask_revised":
      return {
        code: "CONFLICT",
        message: `${ASK_CHANGED_PREFIX} This question was changed after you opened it. Read the new version and answer again.`,
      };
    case "ask_invalid":
      return {
        code: "BAD_REQUEST",
        message: `${ASK_INVALID_PREFIX} ${result.message}`,
      };
    case "no_room":
      return {
        code: "BAD_REQUEST",
        message: "This session has no room to ask in.",
      };
    case "no_pending_relay":
      return {
        code: "BAD_REQUEST",
        message: `"${expectedLabel}" has no relayed answer waiting for you to confirm.`,
      };
    case "not_open":
      return {
        code: "CONFLICT",
        message: `"${expectedLabel}" is no longer an open question: it was answered, or it is no longer the person's.`,
      };
    case "session_ended":
      return {
        code: "BAD_REQUEST",
        message:
          "This session has ended, so its questions are closed — there is nothing to re-open.",
      };
    case "no_relayed_answer":
      return {
        code: "BAD_REQUEST",
        message: "There is no relayed answer here to correct.",
      };
  }
}

/**
 * The person's answer doors' input rule (tRPC `focusSessions.answerOutput`,
 * Hub `POST /focus-sessions/:id/outputs/answer`) — ONE wording for both.
 * An answer needs words or a pick; a Confirm of a relay needs only its slot;
 * a "Not what I said" names its slot, or a slotless room question
 * (`questionId`). `null` = the input is well-formed.
 */
export function answerDoorInputIssue(v: {
  expectedLabel?: string;
  text?: string;
  value?: unknown;
  confirmRelayed?: boolean;
  rejectRelayed?: boolean;
  questionId?: string;
}): string | null {
  if (v.confirmRelayed && v.rejectRelayed) {
    return "Pass `confirmRelayed` or `rejectRelayed`, not both.";
  }
  if (v.rejectRelayed) {
    return v.expectedLabel?.trim() || v.questionId
      ? null
      : "`rejectRelayed` needs `expectedLabel` or `questionId`.";
  }
  if (!v.expectedLabel?.trim()) return "An answer needs `expectedLabel`.";
  if (v.questionId) {
    return "`questionId` is only for `rejectRelayed` on a room question.";
  }
  if (v.confirmRelayed) return null;
  return v.value !== undefined || !!v.text?.trim()
    ? null
    : "An answer needs `text` or `value`.";
}

// ── Entrance 4: an agent RELAYS what the person said in a chat ──────────────

/**
 * What the relaying agent says happened to ONE question it asked.
 *   `answered`  — the person answered it in the chat; `quote` is their words.
 *   `withdrawn` — the agent's need is gone (overtaken); `note` says why.
 */
export const RELAY_DISPOSITIONS = ["answered", "withdrawn"] as const;
export type RelayDisposition = (typeof RELAY_DISPOSITIONS)[number];

/**
 * THE relay request — one shape and one set of bounds, parsed by both doors
 * (Hub `POST /focus-sessions/:id/answers/relay`, MCP `synap_relay_answer`)
 * before {@link relaySessionAnswer}.
 */
/** A room question's short id, as an agent's chat shows it (`questionShortId`). */
const QUESTION_SHORT_ID_RE = /^Q-[0-9a-f]{8}$/i;

export const RelaySessionAnswerInputSchema = z.object({
  disposition: z.enum(RELAY_DISPOSITIONS),
  // The EXACT question: a room question's message id (or its `Q-<id8>`
  // short form, as chats show it), and/or a slot label.
  messageId: z
    .union([z.string().uuid(), z.string().regex(QUESTION_SHORT_ID_RE)])
    .optional(),
  slotLabel: z.string().min(1).max(500).optional(),
  // The person's words, verbatim — required for `answered`. Over the answer
  // cap they are kept whole as a document (`relaySessionAnswer`).
  quote: z.string().max(ASK_LIMITS.relayQuoteMaxChars).optional(),
  // The answer as filed, when it is not the quote itself (a note beside a pick).
  text: z.string().max(ASK_LIMITS.answerTextMaxChars).optional(),
  value: AskAnswerValueSchema.optional(),
  relaySurface: z.string().min(1).max(RELAY_SURFACE_MAX_CHARS).optional(),
  // Why the question is withdrawn — required for `withdrawn`.
  note: z.string().max(ASK_LIMITS.promptMaxChars).optional(),
});

/** What a `not_open` relay refusal says about the answer already there. */
export interface RelayAnsweredState {
  at: string;
  /** `true`: an agent relayed it and the person has not confirmed it. */
  relayed: boolean;
}

/** The answer a slot or question already carries, as a refusal names it. */
function answeredState(
  answer:
    | { answeredAt?: string; via?: string; confirmedAt?: string }
    | null
    | undefined
): RelayAnsweredState | undefined {
  if (!answer?.answeredAt) return undefined;
  return {
    at: answer.answeredAt,
    relayed: answer.via === "relayed" && !answer.confirmedAt,
  };
}

/** `not_open`, naming the answer that closed it when there is one. */
function notOpen(
  answer?: Parameters<typeof answeredState>[0]
): Extract<RelaySessionAnswerResult, { status: "not_open" }> {
  const answered = answeredState(answer);
  return answered ? { status: "not_open", answered } : { status: "not_open" };
}

export type RelaySessionAnswerResult =
  | Exclude<
      AnswerSessionSlotResult,
      { status: "answered" | "no_pending_relay" }
    >
  /** Neither `messageId` nor `slotLabel`: a relay names its question. */
  | { status: "address_required" }
  /** `messageId` names no agent question of this session's room. */
  | { status: "no_such_question" }
  /**
   * The question / slot is answered, closed, or already awaits a tap.
   * `answered`: when it carries an answer, when and how it was given, so the
   * refusal names the real state instead of a list of possibilities.
   */
  | { status: "not_open"; answered?: RelayAnsweredState }
  /** `slotLabel` disagrees with the slot the question names. */
  | { status: "label_mismatch" }
  /** The relaying agent did not ask it (and is not on the session). */
  | { status: "not_yours" }
  | { status: "quote_required" }
  | { status: "note_required" }
  /** The key's grant does not reach the session's space / project. */
  | { status: "forbidden"; reason: string }
  /** A withdraw of a step only the person may take ({@link withdrawKeepsPersonsStep}). */
  | { status: "persons_step" }
  | {
      status: "relayed";
      stakes: "routine";
      questionId: string | null;
      expectedLabel: string | null;
      /** The answer as stamped (slot `answer`, or the room post's). */
      answer: SlotAnswer | NonNullable<RoomPostMeta["answer"]>;
      handedBack: boolean;
      decision?: Extract<
        AnswerExpectedOutputResult,
        { status: "answered" }
      >["decision"];
    }
  | {
      status: "awaiting_tap";
      stakes: "commitment";
      questionId: string | null;
      expectedLabel: string;
      pendingRelay: SlotPendingRelay;
    }
  | {
      status: "withdrawn";
      questionId: string | null;
      expectedLabel: string | null;
      /** The slot went back to the agent (it was the person's). */
      handedBack: boolean;
    };

/**
 * What the pod knows about where a slot's answer leads: the ONE stakes rule
 * (`./ask-stakes.ts`), shared with the question door's checks (F5).
 */
export type RelayPodFacts = PodStakesFacts;

const NO_RELAY_POD_FACTS: RelayPodFacts = NO_POD_STAKES_FACTS;

/** A slot's ask as `effectiveSlotAsk` reads it. */
type RelayAsk = StakesAsk;

/** One read of the pending proposals {@link podForcesCommitment} looks for. */
async function readRelayPodFacts(
  sessionId: string,
  slot: ExpectedOutput | null
): Promise<RelayPodFacts> {
  if (!slot) return NO_RELAY_POD_FACTS;
  return readPodStakesFacts(sessionId, [slot]);
}

/**
 * The facts that make a relay wait for the person's own tap, whatever stakes
 * the agent declared (`effectiveAskStakes` `forced`). Each one is a step only
 * the person may take:
 *   - an APPROVAL CARD — the question approves an external agent's tool call
 *     (`confirmationId`, set only by the status poll);
 *   - a GRADE — a criterion slot's answer passes or fails the agent's work;
 *   - a HAND-OVER — a `provide` ask gives the agent a connection, a file or a
 *     secret of the person's;
 *   - a DECISION'S OWN ASK — a slot opened for an existing decision
 *     (`decisionId`, the decision-ask reactor's): accepting or rejecting it
 *     is person-only (founder D1, 21 Dec 2026), and the agent that proposed
 *     it is its asker, so its relay would let it accept its own decision.
 *     The person's one tap IS the answer: no proposal, never asked twice;
 *   - what the pod forces from its proposals ({@link podForcesCommitment}).
 */
function relayForcedToTap(p: {
  slot: ExpectedOutput | null;
  ask: RelayAsk;
  question: Pick<OpenQuestion, "confirmationId"> | null;
  facts?: RelayPodFacts;
}): boolean {
  return (
    !!p.question?.confirmationId ||
    p.slot?.kind === CRITERION_SLOT_KIND ||
    p.ask?.mode === "provide" ||
    !!p.slot?.decisionId ||
    podForcesCommitment({
      slot: p.slot,
      ask: p.ask,
      facts: p.facts ?? NO_RELAY_POD_FACTS,
    })
  );
}

/**
 * Is the person's turn on this question a step only THEY may take — an
 * approval card, a grade, or a commitment (declared, a provide-secret, or
 * forced by the pod)? Then the asking agent may not withdraw it: a withdraw
 * hands the slot back with no answer, which would let the agent go on past
 * the very step the person holds. A connection or file the agent no longer
 * needs IS withdrawable. Pure.
 */
function withdrawKeepsPersonsStep(p: {
  slot: ExpectedOutput | null;
  question: Pick<OpenQuestion, "confirmationId"> | null;
  facts: RelayPodFacts;
}): boolean {
  const ask = p.slot ? effectiveSlotAsk(p.slot) : null;
  return (
    !!p.question?.confirmationId ||
    p.slot?.kind === CRITERION_SLOT_KIND ||
    effectiveAskStakes({
      ask,
      forced: podForcesCommitment({ slot: p.slot, ask, facts: p.facts }),
    }) === "commitment"
  );
}

/**
 * {@link withdrawKeepsPersonsStep} for a slot read from its session: its open
 * room question and the pod's facts are read here. The same predicate for the
 * other door that lets an agent take back its own ask (`retireOutput`,
 * `update-session.ts`), so the two doors keep the same steps with the person.
 *
 * NOT COVERED, stated: a room post names its slot by LABEL only (no key), so
 * after a rename the question is not found here. The pod's facts are read by
 * session and object, not label. An approval card (`confirmationId`) is filed
 * only by the status poll, with `askCause: external_approval`, which a rename
 * keeps (`stampAskProvenance`), so its slot is never the agent's own.
 */
export async function slotKeepsPersonsStep(p: {
  sessionId: string;
  channelId: string | null;
  slot: ExpectedOutput;
}): Promise<boolean> {
  const [question, facts] = await Promise.all([
    p.channelId
      ? findOpenQuestion(p.channelId, { slotLabel: p.slot.label })
      : Promise.resolve(null),
    readRelayPodFacts(p.sessionId, p.slot),
  ]);
  return withdrawKeepsPersonsStep({ slot: p.slot, question, facts });
}

/**
 * What kind of step an open room question is, for a door that may carry the
 * person's WORDS but never a step only they may take: an approval card, a
 * commitment / grade / hand-over ({@link slotKeepsPersonsStep}), or a plain
 * question. A failed read THROWS: "plain" is never the answer to "could not
 * tell".
 */
export async function openQuestionStep(p: {
  channelId: string;
  question: OpenQuestion;
  /** The session the room belongs to (or holds it), when there is one. */
  roomSessionId: string | null;
}): Promise<"approval_card" | "commitment" | "question"> {
  if (p.question.confirmationId) return "approval_card";
  const sessionId = p.question.askSessionId ?? p.roomSessionId;
  if (!sessionId || !p.question.slotLabel) return "question";
  const row = await db.query.focusSessions.findFirst({
    where: eq(focusSessions.id, sessionId),
    columns: { expectedOutputs: true },
  });
  const outputs: ExpectedOutput[] = Array.isArray(row?.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  const chosen = selectSlotToAnswer(outputs, p.question.slotLabel);
  if ("refused" in chosen) return "question";
  const keeps = await slotKeepsPersonsStep({
    sessionId,
    channelId: p.channelId,
    slot: outputs[chosen.index]!,
  });
  return keeps ? "commitment" : "question";
}

/** The stakes a relay to this slot / question is held to. Pure. */
function relayStakes(p: {
  slot: ExpectedOutput | null;
  question: Pick<OpenQuestion, "confirmationId"> | null;
  facts?: RelayPodFacts;
}): AskStakes {
  const ask = p.slot ? effectiveSlotAsk(p.slot) : null;
  return effectiveAskStakes({
    ask,
    forced: relayForcedToTap({
      slot: p.slot,
      ask,
      question: p.question,
      facts: p.facts,
    }),
  });
}

/**
 * THE relay door — an agent carries what the person said in a CHAT (Claude
 * Code, claude.ai) back to the question it asked in the pod. MCP
 * `synap_relay_answer`, Hub `POST /focus-sessions/:id/answers/relay`.
 *
 * WHO: an AGENT key only (the doors refuse a person), relaying for the
 * session's owner (`userId`, the owner floor), inside the key's grant (the
 * answer doors' rung, `answerGrantWrite` — here, so both relay doors run it).
 * The narrowest rule that still lets the agent do its job: a room question
 * may be relayed only by the agent that ASKED it (`messages.routed_teammate_id`);
 * a slot with no room question, only by the agent that asked it (`askedBy`),
 * else — a slot asked before that stamp existed — an agent on the roster.
 *
 * WHICH: an EXACT question — `messageId` (a room question) or `slotLabel` (a
 * slot; with it, the open question naming that slot moves too). Never "the
 * newest open one": a relay that guessed would put words on the wrong ask.
 * And only a question still OPEN: a slot the person still owes, unanswered,
 * with no relay waiting — a relay never overwrites the person's own tap.
 *
 * ANSWERED — `quote` (the person's words, verbatim, trimmed and capped like an
 * answer) is required; `value` is the typed pick the agent read in them,
 * checked against the ask like a tap. The stakes decide what it does:
 *   - `routine`    → the answer, stamped `via: 'relayed'` + `relayedBy` +
 *                    `relaySurface` + `quote`, through the ONE slot write
 *                    (`answerExpectedOutput`: hand-back, event, decision) and
 *                    the ONE room claim. `answeredBy` stays the owner — it is
 *                    their answer. Nobody is woken: the relaying agent already
 *                    has it, and an IS turn needs a person's message to start
 *                    from, which a relay never posts.
 *   - `commitment` → `pendingRelay` on the slot AND its question, and a push
 *                    asking for the tap; nothing else: the slot stays owed
 *                    (the needs-you row is the one-tap Confirm), no decision,
 *                    no wake. The person's Confirm (`answerSessionSlot`
 *                    `confirmRelayed`) answers.
 *   A slotless room question has no ask, so nothing can raise its stakes: it
 *   is always routine.
 * WITHDRAWN — `note` required. The question is stamped `closed` (reason
 * `withdrawn`); a slot that was the person's goes back to the agent exactly as
 * `unblockExpectedOutput` hands it back, and the note is kept on the
 * `question_withdrawn` history row. Never retired: an act / provide / form
 * slot handed back is still owed, by the agent, until delivered. Refused for a
 * step only the person may take ({@link withdrawKeepsPersonsStep}).
 *
 * NOT `checkPermissionOrPropose`, deliberately: like posting a question or
 * blocking a slot, this records speech about the agent's own ask, and its
 * governance IS the stakes rule above — a commitment never moves without the
 * person's tap, and the person's step is never withdrawn. Every stamp is
 * attributed (`relayedBy`, `closed.by`, the withdraw's history row).
 */
export async function relaySessionAnswer(p: {
  sessionId: string;
  /** Owner floor: the person the agent relays for. */
  userId: string;
  /** The RELAYING agent — the door's verified auth context, never a body. */
  agentUserId: string;
  disposition: RelayDisposition;
  messageId?: string;
  slotLabel?: string;
  quote?: string;
  text?: string;
  value?: AskAnswerValue;
  relaySurface?: string;
  note?: string;
  now?: Date;
}): Promise<RelaySessionAnswerResult> {
  const wantedLabel = p.slotLabel?.trim() || null;
  if (!p.messageId && !wantedLabel) return { status: "address_required" };
  const denial = await grantWriteDenial(await answerGrantWrite(p.sessionId));
  if (denial) return { status: "forbidden", reason: denial };
  // The role's act `ask.answer` for the person the agent relays for (an
  // answer relayed for a viewer is refused too), at the session's own place.
  try {
    await assertRoleMayAnswerSession(p.userId, p.sessionId);
  } catch (err) {
    if (err instanceof TRPCError)
      return { status: "forbidden", reason: err.message };
    throw err;
  }
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, p.sessionId),
      eq(focusSessions.userId, p.userId)
    ),
    columns: {
      id: true,
      channelId: true,
      expectedOutputs: true,
      agentIds: true,
      workspaceId: true,
      metadata: true,
    },
  });
  if (!session) return { status: "not_found" };
  const outputs: ExpectedOutput[] = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];

  // 1. The EXACT question.
  let question: OpenQuestion | null = null;
  let label = wantedLabel;
  if (p.messageId) {
    const found = await findSessionQuestion(session, p.messageId);
    if (!found) return { status: "no_such_question" };
    if (found.meta.answer || found.meta.closed || found.meta.pendingRelay) {
      return notOpen(found.meta.answer);
    }
    if (
      wantedLabel &&
      normalizeExpectedLabel(wantedLabel) !==
        normalizeExpectedLabel(found.slotLabel ?? "")
    ) {
      return { status: "label_mismatch" };
    }
    question = found;
    label = found.slotLabel;
  } else if (session.channelId && label) {
    question = await findOpenQuestion(session.channelId, { slotLabel: label });
  }

  const chosen = label ? selectSlotToAnswer(outputs, label) : null;
  if (chosen && "refused" in chosen) return { status: chosen.refused };
  const slot = chosen ? outputs[chosen.index]! : null;
  // What every write below re-finds the slot by (labels are not unique).
  const slotKey = chosen ? slotKeyAt(outputs, chosen.index) : null;

  // 2. Still the person's? A slot with no room question that is no longer
  // owed (the person answered it, or it was never theirs) has nothing left to
  // relay — and its hand-back dropped `askedBy` with the ask, so the identity
  // check below would fall to the roster and tell the asker "not yours" for
  // what is really "already answered".
  if (!question && slot && slot.owner !== "human") {
    return notOpen(slot.answer);
  }

  // 3. Whose it is: the asker's. RELAY FROM ANY AGENT (A8): another agent
  // of the owner (the session is floored on them above) may carry the
  // person's ANSWER to a question it names exactly (its id or `Q-<id8>`,
  // or its slot): the person answered wherever they were. The stakes rule
  // still holds: a commitment waits for the person's tap. Withdrawing stays
  // the asker's: only the agent that asked knows its need is gone.
  const mine = question
    ? question.agentUserId === p.agentUserId
    : slot?.askedBy
      ? slot.askedBy === p.agentUserId
      : (session.agentIds ?? []).includes(p.agentUserId);
  if (!mine && p.disposition !== "answered") return { status: "not_yours" };
  const now = p.now ?? new Date();
  const facts = await readRelayPodFacts(session.id, slot);

  if (p.disposition === "withdrawn") {
    return withdrawRelayedQuestion({
      ...p,
      workspaceId: session.workspaceId ?? null,
      now,
      question,
      slot,
      slotKey,
      facts,
    });
  }

  // A REFUSAL is the person's own tap for now (plan d717d6ac §3, phase 2
  // adds a relayed `declined` disposition): an agent cannot say "no" for them.
  if (isDeclinedValue(p.value)) {
    return {
      status: "ask_invalid",
      code: "wrong_door",
      message:
        "A refusal is the person's own answer: it cannot be relayed yet. Relay their words as an answer, or withdraw the question.",
    };
  }

  // 4. ANSWERED — the person's words first, WHOLE (ticket 2771d2bc): words
  // longer than the answer cap are kept as a document named on the answer
  // (`quoteDocumentId`), and the answer holds their start.
  const words = p.quote?.trim();
  if (!words) return { status: "quote_required" };
  const long = words.length > ASK_LIMITS.answerTextMaxChars;
  const quote = long
    ? clip(words, ASK_LIMITS.answerTextMaxChars, "head")
    : words;
  // Capped like the wire schema caps it: the stamp rides on the slot, and the
  // slot is echoed whole by every later `expectedOutputs` write, which parses
  // it at that bound.
  const surface = p.relaySurface?.trim().slice(0, RELAY_SURFACE_MAX_CHARS);
  const provenance: SlotAnswerProvenance = {
    via: "relayed",
    relayedBy: p.agentUserId,
    ...(surface ? { relaySurface: surface } : {}),
    quote,
  };
  // Written once the answer is known to land, just before it is stamped.
  const keepWholeWords = async () => {
    if (!long) return;
    provenance.quoteDocumentId = await storeWholeQuote({
      userId: p.userId,
      workspaceId: session.workspaceId ?? null,
      sessionId: session.id,
      about: slot?.label ?? question?.content ?? null,
      words,
    });
  };

  if (!slot) {
    // A slotless room question: words only, no ask to read a pick against.
    const resolved = resolveAnswer(null, p.value, p.text?.trim() || quote);
    if ("refused" in resolved) return resolved.refused;
    const text = resolved.text.trim().slice(0, SLOT_ANSWER_TEXT_MAX);
    await keepWholeWords();
    const answer = {
      // No message carries a relay: the stamp names the question it answers.
      messageId: question!.id,
      answeredBy: p.userId,
      answeredAt: now.toISOString(),
      text,
      ...provenance,
    };
    if (!(await claimQuestionAnswered(question!.id, answer))) {
      return { status: "not_open" };
    }
    return {
      status: "relayed",
      stakes: "routine",
      questionId: question!.id,
      expectedLabel: null,
      answer,
      handedBack: false,
    };
  }

  if (!isOpenAsk(slot)) return notOpen(slot.answer);
  const ask = effectiveSlotAsk(slot);
  const resolved = resolveAnswer(ask, p.value, p.text?.trim() || quote);
  if ("refused" in resolved) return resolved.refused;
  const text = resolved.text.trim().slice(0, ASK_LIMITS.answerTextMaxChars);
  if (!text) return { status: "empty_answer" };
  const param = paramValueFromAnswer(slot, resolved.value, text);
  if (param.status === "invalid") {
    return {
      status: "ask_invalid",
      code: "invalid_field",
      message: param.message,
    };
  }
  const seenAsk = askFingerprint(ask);
  await keepWholeWords();

  if (relayStakes({ slot, question, facts }) === "commitment") {
    const pendingRelay: SlotPendingRelay = {
      text,
      ...(resolved.value ? { value: resolved.value } : {}),
      relayedBy: p.agentUserId,
      ...(surface ? { relaySurface: surface } : {}),
      quote,
      ...(provenance.quoteDocumentId
        ? { quoteDocumentId: provenance.quoteDocumentId }
        : {}),
      relayedAt: now.toISOString(),
    };
    // Under the lock, on the SAME ask the words were read against — a re-ask
    // in between refuses rather than pre-filling the new question.
    const lock: {
      refused?: "unknown_label" | "already_done" | "retired" | "ask_changed";
    } = {};
    // The one interrupt a relay raises: the agent is stopped until the person
    // taps, and they may be nowhere near the pod. Owed with the stamp.
    let needsYou: OwedEvent | null = null;
    const stamped = await updateExpectedOutputsLocked(
      session.id,
      (current) => {
        const again = selectSlotToAnswer(current, slotKey ?? slot.label);
        if ("refused" in again) {
          lock.refused = again.refused;
          return null;
        }
        const live = current[again.index]!;
        if (!isOpenAsk(live)) return null;
        if (askFingerprint(effectiveSlotAsk(live)) !== seenAsk) {
          lock.refused = "ask_changed";
          return null;
        }
        return current.map((o, i) =>
          i === again.index ? { ...o, pendingRelay } : o
        );
      },
      {
        owe: async (tx) => {
          needsYou = await oweSessionNeedsYou(tx, {
            sessionId: session.id,
            byAgent: true,
            reason: { kind: "relay", slot: { ...slot, pendingRelay } },
          });
        },
      }
    );
    if (!stamped) return { status: lock.refused ?? "not_open" };
    await projectRoomAsksNow(session.id);
    await dispatchNeedsYou(needsYou);
    return {
      status: "awaiting_tap",
      stakes: "commitment",
      questionId: question?.id ?? null,
      expectedLabel: slot.label,
      pendingRelay,
    };
  }

  const answered = await answerExpectedOutput({
    sessionId: session.id,
    userId: p.userId,
    expectedLabel: slotKey ?? slot.label,
    text,
    messageId: question?.id ?? null,
    ...(question ? { question: question.content } : {}),
    ...(resolved.value ? { value: resolved.value } : {}),
    askFingerprint: seenAsk,
    provenance,
    requireOpenAsk: true,
    now,
  });
  // `no_pending_relay` answers a Confirm (`confirmsRelayAt`), which a relay
  // never sends; should it appear, the slot is no longer open to a relay.
  if (answered.status === "no_pending_relay") return { status: "not_open" };
  if (answered.status !== "answered") return answered;
  // The relaying agent has the answer: a blocked run's Wait on it is taken,
  // so it does not wake the agent again for words it carried itself.
  await endAnswerWakesWithoutWake(
    session.id,
    answered.expectedLabel,
    new Date(answered.answer.answeredAt),
    "answer_relayed"
  );
  await projectRoomAsksNow(session.id);
  const questionId = question?.id ?? null;
  return {
    status: "relayed",
    stakes: "routine",
    questionId,
    expectedLabel: answered.expectedLabel,
    answer: answered.answer,
    handedBack: answered.handedBack,
    ...(answered.decision ? { decision: answered.decision } : {}),
  };
}

/**
 * A slot a relay may speak to: owed to the person, unanswered, with no relay
 * already waiting for their tap. Pure.
 */
function isOpenAsk(slot: ExpectedOutput): boolean {
  return slot.owner === "human" && !slot.answer && !slot.pendingRelay;
}

/** WITHDRAWN — close the agent's own question; hand its slot back; record why. */
async function withdrawRelayedQuestion(p: {
  sessionId: string;
  /** The session's space: the withdraw's fact carries it, as every slot fact does. */
  workspaceId: string | null;
  userId: string;
  agentUserId: string;
  note?: string;
  now: Date;
  question: OpenQuestion | null;
  slot: ExpectedOutput | null;
  /** The key `slot` is re-found by under the lock. */
  slotKey: string | null;
  facts: RelayPodFacts;
}): Promise<RelaySessionAnswerResult> {
  const note = p.note?.trim().slice(0, ASK_LIMITS.promptMaxChars);
  if (!note) return { status: "note_required" };
  const owed = p.slot?.owner === "human";
  if (!p.question && !owed) return { status: "not_open" };
  if (
    withdrawKeepsPersonsStep({
      slot: owed ? p.slot : null,
      question: p.question,
      facts: p.facts,
    })
  ) {
    return { status: "persons_step" };
  }

  // ONE transaction: the question's close, the slot's hand-back and the
  // withdraw's event (durable-events E2, FULL), owed with them, so the
  // record commits iff the withdraw does. Delivered after commit.
  const closed: QuestionClosed = {
    reason: "withdrawn",
    at: p.now.toISOString(),
    by: p.agentUserId,
    note,
  };
  const slotName = owed && p.slot ? (p.slotKey ?? p.slot.label) : null;
  const expectedLabel = p.slot?.label ?? null;
  const stamps: RoomStamps = [];
  const done = await db.transaction(async (tx) => {
    // LOCK ORDER (F3): the session row FIRST, then the room's message, as
    // the correction and every slot write take them. Taking the message
    // first here while a correction holds the session and waits on the
    // message deadlocks the two.
    await tx
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(eq(focusSessions.id, p.sessionId))
      .for("update");
    let questionId: string | null = null;
    if (p.question) {
      if (!(await stampOpenQuestion(p.question.id, closed, tx, stamps))) {
        return null;
      }
      questionId = p.question.id;
    }
    // The agent's need is gone, so the person's turn on the slot is too: the
    // ONE hand-back (`stampUnblocked`) — never `retiredAt`, the deliverable
    // is still owed, now by the agent.
    const handedBack =
      slotName !== null &&
      (await updateExpectedOutputsLocked(
        p.sessionId,
        (current) => {
          const again = selectSlotToAnswer(current, slotName);
          if ("refused" in again || current[again.index]!.owner !== "human") {
            return null;
          }
          return stampUnblocked(current, slotRefAt(current, again.index));
        },
        { executor: tx }
      ));
    if (!questionId && !handedBack) return null;
    const event = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_QUESTION_WITHDRAW_ACTION,
      subjectId: p.sessionId,
      userId: p.userId,
      workspaceId: p.workspaceId,
      sessionId: p.sessionId,
      agentUserId: p.agentUserId,
      source: "api",
      data: {
        sessionId: p.sessionId,
        expectedLabel,
        questionId,
        withdrawnBy: p.agentUserId,
        note,
        handedBack,
        withdrawnAt: p.now.toISOString(),
      },
      delivery: "full",
    });
    return { questionId, handedBack, event };
  });
  if (!done) return { status: "not_open" };
  const { questionId, handedBack } = done;
  await dispatchOwed(done.event);
  tellRoomStamps(stamps);
  return {
    status: "withdrawn",
    questionId,
    expectedLabel,
    handedBack,
  };
}

// ── The person's "Not what I said" ──────────────────────────────────────────

export type CorrectRelayedAnswerResult =
  | { status: "not_found" | "unknown_label" | "already_done" | "retired" }
  /** Nothing relayed to correct: no pending relay, no unconfirmed relay. */
  | { status: "no_relayed_answer" }
  /** The session ended: its questions are closed and stay closed. */
  | { status: "session_ended" }
  | {
      status: "corrected";
      /** What was dropped: a relay waiting for the tap, or a relayed answer. */
      dropped: "pending" | "answer";
      expectedLabel: string | null;
      questionId: string | null;
      relayedBy: string;
      /** The question is the person's again (the slot is owed to them). */
      reopened: boolean;
      /**
       * The decision the dropped answer had decided, back to `proposed` with
       * the relay's words and the pick removed. `failed` is said, never
       * hidden: the correction stands, the decision still reads decided.
       */
      decision?:
        | { status: "reopened"; decisionId: string }
        | { status: "failed"; decisionId: string; reason: string };
    };

/** The newest card of the room about `label` that carries a waiting relay. */
async function pendingRelayQuestionId(
  channelId: string,
  label: string,
  executor: Pick<typeof db, "select">
): Promise<string | null> {
  const rows = await executor
    .select({ id: messages.id, metadata: messages.metadata })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channelId),
        drizzleSql`(${messages.metadata}->${ROOM_POST_META_KEY}) ? 'pendingRelay'`
      )
    )
    .orderBy(desc(messages.timestamp));
  const wanted = normalizeExpectedLabel(label);
  return (
    rows.find(
      (r) =>
        normalizeExpectedLabel(readRoomPostMeta(r.metadata)?.slotLabel) ===
        wanted
    )?.id ?? null
  );
}

/**
 * The ask a relayed answer was given to, rebuilt from its snapshot, to pose
 * it again. A confirm comes back closed (`allowOther: false`), a choose whole (minus
 * `allowOther`); a
 * form / provide / act snapshot does not keep its fields, so the slot is
 * re-asked in words. Pure.
 */
function askFromSnapshot(
  snapshot: SlotAskSnapshot | undefined
): SlotAsk | null {
  if (!snapshot) return null;
  const lookedAt = snapshot.lookedAt?.length
    ? { lookedAt: snapshot.lookedAt.map((r) => ({ ...r })) }
    : {};
  if (snapshot.mode === "confirm") {
    // The snapshot does not keep `allowOther`: a rebuilt yes/no stays CLOSED,
    // so a closed one (a decision's Accept/Reject, a plan approval) never
    // comes back taking words that its reader would take for a yes.
    return {
      mode: "confirm",
      allowOther: false,
      ...(snapshot.prompt ? { prompt: snapshot.prompt } : {}),
      ...lookedAt,
    };
  }
  if (snapshot.mode === "choose" && snapshot.options?.length) {
    return {
      mode: "choose",
      ...(snapshot.prompt ? { prompt: snapshot.prompt } : {}),
      options: snapshot.options.map((o) => ({ ...o })),
      ...lookedAt,
    };
  }
  return null;
}

/**
 * "NOT WHAT I SAID" — the person's correction of an answer an agent relayed.
 * Reached from the person's answer doors (`rejectRelayed`), addressing the
 * slot (`expectedLabel`) or a slotless room question (`questionId`).
 *
 *   - a relay WAITING for the tap (`pendingRelay`) is dropped from the slot
 *     and its question; the slot was never handed back and stays owed;
 *   - a ROUTINE relay already recorded (`via: 'relayed'`, never confirmed) is
 *     undone: the slot's answer is archived to `answerHistory` and the slot is
 *     the person's again with its ask re-posed (`stampBlocked`, the one
 *     re-ask); the room question's answer stamp is dropped, so it is open.
 *     The decision the relay decided goes back to `proposed`, its pick and
 *     the relay's words removed; the next answer decides it (the slot keeps
 *     `decisionId`).
 * A tap — including a confirmed relay — is never undone here, and an ENDED
 * session is never re-asked (`session_ended`).
 *
 * ONE event, `focus_session.relay_corrected.completed`, naming the relaying
 * agent (`relayedBy`): the count a scorecard reads.
 */
export async function correctRelayedAnswer(p: {
  sessionId: string;
  /** Owner floor AND the correcting person. */
  userId: string;
  expectedLabel?: string;
  questionId?: string;
  now?: Date;
}): Promise<CorrectRelayedAnswerResult> {
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, p.sessionId),
      eq(focusSessions.userId, p.userId)
    ),
    columns: {
      id: true,
      channelId: true,
      expectedOutputs: true,
      workspaceId: true,
      status: true,
      metadata: true,
    },
  });
  if (!session) return { status: "not_found" };
  // The close stamped its questions closed and retired its asks; re-asking
  // one now would make an ended session ask again, with nobody to go on.
  if (isTerminalSessionStatus(session.status)) {
    return { status: "session_ended" };
  }
  const now = p.now ?? new Date();
  // The correction's event (durable-events E2, FULL), OWED in the
  // correction's own transaction: it commits iff the correction does, and
  // is delivered at the end (its history row, then every reactor).
  let correctionOwed: OwedEvent | undefined;
  const oweCorrection = async (
    tx: Parameters<typeof oweEvent>[0],
    corrected: Extract<CorrectRelayedAnswerResult, { status: "corrected" }>
  ) => {
    correctionOwed = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_RELAY_CORRECT_ACTION,
      subjectId: session.id,
      userId: p.userId,
      workspaceId: session.workspaceId ?? null,
      sessionId: session.id,
      source: "api",
      data: {
        sessionId: session.id,
        expectedLabel: corrected.expectedLabel,
        questionId: corrected.questionId,
        dropped: corrected.dropped,
        relayedBy: corrected.relayedBy,
        correctedAt: now.toISOString(),
      },
      delivery: "full",
    });
  };

  let result: CorrectRelayedAnswerResult = { status: "no_relayed_answer" };
  let reopenDecisionId: string | null = null;
  // The room's stamps the correction drops, told once it is committed.
  const stamps: RoomStamps = [];
  if (p.expectedLabel?.trim()) {
    const outputs: ExpectedOutput[] = Array.isArray(session.expectedOutputs)
      ? (session.expectedOutputs as ExpectedOutput[])
      : [];
    const chosen = selectSlotToAnswer(outputs, p.expectedLabel);
    if ("refused" in chosen) return { status: chosen.refused };
    const label = outputs[chosen.index]!.label;
    const slotKey = slotKeyAt(outputs, chosen.index) ?? label;
    const lock: {
      dropped?: {
        kind: "pending" | "answer";
        relayedBy: string;
        questionId: string | null;
        decisionId?: string;
      };
    } = {};
    // ONE transaction: the slot's half, the room's half and the event.
    const corrected = await db.transaction(async (tx) => {
      await updateExpectedOutputsLocked(
        session.id,
        (current) => {
          const again = selectSlotToAnswer(current, slotKey);
          if ("refused" in again) return null;
          const live = current[again.index]!;
          if (live.pendingRelay) {
            lock.dropped = {
              kind: "pending",
              relayedBy: live.pendingRelay.relayedBy,
              questionId: null,
            };
            const { pendingRelay: _dropped, ...rest } = live;
            return current.map((o, i) => (i === again.index ? rest : o));
          }
          const answer = live.answer;
          if (
            answer?.via === "relayed" &&
            answer.relayedBy &&
            !answer.confirmedAt
          ) {
            lock.dropped = {
              kind: "answer",
              relayedBy: answer.relayedBy,
              questionId: answer.messageId,
              ...(live.decisionId ? { decisionId: live.decisionId } : {}),
            };
            // The one re-ask: archives the answer, hands the slot to the person.
            // No push: they are the one who just said "Not what I said".
            return stampBlocked(
              current,
              slotRefAt(current, again.index),
              live.blockedReason ?? "decision",
              answer.question ?? live.why ?? null,
              now,
              undefined,
              live.ask ?? askFromSnapshot(answer.askSnapshot)
            );
          }
          return null;
        },
        { executor: tx }
      );
      const hit = lock.dropped;
      if (!hit) return null;
      // The room half of the same stamp.
      let questionId: string | null = null;
      if (session.channelId) {
        if (hit.kind === "pending") {
          // The card's copy of the relay goes with the slot's (projector).
          questionId = await pendingRelayQuestionId(
            session.channelId,
            label,
            tx
          );
        } else if (
          hit.questionId &&
          (await dropRelayedQuestionStamp(hit.questionId, tx, stamps))
        ) {
          questionId = hit.questionId;
        }
      }
      const done = {
        status: "corrected" as const,
        dropped: hit.kind,
        expectedLabel: label,
        questionId,
        relayedBy: hit.relayedBy,
        reopened: true as const,
      };
      await oweCorrection(tx, done);
      return { done, decisionId: hit.decisionId ?? null };
    });
    if (!corrected) return { status: "no_relayed_answer" };
    reopenDecisionId = corrected.decisionId;
    result = corrected.done;
  } else if (p.questionId) {
    const found = await findSessionQuestion(session, p.questionId);
    const answer = found?.meta.answer;
    if (
      !found ||
      found.slotLabel ||
      answer?.via !== "relayed" ||
      !answer.relayedBy ||
      answer.confirmedAt
    ) {
      // A question that names a slot is corrected through its slot.
      return found?.slotLabel
        ? correctRelayedAnswer({ ...p, expectedLabel: found.slotLabel })
        : { status: "no_relayed_answer" };
    }
    const relayedBy = answer.relayedBy;
    const corrected = await db.transaction(async (tx) => {
      if (!(await dropRelayedQuestionStamp(found.id, tx, stamps))) {
        return null;
      }
      const done = {
        status: "corrected" as const,
        dropped: "answer" as const,
        expectedLabel: null,
        questionId: found.id,
        relayedBy,
        reopened: true as const,
      };
      await oweCorrection(tx, done);
      return done;
    });
    if (!corrected) return { status: "no_relayed_answer" };
    result = corrected;
  }
  if (result.status !== "corrected") return result;
  tellRoomStamps(stamps);
  await projectRoomAsksNow(session.id);

  // The relay decided the slot's decision; the person said it did not. Back
  // to undecided, through the decision door, until their own answer decides it.
  if (reopenDecisionId) {
    try {
      const { updateDecisionEntity } =
        await import("../decisions/decision-entity-door.js");
      const { decisionReopenedFromRelay } =
        await import("../decisions/decision-from-answer.js");
      const reopen = decisionReopenedFromRelay();
      await updateDecisionEntity(
        {
          userId: p.userId,
          workspaceId: session.workspaceId ?? null,
          sessionId: session.id,
        },
        reopenDecisionId,
        reopen.properties,
        reopen.deleteProperties
      );
      result = {
        ...result,
        decision: { status: "reopened", decisionId: reopenDecisionId },
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error(
        { err, sessionId: session.id, decisionId: reopenDecisionId },
        "relay correction: re-opening the decision the relay decided FAILED — it still reads decided"
      );
      result = {
        ...result,
        decision: { status: "failed", decisionId: reopenDecisionId, reason },
      };
    }
  }

  if (correctionOwed) await dispatchOwed(correctionOwed);
  return result;
}

/**
 * The ONE wording of a relay refusal, for both relay doors (MCP
 * `synap_relay_answer`, Hub `POST /focus-sessions/:id/answers/relay`). Each
 * sentence tells the agent what to do instead.
 */
export function describeRelayRefusal(
  result: Exclude<
    RelaySessionAnswerResult,
    { status: "relayed" | "awaiting_tap" | "withdrawn" }
  >,
  p: { sessionId: string; slotLabel?: string | null }
): {
  code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT" | "FORBIDDEN";
  message: string;
} {
  switch (result.status) {
    case "address_required":
      return {
        code: "BAD_REQUEST",
        message:
          "Name the question you relay: `messageId` (your room question) or `slotLabel`.",
      };
    case "no_such_question":
      return {
        code: "NOT_FOUND",
        message:
          "No agent question with that `messageId` (or `Q-<id8>`) in this session's room.",
      };
    case "not_open": {
      // Two shapes answer `not_open`: the relay's own (`answered` when it
      // knows the answer) and the slot answer's (AnswerSessionSlotResult).
      const answered = "answered" in result ? result.answered : undefined;
      return {
        code: "CONFLICT",
        message: !answered
          ? "That question is no longer open: it was answered, withdrawn, closed, or already waits for the person's tap."
          : answered.relayed
            ? `That question is no longer open: an agent already relayed its answer at ${answered.at}. Read it with synap_get_session.`
            : `That question is no longer open: the person already answered it at ${answered.at}, and a relay never overwrites their answer. Read it with synap_get_session.`,
      };
    }
    case "label_mismatch":
      return {
        code: "BAD_REQUEST",
        message: "`slotLabel` is not the slot that question is about.",
      };
    case "not_yours":
      return {
        code: "FORBIDDEN",
        message:
          "Only the agent that asked a question may withdraw it (a slot with no room question: an agent on the session). Any agent may relay the person's answer to it.",
      };
    case "quote_required":
      return {
        code: "BAD_REQUEST",
        message:
          "`quote` is required: the person's own words, verbatim — never a paraphrase.",
      };
    case "note_required":
      return {
        code: "BAD_REQUEST",
        message:
          "`note` is required: one line saying why the question is withdrawn.",
      };
    case "forbidden":
      return { code: "FORBIDDEN", message: result.reason };
    case "persons_step":
      return {
        code: "CONFLICT",
        message:
          "This question is a step only the person may take (a commitment, an approval, a grade or a secret), so it cannot be withdrawn. Leave it with them; if your work no longer needs it, say so in the room.",
      };
    default:
      return describeAnswerRefusal(result, p.slotLabel ?? "", p.sessionId);
  }
}

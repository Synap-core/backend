/**
 * Canonical IS auto-respond kickoff — the ONE path that makes the Intelligence
 * Service respond to a user message in a channel.
 *
 * Resolves the workspace's chat IS endpoint, then enqueues the A2AI_TRIGGER
 * pg-boss job. Extracted from the (previously inline-duplicated) threads.ts
 * postMessage / postMessagesBatch handlers so every caller — REST threads AND
 * the playbook executor (P3) — uses the SAME path, never a side-channel
 * reimplementation (a bare websocket broadcast does NOT enqueue the IS).
 *
 * IS-eligible channels: THREAD / AGENT_COLLAB / PERSONAL / RUN, and GROUP only
 * when the caller names the agent (`agentType`). PERSONAL channels
 * are pod-scoped (no workspaceId) — the IS resolves the user's default chat
 * service and runs the turn in personal context (workspaceId omitted, exactly
 * like the interactive `channels.sendMessage` path does for personal channels).
 * RUN channels are live process narration (capture, automation, …): system posts
 * progress; a user free-text flip must still enqueue a real agent turn.
 * Best-effort: the triggering message is already persisted; a failed trigger is
 * logged and swallowed. `triggerAutoRespond` returns true iff a job for this
 * message is queued: a send pg-boss deduplicated (`null`) still is, by the
 * earlier send. Its `report` callback says WHY no turn started
 * (`AutoRespondOutcome`): a caller that answers an agent (the MCP
 * `synap_post_message` `triggerAI`) reports it instead of a silent success.
 */

import {
  readStrictestSessionRule,
  type StrictestSessionRule,
} from "./session-governance.js";
import { db, eq, and } from "@synap/database";
import {
  channels,
  ChannelType,
  focusSessions,
  messages,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import type { RunToolProfile } from "@synap/intelligence-client";
import { resolveTurnPrincipal } from "../services/messaging/turn-principal.js";
import { conversationSessionWhere } from "../services/focus-sessions/session-room.js";

const logger = createLogger({ module: "trigger-auto-respond" });

/** Why a user message produced no agent turn (stable keys, never renamed). */
export type AutoRespondSkip =
  | "channel_not_found"
  | "group_room_not_summoned"
  | "channel_type_not_is_eligible"
  | "capture_part"
  | "enqueue_failed";

/** What the door did with a user message: a turn queued, or why not. */
export type AutoRespondOutcome =
  { status: "started" } | { status: "skipped"; reason: AutoRespondSkip };

type AutoRespondParams = Parameters<typeof startAutoRespond>[0];

/**
 * The one door, as a boolean: true iff a turn for this message is queued.
 * `report` receives the outcome with its reason (`AutoRespondOutcome`), for a
 * caller that must say why no turn started.
 */
export async function triggerAutoRespond(
  params: AutoRespondParams & {
    report?: (outcome: AutoRespondOutcome) => void;
  }
): Promise<boolean> {
  const { report, ...door } = params;
  const outcome = await startAutoRespond(door);
  report?.(outcome);
  return outcome.status === "started";
}

async function startAutoRespond(params: {
  channelId: string;
  userMessageId: string;
  content: string;
  /**
   * The principal whose message triggered the response (sourceAgentUserId).
   * LOAD-BEARING: the turn runs AS this summoner (`resolveTurnPrincipal`), not
   * as the room owner — pass the real author, never the owner on their behalf.
   */
  sourceUserId?: string | null;
  /** Active focus session ID for this channel — forwarded so the IS wakes up
   *  session-aware and tags all hub calls with X-Session-Id automatically. */
  focusSessionId?: string | null;
  /**
   * Specialist agent type for the A2AI/IS turn (e.g. workspace-builder).
   * Defaults to "meta" (orchestrator). Parallel dispatch_agent posts this in
   * message metadata so the background job is not always orchestrator.
   */
  agentType?: string | null;
  /**
   * Server-built per-turn context (the SAME `turnContext` contract the
   * interactive door forwards), e.g. the resolved `anchor` of a comment. Never
   * pass a client payload through unvalidated — see `anchored-comment-turn.ts`.
   */
  turnContext?: Record<string, unknown> | null;
  /**
   * Set ONLY by the doors that dispatch a playbook run's turn (the is-agent
   * kickoff and the automatic continuation): the run's declared tools, from
   * `resolveRunToolProfile`. The IS then gives the turn exactly `run.tools`
   * plus these verbs (plan 08e4fba7 decision 3). A person chatting in the run room is
   * not a run turn and gets the normal agent.
   */
  run?: RunToolProfile;
}): Promise<AutoRespondOutcome> {
  const channel = await db.query.channels.findFirst({
    where: eq(channels.id, params.channelId),
  });
  // A GROUP room (a session room — several humans + agents) is restraint-
  // first: an agent speaks only when SUMMONED. The caller summons by naming the
  // agent (`agentType`) — an @mention the routing engine resolved, an anchored
  // comment, a playbook is-agent step, a delegated output. An un-named trigger
  // (an agent's own post, a generic `triggerAI`) must never wake the room, so
  // the summon check lives HERE, in the one door, not at each caller.
  const summoned =
    typeof params.agentType === "string" && params.agentType.trim() !== "";
  const isEligibleType =
    channel?.channelType === ChannelType.THREAD ||
    channel?.channelType === ChannelType.AGENT_COLLAB ||
    channel?.channelType === ChannelType.PERSONAL ||
    channel?.channelType === ChannelType.RUN ||
    (channel?.channelType === ChannelType.GROUP && summoned);
  if (!channel || !isEligibleType) {
    const reason: AutoRespondSkip = !channel
      ? "channel_not_found"
      : channel.channelType === ChannelType.GROUP
        ? "group_room_not_summoned"
        : "channel_type_not_is_eligible";
    // LOUD ON PURPOSE. This returned a bare `false` with no log at all, and
    // only 2 of the 6 call sites read the return value — so a user message
    // that never became a turn produced NO error row, NO failed chat_turn, NO
    // history entry, and NO counter anywhere. `agentTurns.completed` only
    // counts turns the IS *started*, so a message dropped here is invisible to
    // that metric too: "the AI is thinking" and "your message went nowhere"
    // were indistinguishable, to the user AND to us.
    // Until every caller reads the boolean, this log is the only evidence the
    // drop happened. Keep it at `warn` and keep it distinguishable from the
    // catch below — the two silent paths have different causes and fixes.
    logger.warn(
      {
        channelId: params.channelId,
        userMessageId: params.userMessageId,
        channelType: channel?.channelType ?? null,
        reason,
      },
      "triggerAutoRespond skipped — user message will never produce an agent turn"
    );
    return { status: "skipped", reason };
  }
  // A capture clarification part (question / answer) is answered by the
  // capture door, never by an agent turn — whoever posted it. Defense in depth
  // behind `recordCapturePartMessage`, which never calls this door; it also
  // covers an anchored comment aimed at a question block.
  const triggering = await db.query.messages.findFirst({
    where: eq(messages.id, params.userMessageId),
    columns: { metadata: true },
  });
  const capturePart = (triggering?.metadata as { capturePart?: unknown } | null)
    ?.capturePart;
  if (capturePart !== undefined && capturePart !== null) {
    logger.warn(
      {
        channelId: params.channelId,
        userMessageId: params.userMessageId,
        reason: "capture_part",
      },
      "triggerAutoRespond skipped — a capture clarification part never produces an agent turn"
    );
    return { status: "skipped", reason: "capture_part" };
  }
  try {
    // WHO the turn runs as (founder decision D): the SUMMONER, never the room
    // owner on someone else's behalf. The IS turns this `userId` into its
    // X-Delegated-Operator-Id, i.e. the read floor and the governance operator
    // of every Hub call it makes — see `turn-principal.ts`. Owner flows (slot
    // answers, delegated outputs) pass the owner and are unchanged.
    const principal = await resolveTurnPrincipal({
      roomOwnerId: channel.userId,
      summonerId: params.sourceUserId,
    });
    // The room's own active session (found for the turn's principal only, so
    // a session found by its origin channel is that person's own), and the
    // session the poster's request belongs to (`focusSessionId`): the turn runs
    // in the STRICTER of the two, so an open poster never starts an unheld turn
    // in a room whose session asks first, and a run posting into a branch with
    // no session of its own keeps its rule (`stricterTurnSession`).
    const roomSessionId = (
      await db.query.focusSessions.findFirst({
        where: and(
          conversationSessionWhere(params.channelId, principal.userId),
          eq(focusSessions.status, "active")
        ),
        columns: { id: true },
        orderBy: (fs, { desc }) => [desc(fs.startedAt)],
      })
    )?.id;
    const resolvedFocusSessionId = await stricterTurnSession(
      params.focusSessionId,
      roomSessionId
    );
    const { resolveIntelligenceService } =
      await import("./intelligence-routing.js");
    const { getBoss, A2AI_TRIGGER_QUEUE, A2AI_TRIGGER_JOB_OPTIONS } =
      await import("@synap/jobs");
    const resolvedService = await resolveIntelligenceService({
      userId: principal.userId,
      // PERSONAL channels are pod-scoped (null) → undefined = user-default routing.
      workspaceId: channel.workspaceId ?? undefined,
      capability: "chat",
    });
    const jobId = await getBoss().send(
      A2AI_TRIGGER_QUEUE,
      {
        channelId: params.channelId,
        userMessageId: params.userMessageId,
        content: params.content,
        userId: principal.userId,
        workspaceId: channel.workspaceId,
        agentType:
          typeof params.agentType === "string" && params.agentType.trim()
            ? params.agentType.trim()
            : "meta",
        sourceAgentUserId: params.sourceUserId ?? null,
        focusSessionId: resolvedFocusSessionId,
        serviceUrl: resolvedService.endpoint,
        serviceApiKey: resolvedService.serviceApiKey,
        serviceId: resolvedService.serviceId,
        agentUserId: resolvedService.agentUserId,
        ...(params.turnContext ? { turnContext: params.turnContext } : {}),
        ...(params.run ? { run: params.run } : {}),
      },
      {
        ...A2AI_TRIGGER_JOB_OPTIONS,
        // Labels the job with its message. NOT a dedup: on this
        // standard-policy queue a bare key is unique under no index (pg-boss
        // 10.4.2), so a double-enqueue is two jobs; the turn ledger
        // (`chat_turns`, keyed on this id) is what makes it ONE IS turn
        // (A2AI_TRIGGER_JOB_OPTIONS says why there is no window).
        singletonKey: params.userMessageId,
      }
    );
    if (jobId === null) {
      // pg-boss inserted nothing (a conflicting job id); the bare
      // singletonKey never causes this on a standard queue.
      logger.info(
        { channelId: params.channelId, userMessageId: params.userMessageId },
        "triggerAutoRespond: pg-boss queued no job for this message"
      );
    }
    return { status: "started" };
  } catch (err) {
    // Same invisibility as the eligibility skip above, but a different cause:
    // the channel WAS eligible and the enqueue itself threw (IS resolution,
    // pg-boss). Carry `userMessageId` so a dropped message is traceable back to
    // the exact row the user sees sitting unanswered in their thread.
    logger.error(
      {
        err,
        channelId: params.channelId,
        userMessageId: params.userMessageId,
        reason: "enqueue_failed",
      },
      "triggerAutoRespond failed — user message will never produce an agent turn"
    );
    return { status: "skipped", reason: "enqueue_failed" };
  }
}

/** How strict a session's rule is: a trial, then asks first, then open. */
function ruleRank(rule: StrictestSessionRule): number {
  return rule.trial ? 2 : rule.forceProposeWrites ? 1 : 0;
}

/**
 * The session a turn runs in, of the poster's (`posted`) and the room's own
 * (`room`): the stricter rule wins; on a tie the poster's (the run that
 * posted keeps its session). A session that cannot be read asks first
 * (`readStrictestSessionRule`). Exported for its test.
 */
export async function stricterTurnSession(
  posted: string | null | undefined,
  room: string | undefined
): Promise<string | undefined> {
  if (!posted || !room || posted === room) return posted ?? room;
  const [p, r] = await Promise.all([
    readStrictestSessionRule([posted], { includeRequest: false }),
    readStrictestSessionRule([room], { includeRequest: false }),
  ]);
  return ruleRank(r) > ruleRank(p) ? room : posted;
}

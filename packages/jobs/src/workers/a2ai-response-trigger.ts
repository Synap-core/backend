/**
 * A2AI Response Trigger Worker
 *
 * Handles async A2AI response generation with retry semantics.
 * Queued via pg-boss when an external agent posts to an A2AI channel,
 * replacing the previous fire-and-forget approach.
 *
 * Retry policy: 3 attempts, 10s delay between retries, expires after 5 minutes.
 *
 * Self-contained: accepts pre-resolved service URL + API key in job data to
 * avoid a circular dependency between @synap/api and @synap/jobs. The IS
 * transport (fetch + Bearer auth + SSE drain) and the assistant-reply persist
 * are the SHARED primitives (requestHeadlessChatText in
 * @synap/intelligence-client, persistAssistantReply in @synap/database) that the
 * interactive `channels.sendMessage` path also builds on — one reader, one chain.
 *
 * Phase 2 (headless durable turns): mirrors channels.sendMessage's chat_turns
 * lifecycle without requiring a clientRequestId from Discord/threads. The
 * stable requestId is the trigger userMessageId (UUID) so pg-boss retries
 * reattach instead of double-creating. On success the assistant row gets
 * metadata.aiSteps when the stream carried step frames; on failure the turn
 * is finished as `failed` with a durable error string.
 *
 * A COMMITTED PARTIAL turn (provider died mid-stream, the IS committed the
 * text it had and closed the SSE normally) is finished as `failed` too, with
 * the assistant reply still persisted. It is NOT a completion: nothing in the
 * stream said "error", so before `drainISChatStream` surfaced `partialFailure`
 * this worker recorded a truncated answer as a durable success — the exact
 * blindness the interactive path already fixed.
 *
 * A headless failure has no live tab to stream an error frame to (unlike
 * channels.sendMessage's SSE `turnEnvelope("error")`), so once retries are
 * exhausted it raises an `agent.task_failed` notification instead — see
 * `notifyA2AIFailure`.
 */

import { randomUUID } from "node:crypto";
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import {
  requestHeadlessChatText,
  isRetryableHubError,
} from "@synap/intelligence-client";
import type {
  ISPartialFailure,
  RunToolProfile,
} from "@synap/intelligence-client";
import {
  and,
  chatTurns,
  ChatTurnStatus,
  db,
  eq,
  messages,
  persistAssistantReply,
  agentOverridesForTurn,
  claimRun,
  loadAgentDisplayName,
  drizzleSql,
  playbookRuns,
  stampMessagesSeenByAgent,
  RoutedSource,
  type AgentTurnOverrides,
} from "@synap/database";
import type { SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { createNotificationViaService } from "../utils/notification-creator.js";
import { runTurnPersisted } from "../utils/run-turn-persisted.js";

const logger = createLogger({ module: "a2ai-response-trigger" });

export interface A2AIResponseTriggerData {
  channelId: string;
  userMessageId: string;
  content: string;
  userId: string;
  /** null for PERSONAL (pod-scoped) channels — the IS runs personal context. */
  workspaceId: string | null;
  agentType: string;
  sourceAgentUserId: string;
  /** Active focus session ID — forwarded to the IS so the agent runs
   *  session-aware and tags all hub calls with X-Session-Id. */
  focusSessionId?: string | null;
  /** Server-built per-turn context (e.g. a comment's resolved `anchor`),
   *  forwarded verbatim as the IS `turnContext`. */
  turnContext?: Record<string, unknown> | null;
  /** Set when the turn works a playbook run: its declared tools, forwarded
   *  verbatim as the IS `run` (see `RunToolProfile`). */
  run?: RunToolProfile;
  /** Pre-resolved intelligence service URL */
  serviceUrl: string;
  /** Pre-resolved API key (decrypted) for the intelligence service */
  serviceApiKey: string;
  /** Pre-resolved service ID for attribution */
  serviceId: string;
  /** Per-human AI agent user ID */
  agentUserId?: string;
}

/**
 * pg-boss job options for A2AI response trigger.
 * `singletonKey` is set per-send to userMessageId (see trigger-auto-respond),
 * but on this standard-policy queue a bare key dedups NOTHING (pg-boss
 * 10.4.2 `src/plans.js`: only `singletonSeconds` sets the `singleton_on` that
 * `job_i4` indexes): a concurrent double-enqueue is two jobs. What keeps it
 * to ONE IS call is the turn ledger (`chat_turns`, keyed on the message id:
 * the handler skips a turn already running or answered). No
 * `singletonSeconds` on purpose: a window would also swallow the re-trigger
 * of a DROPPED turn (`ask-about-slot.ts`), which must run.
 */
export const A2AI_TRIGGER_JOB_OPTIONS: PgBoss.SendOptions = {
  retryLimit: 3,
  retryDelay: 10,
  expireInSeconds: 300,
};

export const A2AI_TRIGGER_QUEUE = "a2ai-response-trigger";

/**
 * SQL: an A2AI turn for the session `sessionId` is waiting in pg-boss or being
 * worked (read off pg-boss's own table, as `/health` does). A run whose turn
 * waits there has not been passed over: no worker could take it yet.
 */
export function a2aiTurnPendingIn(sessionId: SQL | AnyPgColumn): SQL {
  return drizzleSql`EXISTS (
    SELECT 1 FROM pgboss.job a2ai
    WHERE a2ai.name = ${A2AI_TRIGGER_QUEUE}
      AND a2ai.state IN ('created', 'retry', 'active')
      AND a2ai.data ->> 'focusSessionId' = ${sessionId}::text
  )`;
}

type DurableHeadlessTurn = typeof chatTurns.$inferSelect;

/**
 * Stable opening of the `chat_turns.error` text written for a COMMITTED
 * PARTIAL turn. Deliberately narrow: the crash-recovery path matches on it to
 * tell "assistant persisted, finish never ran" (recover → completed) apart
 * from "assistant persisted, but the answer was cut off" (leave failed).
 * Producer and consumer are both in this file — change them together.
 */
const PARTIAL_TURN_ERROR_PREFIX = "Response was cut off";

/**
 * Reserve (or reattach to) the durable chat_turn for this headless response.
 * requestId = userMessageId so retries of the same trigger never double-create.
 * User message is already persisted by the post path — we only claim the turn.
 */
async function createOrGetHeadlessChatTurn(input: {
  channelId: string;
  userId: string;
  userMessageId: string;
}): Promise<{ turn: DurableHeadlessTurn; created: boolean }> {
  const requestId = input.userMessageId;
  const assistantMessageId = randomUUID();

  const [created] = await db
    .insert(chatTurns)
    .values({
      channelId: input.channelId,
      userId: input.userId,
      requestId,
      userMessageId: input.userMessageId,
      assistantMessageId,
    })
    .onConflictDoNothing({
      target: [chatTurns.userId, chatTurns.requestId],
    })
    .returning();

  if (created) {
    return { turn: created, created: true };
  }

  const [existing] = await db
    .select()
    .from(chatTurns)
    .where(
      and(
        eq(chatTurns.userId, input.userId),
        eq(chatTurns.requestId, requestId)
      )
    )
    .limit(1);
  if (!existing) {
    throw new Error(
      "Could not load an idempotent headless chat turn after conflict"
    );
  }
  return { turn: existing, created: false };
}

async function finishHeadlessChatTurn(input: {
  turnId: string;
  status: "completed" | "failed";
  error?: string;
}): Promise<void> {
  await db
    .update(chatTurns)
    .set({
      status:
        input.status === "completed"
          ? ChatTurnStatus.COMPLETED
          : ChatTurnStatus.FAILED,
      // Always write the column so a retry that succeeds clears a prior failure.
      error: input.error ?? null,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(chatTurns.id, input.turnId));
}

/**
 * Same collapse window as the `agent.task_failed` producer in
 * `packages/api/src/routers/hub-protocol/rest/events.ts` (one flaky agent
 * must not spam every retry). Duplicated as a literal, not imported: that
 * producer lives in @synap/api, and @synap/jobs cannot depend on @synap/api
 * (api → jobs is the existing direction — see the file header).
 */

/**
 * Surface a terminal (no-more-retries) headless-turn failure as a durable
 * `agent.task_failed` notification — the SAME registered type the
 * interactive/automation paths already raise for an agent failure, so the
 * bell panel renders it with its existing icon/title/actions. This is the
 * Goes through the ONE write door, `NotificationService.create`, reached across
 * the api↔jobs boundary by the `registerNotificationCreator` IoC slot
 * (`utils/notification-creator.ts`). It used to insert the row directly, which
 * meant routing prefs, quiet hours and push never applied — and because
 * `routers/hub-protocol/rest/events.ts` raises the SAME type through the
 * service, `agent.task_failed` was PARTIALLY governed: muting it silenced
 * failures reported through the Hub REST door while headless turn failures kept
 * arriving. A switch that works sometimes reads as flakiness, not as a bug.
 *
 * The per-(scope, agentKey) 1h cooldown that used to live here as a hand-rolled
 * pre-insert SELECT is now declared on the type itself
 * (`dedupeWindowMs` on `agent.task_failed`), so it is one rule applying to every
 * producer instead of a copy per caller.
 *
 * Never throws: a failed turn is already recorded in `chat_turns`; losing the
 * notification on top of that must not turn a handled failure into a thrown one.
 */
async function notifyA2AIFailure(input: {
  userId: string;
  workspaceId: string | null;
  agentType: string;
  agentUserId?: string;
  turnId: string;
  errorMessage: string;
}): Promise<void> {
  try {
    const agentKey = input.agentUserId ?? input.agentType;
    const groupKey = input.workspaceId
      ? `${input.workspaceId}:agent.task_failed:${agentKey}`
      : `pod:${input.userId}:agent.task_failed:${agentKey}`;

    // Title/category/priority are NOT passed: they are the registry type's to
    // declare, and restating them here is how two producers of one type drift.
    // `{{agentName}}` / `{{errorMessage}}` fill the declared templates.
    // The agent's NAME, never its type token ("meta encountered an error").
    let agentName = input.agentType;
    try {
      agentName = await loadAgentDisplayName({
        agentUserId: input.agentUserId,
        agentType: input.agentType,
      });
    } catch {
      // a failed name lookup must not drop the alert: the type still names it
    }
    await createNotificationViaService({
      type: "agent.task_failed",
      userId: input.userId,
      workspaceId: input.workspaceId,
      sourceType: "agent",
      sourceId: input.turnId,
      groupKey,
      data: {
        agentName,
        errorMessage: input.errorMessage,
      },
    });
  } catch (err) {
    logger.warn(
      { err, turnId: input.turnId },
      "A2AI failure notification could not be written (non-fatal)"
    );
  }
}

/**
 * CAS-claim a previously-failed turn as running again so a pg-boss retry can
 * re-invoke the model. Returns true only if THIS worker won the claim.
 *
 * Mirrors `reopenChatTurn` in api/services/chat-turns/chat-turn-store.ts (D5).
 * Kept local: @synap/jobs must not import @synap/api (api → jobs dependency).
 */
async function reopenHeadlessChatTurn(turnId: string): Promise<boolean> {
  const [row] = await db
    .update(chatTurns)
    .set({
      status: ChatTurnStatus.RUNNING,
      error: null,
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(eq(chatTurns.id, turnId), eq(chatTurns.status, ChatTurnStatus.FAILED))
    )
    .returning({ id: chatTurns.id });
  return row != null;
}

/**
 * Call the intelligence hub and return full response text + optional steps.
 * Delegates the IS transport (fetch + Bearer auth + SSE drain) to the SSOT
 * `requestHeadlessChatText` — no raw fetch here. Headless turns use
 * priority:background so they yield FairSemaphore slots to live chat.
 */
async function callIntelligenceHub(
  serviceUrl: string,
  serviceApiKey: string,
  payload: {
    query: string;
    threadId: string;
    userId: string;
    // Omitted from the IS body when undefined (personal channels), matching
    // the interactive path — the IS then runs the turn in personal context.
    workspaceId?: string;
    agentType: string;
    sourceMessageId: string;
    focusSessionId?: string | null;
    agentUserId?: string;
    turnContext?: Record<string, unknown>;
    run?: RunToolProfile;
    agentOverrides?: AgentTurnOverrides | null;
  }
): Promise<{
  text: string;
  error: string | null;
  steps: unknown[];
  partialFailure: ISPartialFailure | null;
}> {
  const {
    text: finalText,
    error: streamError,
    steps,
    partialFailure,
  } = await requestHeadlessChatText(serviceUrl, serviceApiKey, {
    ...payload,
    priority: "background",
    collectSteps: true,
  });

  logger.info(
    {
      finalLen: finalText.length,
      streamError: streamError || undefined,
      stepCount: steps?.length ?? 0,
      // Raw provider prose stays HERE (diagnostic) and never reaches a user.
      partialFailure: partialFailure ?? undefined,
    },
    "A2AI SSE drained"
  );
  if (streamError && !finalText) {
    logger.error(
      { streamError },
      "A2AI IS stream returned error with no content"
    );
  }

  return {
    text: finalText,
    error: streamError,
    steps: steps ?? [],
    partialFailure: partialFailure ?? null,
  };
}

/**
 * Durable, operator-readable detail for a COMMITTED PARTIAL turn.
 *
 * Built from the CLASSIFIED evidence only (`code` / `status`). The IS's
 * `ProviderFailure.message` is documented as diagnostic, NOT user-facing copy
 * — it is logged at the drain site and deliberately not reproduced here, since
 * `chat_turns.error` is read back by surfaces a user can see.
 */
function describePartialTurn(failure: ISPartialFailure): string {
  const status =
    typeof failure.status === "number" ? `, HTTP ${failure.status}` : "";
  return `${PARTIAL_TURN_ERROR_PREFIX} — the model provider stopped responding mid-stream (${failure.code}${status}). The partial answer was delivered.`;
}

export async function handleA2AIResponseTrigger(
  job: PgBoss.JobWithMetadata<A2AIResponseTriggerData>
): Promise<void> {
  const {
    channelId,
    userMessageId,
    content,
    userId,
    workspaceId,
    agentType,
    serviceUrl,
    serviceApiKey,
    serviceId,
    agentUserId,
    sourceAgentUserId,
  } = job.data;

  logger.info(
    { channelId, userMessageId, retryCount: job.retryCount },
    "A2AI response trigger"
  );

  // Durable turn claim — requestId is the trigger message id (stable across
  // pg-boss retries) so we never double-create a turn for the same intent.
  const { turn, created } = await createOrGetHeadlessChatTurn({
    channelId,
    userId,
    userMessageId,
  });

  if (!created && turn.status === ChatTurnStatus.COMPLETED) {
    logger.info(
      { channelId, userMessageId, turnId: turn.id },
      "A2AI turn already completed — skipping"
    );
    return;
  }

  // Crash recovery first: assistant may already be durable while the turn
  // never finished (persist succeeded, finish failed). Covers running + failed.
  if (!created) {
    const existingAssistant = await db.query.messages.findFirst({
      where: eq(messages.id, turn.assistantMessageId),
      columns: { id: true },
    });
    if (existingAssistant) {
      // …unless a previous attempt ALREADY recorded a terminal failure with
      // its reason. That is what a committed-partial turn looks like: assistant
      // row present (a truncated answer was delivered) + status `failed` + a
      // durable reason. Blindly flipping it to `completed` here would erase the
      // one record that says the answer was cut off — re-introducing, on the
      // duplicate-job path, exactly the lie this worker no longer tells.
      if (
        turn.status === ChatTurnStatus.FAILED &&
        turn.error?.startsWith(PARTIAL_TURN_ERROR_PREFIX)
      ) {
        logger.info(
          { channelId, turnId: turn.id, error: turn.error },
          "A2AI turn already terminal with a recorded reason — leaving it as failed"
        );
        return;
      }
      await finishHeadlessChatTurn({
        turnId: turn.id,
        status: "completed",
      });
      logger.info(
        { channelId, turnId: turn.id, assistantId: turn.assistantMessageId },
        "A2AI assistant already persisted — turn marked completed"
      );
      return;
    }

    // Concurrent job while turn is still running with no assistant yet —
    // do not double-call IS. This ledger IS the guard: the queue's bare
    // singletonKey dedups nothing (see A2AI_TRIGGER_JOB_OPTIONS).
    if (turn.status === ChatTurnStatus.RUNNING) {
      logger.info(
        { channelId, userMessageId, turnId: turn.id },
        "A2AI turn already running — skipping"
      );
      return;
    }

    if (turn.status === ChatTurnStatus.FAILED) {
      const claimed = await reopenHeadlessChatTurn(turn.id);
      if (!claimed) {
        logger.info(
          { channelId, userMessageId, turnId: turn.id },
          "A2AI reopen lost CAS race — skipping"
        );
        return;
      }
    }
  }

  // The turn starts now: a run on this session waiting for Synap AI is
  // claimed by it (`queued` → `running`). Never thrown: a failed claim leaves
  // the run queued for the reaper to judge, never a lost turn.
  if (job.data.focusSessionId) {
    try {
      await claimRun(db, {
        where: and(
          eq(playbookRuns.sessionId, job.data.focusSessionId),
          drizzleSql`${playbookRuns.holder} ->> 'kind' = 'synap_ai'`
        ),
        holder: { kind: "synap_ai", id: agentUserId ?? null },
        reason: "Synap AI started its turn.",
      });
    } catch (err) {
      logger.warn(
        { err, channelId, focusSessionId: job.data.focusSessionId },
        "A2AI: the run's claim was not written"
      );
    }
  }

  let fullContent: string;
  let streamError: string | null = null;
  let aiSteps: unknown[] = [];
  let partialFailure: ISPartialFailure | null = null;
  // Read at RUN time, not enqueue time: a config edited while the job waited
  // applies. A failed read leaves it undefined so the IS reads it itself.
  const agentOverrides = await agentOverridesForTurn({
    userId,
    workspaceId,
    agentType,
  });
  try {
    const result = await callIntelligenceHub(serviceUrl, serviceApiKey, {
      query: content,
      threadId: channelId,
      userId,
      // null (personal) → undefined so JSON.stringify omits it from the IS body.
      workspaceId: workspaceId ?? undefined,
      agentType,
      sourceMessageId: userMessageId,
      focusSessionId: job.data.focusSessionId,
      agentUserId,
      ...(job.data.turnContext ? { turnContext: job.data.turnContext } : {}),
      ...(job.data.run ? { run: job.data.run } : {}),
      ...(agentOverrides !== undefined ? { agentOverrides } : {}),
    });
    fullContent = result.text;
    streamError = result.error;
    aiSteps = result.steps;
    partialFailure = result.partialFailure;
    // The turn ran with the person's message as its trigger: in a session's
    // room that is the "Seen by the agent" mark (`seen-by-agent.ts`). Once,
    // and only for a turn that ANSWERED (text, no error, nothing partial): a
    // call that failed, even one that resolved with its error, never read it.
    // Never thrown.
    if (
      job.data.focusSessionId &&
      result.text &&
      !result.error &&
      !result.partialFailure
    ) {
      try {
        await stampMessagesSeenByAgent({
          channelId,
          messageIds: [userMessageId],
          agentUserId: agentUserId ?? null,
        });
      } catch (err) {
        logger.warn(
          { err, channelId, userMessageId },
          "A2AI: the seen-by-agent mark was not stamped"
        );
      }
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    logger.error(
      { err, channelId, userMessageId, turnId: turn.id },
      "A2AI intelligence hub call failed"
    );
    await finishHeadlessChatTurn({
      turnId: turn.id,
      status: "failed",
      error: detail,
    });
    // Only rethrow when a retry could actually change the outcome. pg-boss
    // retries a thrown job (`retryLimit: 3`), so rethrowing a 4xx turned one
    // impossible request into FOUR — four identical rejections, four log
    // entries, and a user error delayed by the whole chain. The turn is
    // already recorded as failed above, so returning here loses nothing.
    if (!isRetryableHubError(err)) {
      logger.warn(
        { channelId, userMessageId, turnId: turn.id, detail },
        "A2AI hub call refused the request — not retrying (a replay cannot succeed)"
      );
      // Terminal — no retry will follow, so this is the one chance to surface it.
      // Status is verified (the transport stamped it), so name it honestly;
      // for anything unclassified, stay neutral about which side is at fault.
      await notifyA2AIFailure({
        userId,
        workspaceId,
        agentType,
        agentUserId,
        turnId: turn.id,
        errorMessage:
          typeof (err as { status?: unknown })?.status === "number"
            ? `The AI service rejected the request (${(err as { status: number }).status}).`
            : "The request to the AI service failed.",
      });
      return;
    }
    if (job.retryCount >= A2AI_TRIGGER_JOB_OPTIONS.retryLimit!) {
      // Last attempt exhausted — this failure will not be retried again.
      await notifyA2AIFailure({
        userId,
        workspaceId,
        agentType,
        agentUserId,
        turnId: turn.id,
        errorMessage: "The request to the AI service failed.",
      });
    }
    throw err; // transient — let pg-boss retry
  }

  if (!fullContent) {
    const detail =
      streamError ??
      (partialFailure
        ? describePartialTurn(partialFailure)
        : "A2AI response was empty — no content to persist");
    logger.warn(
      { channelId, userMessageId, turnId: turn.id, streamError },
      "A2AI response was empty — finishing turn as failed"
    );
    await finishHeadlessChatTurn({
      turnId: turn.id,
      status: "failed",
      error: detail,
    });
    if (job.retryCount >= A2AI_TRIGGER_JOB_OPTIONS.retryLimit!) {
      await notifyA2AIFailure({
        userId,
        workspaceId,
        agentType,
        agentUserId,
        turnId: turn.id,
        errorMessage: detail,
      });
    }
    // Throw so pg-boss can retry transient empty/error streams.
    throw new Error(detail);
  }

  try {
    const { assistantId } = await persistAssistantReply({
      assistantId: turn.assistantMessageId,
      channelId,
      userMessageId,
      triggerContent: content,
      content: fullContent,
      userId,
      metadata: {
        serviceId,
        a2ai: true,
        sourceAgentUserId,
        // Tool/thinking steps from the stream (mirrors channels.sendMessage +
        // Discord agent-turn provenance). Empty array when the stream had none.
        aiSteps,
        // Who the turn ran for: the steps' inputs and results are theirs.
        turnUserId: userId,
        intelligenceServiceId: serviceId,
        agentType,
      },
      // WHO SPOKE (`messageSpeakerIds`, `@synap-core/types/activity`): the
      // agent user this turn ran as. `userId` is the owner the agent acts for,
      // never the agent, so without this the reply stayed unnamed on the desk
      // and the phone. DIRECT, as an agent's own post (`postChannelMessage`).
      // No agent user resolved ⇒ nothing recorded: unnamed, never a guess.
      routed: agentUserId
        ? { teammateId: agentUserId, source: RoutedSource.DIRECT }
        : null,
    });

    // A COMMITTED PARTIAL is not a completion. The provider died mid-stream,
    // the IS committed the text produced so far and ended the SSE normally —
    // no `error` frame, so every signal this worker used to read said
    // "success". Recording it as `completed` is precisely the defect the
    // interactive path already fixed (the IS counts the same turn via
    // `recordAgentTurnFailed`); the headless ledger must agree with it.
    //
    // `failed` is the honest existing status — the turn did NOT complete —
    // and `chat_turns.status` accepts only running|completed|failed|cancelled,
    // so no new value is invented. The assistant reply is still persisted
    // above: the user DID receive a (truncated) answer, carrying the IS's own
    // "this response was cut off" note. Nothing is thrown, so pg-boss does not
    // retry — replaying would post a second, duplicate answer to the channel.
    if (partialFailure) {
      await finishHeadlessChatTurn({
        turnId: turn.id,
        status: "failed",
        error: describePartialTurn(partialFailure),
      });
      logger.error(
        {
          channelId,
          assistantId,
          serviceId,
          turnId: turn.id,
          stepCount: aiSteps.length,
          contentLength: fullContent.length,
          failure: partialFailure,
        },
        "A2AI response persisted PARTIALLY — provider died mid-stream, turn recorded as failed"
      );
      // Deliberately NO notifyA2AIFailure. `agent.task_failed` means the agent
      // produced nothing; here a visible answer landed in the channel with the
      // IS's own truncation note attached. Raising a bell entry that says the
      // task failed would contradict what the user can read, on a path that is
      // also not retried. Silence is not the alternative — the truncation is
      // stated in the message itself, and the ledger row carries the evidence.
      if (job.data.focusSessionId) {
        await runTurnPersisted({
          sessionId: job.data.focusSessionId,
          userMessageId,
        });
      }
      return;
    }

    await finishHeadlessChatTurn({
      turnId: turn.id,
      status: "completed",
    });
    if (job.data.focusSessionId) {
      await runTurnPersisted({
        sessionId: job.data.focusSessionId,
        userMessageId,
      });
    }

    logger.info(
      {
        channelId,
        assistantId,
        serviceId,
        turnId: turn.id,
        stepCount: aiSteps.length,
      },
      "A2AI response persisted"
    );
  } catch (err) {
    const detail =
      err instanceof Error ? err.message : "Could not persist the AI response";
    logger.error(
      { err, channelId, userMessageId, turnId: turn.id },
      "A2AI persist failed"
    );
    await finishHeadlessChatTurn({
      turnId: turn.id,
      status: "failed",
      error: detail,
    });
    if (job.retryCount >= A2AI_TRIGGER_JOB_OPTIONS.retryLimit!) {
      // The model DID answer here — this is a Synap-side save failure, not an
      // agent/IS fault, so say so rather than blaming "an error" on the agent.
      await notifyA2AIFailure({
        userId,
        workspaceId,
        agentType,
        agentUserId,
        turnId: turn.id,
        errorMessage: `The response could not be saved: ${detail}`,
      });
    }
    throw err;
  }
}

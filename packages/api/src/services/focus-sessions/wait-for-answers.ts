/**
 * waitForSessionAnswers — the bounded LONG-POLL over `listSessionAnswers`
 * (V1 gap G4). What `synap_wait_for_answer` and Hub
 * `GET /focus-sessions/:id/answers/wait` are built on.
 *
 * An agent the pod cannot wake (Claude Code, Codex, claude.ai) owes the person
 * a question, then has nothing to do until the answer lands. Without this it
 * ends its turn and never resumes. With it, the turn stays alive: the call
 * returns the moment an answer arrives, or a `timeout` with the cursor to
 * wait on again.
 *
 * CONTRACT (the CLI/MCP doors build on it):
 *   - same floor as the poll door (`listSessionAnswers`): owner-floored,
 *     missing and not-yours are the same `null`;
 *   - `since` is EXCLUSIVE, as in the poll; the result always carries a
 *     `nextSince` to pass back;
 *   - NO `since` = UNREAD, never "every answer so far": slot answers that
 *     carry no "Picked up" receipt yet (any age — an answer given while the
 *     agent was away still counts), and room-question answers newer than the
 *     moment the wait began. So a second ask never gets the first answer back
 *     as new. Stated limit: a SLOTLESS room answer given before the wait began
 *     is only seen with a `since` (e.g. the time the question was posted);
 *     without a receipt stamp (a person's read) slot answers stay unread;
 *   - `timeoutSeconds` is clamped to [1, {@link WAIT_MAX_SECONDS}]
 *     (default {@link WAIT_DEFAULT_SECONDS} — under common proxy idle limits);
 *   - `answered` returns the SAME page shape as the poll (typed `value`
 *     included), so a caller handles one shape either way;
 *   - a failed read THROWS — never a `timeout`, which a waiter would read as
 *     "no answer yet" and keep waiting on a broken pod.
 *
 * No busy loop: it sleeps until the session's row-change NOTIFY
 * (`onSessionChanged`, migration 0277) or a slow fallback poll
 * ({@link WAIT_FALLBACK_POLL_MS}) — the floor for a lost NOTIFY or a process
 * where the listener is not running. At most one read per wake.
 *
 * When `stampReceipt` is set (the reader is an AGENT), the slot answers it
 * returns get the "Picked up" receipt (`answer-pickup.ts`) — unless the caller
 * hung up (`signal` aborted), in which case nobody read them. A person's read
 * never stamps.
 *
 * WIDENED (the session change feed): {@link waitForSessionChanges} runs the
 * SAME loop over `listSessionChanges` — typed `answer` / `proposal_decided` /
 * `stage_moved` / `owner_message` events — when a caller asks for `events`;
 * without them the doors call this answer-only wait, unchanged. Both stamp the
 * calling conversation's runner row (`session-runners.ts`) when its client
 * named one (`X-Synap-Conversation`). Its scopes: one session, a conversation
 * ({@link waitForConversationChanges}), and a computer
 * ({@link waitForComputerWakes}, a computer's waker).
 */

import { createLogger } from "@synap-core/core";
import { windowMs } from "@synap-core/types/time";
import {
  listSessionAnswers,
  type SessionAnswersPage,
} from "./list-session-answers.js";
import { stampAnswersPickedUp } from "./answer-pickup.js";
import { onSessionChanged } from "../../utils/session-changed-listener.js";
import {
  listSessionChanges,
  type SessionChangeKind,
  type SessionChangesPage,
} from "./session-changes.js";
import { stampSessionRunner } from "./session-runners.js";
import {
  listConversationChanges,
  listSessionSetChanges,
  readSessionSetRows,
  type ConversationChangesPage,
} from "./conversation-changes.js";
import { WAKING_SESSION_CHANGE_KINDS } from "@synap-core/types/focus-sessions";
import { stampSessionMessagesRead } from "./session-inbox.js";
import { stampOwnerMessagesSeen } from "./owner-message-seen.js";
import { holdConversationFeed } from "./push-channel.js";

const logger = createLogger({ module: "wait-for-answers" });

export const WAIT_DEFAULT_SECONDS = 50;
/**
 * 90s: under the common 100s proxy idle limit. Codex CLI's default MCP tool
 * timeout is 60s — Codex callers pass ≤55 (said on the tool).
 */
export const WAIT_MAX_SECONDS = 90;
/**
 * The floor poll when no NOTIFY arrives: a SAFETY NET, not the recovery path.
 * The row NOTIFY wakes a wait at once, and every (re)LISTEN wakes every
 * waiter once (`wakeAllSessionWaiters`), so a NOTIFY lost while the listener
 * was down is re-read at reconnect. Left for this net: a change no NOTIFY
 * announces, and a process where the listener is not running.
 */
export const WAIT_FALLBACK_POLL_MS = windowMs("sessionWaitFallbackPoll");
/**
 * The conversation wait's floor poll. One read covers every session of the
 * conversation (up to 25, several queries each), so it polls twice less often
 * than a session wait; a NOTIFY on any of them still wakes it at once, and a
 * reconnect wakes it too. Cost: a change no NOTIFY announces (a proposal
 * decision) reaches a held wait within 60 s, and every new wait reads at once.
 */
export const CONVERSATION_FALLBACK_POLL_MS = windowMs(
  "conversationWaitFallbackPoll"
);
/**
 * The computer wait's floor poll: the waker's poll interval before it
 * long-polled (synap-cli `WAKER_INTERVAL_MS`). One read is the whole wake
 * list plus the set's changes, so a held wait reads no more often than the
 * polls it replaces; a NOTIFY on an offered session still wakes it at once.
 */
export const COMPUTER_FALLBACK_POLL_MS = 30_000;

export type WaitForAnswersResult =
  | ({ status: "answered" } & SessionAnswersPage)
  | {
      status: "timeout";
      sessionId: string;
      since: string | null;
      nextSince: string | null;
      waitedSeconds: number;
    };

export interface WaitForAnswersDeps {
  list?: typeof listSessionAnswers;
  subscribe?: typeof onSessionChanged;
  stamp?: typeof stampAnswersPickedUp;
  /** Presence of the calling conversation (`session-runners.ts`). */
  stampRunner?: typeof stampSessionRunner;
  /** The "Seen by the agent" mark on the owner messages it read (`owner-message-seen.ts`). */
  stampSeen?: typeof stampOwnerMessagesSeen;
  pollMs?: number;
  now?: () => number;
}

export type WaitForChangesResult =
  | ({ status: "changed" } & SessionChangesPage)
  | ({
      status: "timeout";
      waitedSeconds: number;
    } & Omit<SessionChangesPage, "events" | "hasMore">);

export interface WaitForChangesDeps extends Omit<WaitForAnswersDeps, "list"> {
  list?: typeof listSessionChanges;
  /** The coordination posts' read receipt (`session-inbox.ts`). */
  stampRead?: typeof stampSessionMessagesRead;
}

/** The room messages that carried these answers (an answer posts one). */
function answerMessageIds(
  answers: ReadonlyArray<{ messageId?: string | null }>
): string[] {
  return answers.flatMap((a) => (a.messageId ? [a.messageId] : []));
}

/** Stamp the "Seen by the agent" mark; a failure is logged, never thrown. */
async function markSeen(
  stampSeen: typeof stampOwnerMessagesSeen,
  p: { sessionId: string; userId: string; agentUserId?: string | null },
  messageIds: string[]
): Promise<void> {
  if (messageIds.length === 0) return;
  try {
    await stampSeen({
      sessionId: p.sessionId,
      userId: p.userId,
      agentUserId: p.agentUserId ?? null,
      messageIds,
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId },
      "wait_for_answer: seen-by-agent mark failed"
    );
  }
}

export function clampWaitSeconds(timeoutSeconds: number | undefined): number {
  if (timeoutSeconds === undefined || !Number.isFinite(timeoutSeconds)) {
    return WAIT_DEFAULT_SECONDS;
  }
  return Math.max(1, Math.min(WAIT_MAX_SECONDS, Math.floor(timeoutSeconds)));
}

interface WaitCommon {
  sessionId: string;
  /** The owner floor — same as the poll door (the operator for an agent key). */
  userId: string;
  since?: Date | null;
  timeoutSeconds?: number;
  limit?: number;
  /**
   * The acting agent, when an agent key calls: its read stamps the "Picked
   * up" receipt (unless `stampReceipt: false`) and names the runner's host.
   */
  agentUserId?: string | null;
  /** Aborted when the caller hangs up — stop waiting (one last read, then `timeout`). */
  signal?: AbortSignal;
  /**
   * Read once and return, never hold: a hit, else a `timeout` after 0 s with
   * the cursor. For an agent a push will wake (`push-channel.ts`, `will_wake`).
   */
  readOnce?: boolean;
}

/**
 * THE wait loop both doors share: subscribe, read, return on a hit, else sleep
 * on the session's NOTIFY (or the fallback poll) until the deadline. While a
 * conversation-named client holds it, the wait stamps that client's runner row
 * (`stampSessionRunner`, itself throttled to one write a minute) after the
 * first read proves the session readable, and again a minute later.
 */
async function waitLoop<P>(
  p: WaitCommon,
  deps: Pick<
    WaitForAnswersDeps,
    "subscribe" | "stampRunner" | "pollMs" | "now"
  >,
  /**
   * One read. `watch` subscribes more sessions to the wake: a read over a SET
   * (a conversation) calls it once it knows the set, BEFORE it reads their
   * changes, so a write landing during the read still wakes the wait.
   * `notified`: a session's NOTIFY ended the last sleep (or landed during the
   * last read), not the floor poll.
   */
  read: (
    startedAt: number,
    watch: (ids: readonly string[]) => void,
    notified: boolean
  ) => Promise<P | null>,
  isHit: (page: P) => boolean,
  onHit: (page: P) => Promise<void>,
  /** The sessions subscribed before the first read. */
  initial: readonly string[] = [p.sessionId]
): Promise<
  | { kind: "hit"; page: P }
  | { kind: "timeout"; page: P; waitedSeconds: number }
  | null
> {
  const subscribe = deps.subscribe ?? onSessionChanged;
  const stampRunner = deps.stampRunner ?? stampSessionRunner;
  const pollMs = deps.pollMs ?? WAIT_FALLBACK_POLL_MS;
  const now = deps.now ?? Date.now;

  const seconds = clampWaitSeconds(p.timeoutSeconds);
  const startedAt = now();
  const deadline = p.readOnce ? startedAt : startedAt + seconds * 1000;
  let runnerStampedAt: number | null = null;

  // Subscribe BEFORE the first read, so a write landing between the read and
  // the sleep still wakes us (no lost-wakeup window).
  let woken = false;
  let wakeResolve: (() => void) | null = null;
  const subscriptions = new Map<string, () => void>();
  const watch = (ids: readonly string[]) => {
    for (const id of ids) {
      if (subscriptions.has(id)) continue;
      subscriptions.set(
        id,
        subscribe(id, () => {
          woken = true;
          wakeResolve?.();
        })
      );
    }
  };
  watch(initial);

  try {
    for (;;) {
      const notified = woken;
      woken = false;
      const page = await read(startedAt, watch, notified);
      if (!page) return null;
      if (
        p.sessionId &&
        (runnerStampedAt === null ||
          now() - runnerStampedAt >= RUNNER_RESTAMP_MS)
      ) {
        runnerStampedAt = now();
        // Never fails the wait (the stamp logs its own failure).
        await stampRunner({
          sessionId: p.sessionId,
          ownerId: p.userId,
          agentUserId: p.agentUserId ?? null,
          waitOpenedAt: new Date(startedAt),
        });
      }
      if (isHit(page)) {
        await onHit(page);
        return { kind: "hit", page };
      }
      const remaining = deadline - now();
      if (remaining <= 0 || p.signal?.aborted) {
        return {
          kind: "timeout",
          page,
          waitedSeconds: Math.round((now() - startedAt) / 1000),
        };
      }
      if (woken) continue; // a change landed during the read — re-read now
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.min(pollMs, remaining));
        const onAbort = () => done();
        p.signal?.addEventListener("abort", onAbort, { once: true });
        function done() {
          clearTimeout(timer);
          p.signal?.removeEventListener("abort", onAbort);
          wakeResolve = null;
          resolve();
        }
        wakeResolve = done;
      });
    }
  } finally {
    for (const unsubscribe of subscriptions.values()) unsubscribe();
  }
}

/** Re-stamp a long wait's runner at most this often (the row throttles too). */
const RUNNER_RESTAMP_MS = 60_000;

export async function waitForSessionAnswers(
  p: WaitCommon & {
    /** The reader is an AGENT: stamp the "Picked up" receipt on what it reads. */
    stampReceipt?: boolean;
  },
  deps: WaitForAnswersDeps = {}
): Promise<WaitForAnswersResult | null> {
  const list = deps.list ?? listSessionAnswers;
  const stamp = deps.stamp ?? stampAnswersPickedUp;
  const stampSeen = deps.stampSeen ?? stampOwnerMessagesSeen;

  const out = await waitLoop<SessionAnswersPage>(
    p,
    deps,
    (startedAt) =>
      list({
        sessionId: p.sessionId,
        userId: p.userId,
        since: p.since ?? null,
        limit: p.limit,
        // No cursor = UNREAD (see the contract above).
        ...(p.since
          ? {}
          : { skipPickedUp: true, roomSince: new Date(startedAt) }),
      }),
    (page) => page.answers.length > 0,
    async (page) => {
      // A caller that hung up never read these — no receipt.
      if (p.stampReceipt && !p.signal?.aborted) {
        try {
          await stamp({ sessionId: p.sessionId, answers: page.answers });
        } catch (err) {
          // The answer reaching the agent outranks its receipt.
          logger.warn(
            { err, sessionId: p.sessionId },
            "wait_for_answer: picked-up receipt failed"
          );
        }
        await markSeen(stampSeen, p, answerMessageIds(page.answers));
      }
    }
  );
  if (!out) return null;
  if (out.kind === "hit") return { status: "answered", ...out.page };
  return {
    status: "timeout",
    sessionId: out.page.sessionId,
    since: out.page.since,
    nextSince: out.page.nextSince,
    waitedSeconds: out.waitedSeconds,
  };
}

/**
 * The session CHANGE FEED wait — `waitForSessionAnswers` widened to every
 * kind in `listSessionChanges` (`session-changes.ts` holds the event contract).
 * Same floor, same exclusive cursor, same clamp, same wake and fallback poll.
 *
 * `stampReceipt` keeps its meaning for the `answer` kind (an agent's read is
 * the "Picked up" moment) and extends it to `session_message` (the read
 * receipt, `sessionPost.readAt`); a WATCHER passes `false` — a PEEK that never
 * writes a receipt, so the agent's own later wait still gets both as unread.
 *
 * `knownStage` omitted = the stage at the wait's first read is the baseline,
 * so only a move DURING this wait is reported; pass `state.currentStage` back
 * to also catch a move between two waits.
 */
export async function waitForSessionChanges(
  p: WaitCommon & {
    kinds: ReadonlySet<SessionChangeKind>;
    knownStage?: string | null;
    /** The "Picked up" receipt on returned answers. A watcher passes false. */
    stampReceipt?: boolean;
  },
  deps: WaitForChangesDeps = {}
): Promise<WaitForChangesResult | null> {
  const list = deps.list ?? listSessionChanges;
  const stamp = deps.stamp ?? stampAnswersPickedUp;
  const stampRead = deps.stampRead ?? stampSessionMessagesRead;
  const stampSeen = deps.stampSeen ?? stampOwnerMessagesSeen;
  let knownStage = p.knownStage;

  const out = await waitLoop<SessionChangesPage>(
    p,
    deps,
    async (startedAt) => {
      const page = await list({
        sessionId: p.sessionId,
        userId: p.userId,
        kinds: p.kinds,
        since: p.since ?? null,
        limit: p.limit,
        knownStage,
        viewerAgentUserId: p.agentUserId ?? null,
        // No cursor = UNREAD answers + everything newer than the wait's start.
        ...(p.since
          ? {}
          : {
              skipPickedUp: true,
              roomSince: new Date(startedAt),
              floor: new Date(startedAt),
            }),
      });
      // No `knownStage`: the first read IS the baseline.
      if (page && knownStage === undefined) {
        knownStage = page.state.currentStage;
      }
      return page;
    },
    // Any event ends the wait, as before (`wake` is a verdict for clients, not
    // a filter: a read post or an own answer ends it too) EXCEPT an unverified
    // (asserted) fact: news the next page shows, never a doorbell.
    // `hasMore`: the page is one `limit` of a longer feed, so a keyed fact may
    // sit behind a flood of asserted ones; return it and let the next read see.
    (page) => page.hasMore || page.events.some((e) => e.trust !== "asserted"),
    async (page) => {
      const answers = page.events.flatMap((e) =>
        e.kind === "answer" ? [e.answer] : []
      );
      if (p.stampReceipt && !p.signal?.aborted && answers.length > 0) {
        try {
          await stamp({ sessionId: p.sessionId, answers });
        } catch (err) {
          logger.warn(
            { err, sessionId: p.sessionId },
            "wait_for_answer: picked-up receipt failed"
          );
        }
      }
      // The owner's messages it READ — what it typed, and its answers — get
      // the "Seen by the agent" mark: same moment, same rule (not a peek).
      if (p.stampReceipt && !p.signal?.aborted) {
        await markSeen(stampSeen, p, [
          ...page.events.flatMap((e) =>
            e.kind === "owner_message" ? [e.message.id] : []
          ),
          ...answerMessageIds(answers),
        ]);
      }
      // The coordination posts' READ RECEIPT — same moment, same rule: an
      // agent's read that is not a peek. A failed receipt never fails the read.
      const mail = page.events.flatMap((e) =>
        e.kind === "session_message" && !e.message.readAt
          ? [{ id: e.id, fromSessionId: e.from.sessionId }]
          : []
      );
      if (
        p.stampReceipt &&
        p.agentUserId &&
        !p.signal?.aborted &&
        mail.length > 0
      ) {
        try {
          await stampRead({
            sessionId: p.sessionId,
            userId: p.userId,
            agentUserId: p.agentUserId,
            messages: mail,
          });
        } catch (err) {
          logger.warn(
            { err, sessionId: p.sessionId },
            "wait_for_answer: session message read receipt failed"
          );
        }
      }
    }
  );
  if (!out) return null;
  if (out.kind === "hit") return { status: "changed", ...out.page };
  return {
    status: "timeout",
    sessionId: out.page.sessionId,
    since: out.page.since,
    nextSince: out.page.nextSince,
    state: out.page.state,
    waitedSeconds: out.waitedSeconds,
  };
}

export type WaitForConversationChangesResult =
  | ({ status: "changed" } & ConversationChangesPage)
  | ({
      status: "timeout";
      waitedSeconds: number;
    } & Omit<ConversationChangesPage, "events" | "hasMore">);

/**
 * The CONVERSATION change feed wait — {@link waitForSessionChanges} over every
 * session one agent conversation opened (`conversation-changes.ts` holds the
 * set and the contract). Same clamp, same exclusive cursor, same fallback
 * poll; it wakes on the NOTIFY of ANY session in the set, and re-reads the set
 * on every read, so a session opened mid-wait is watched from the next read
 * (its first change, at worst, from the fallback poll).
 *
 * ALWAYS A PEEK: it never stamps an answer "Picked up" or a message read — it
 * is a watcher's read (synap-bridge), and the agent doing the work still gets
 * both as unread from its own session wait. `runnerSessionId` (optional) is
 * the session whose runner row this wait keeps fresh: the watcher's bound one.
 */
export async function waitForConversationChanges(
  p: Omit<WaitCommon, "sessionId"> & {
    conversation: string;
    kinds: ReadonlySet<SessionChangeKind>;
    runnerSessionId?: string | null;
  },
  deps: Omit<WaitForChangesDeps, "list" | "stamp" | "stampRead"> & {
    list?: typeof listConversationChanges;
  } = {}
): Promise<WaitForConversationChangesResult> {
  const list = deps.list ?? listConversationChanges;
  const stampRunner = deps.stampRunner ?? stampSessionRunner;
  const now = deps.now ?? Date.now;
  let runnerStampedAt: number | null = null;
  // While held, this feed is the push channel of its bound session (once a
  // read showed it is one of the conversation's): an agent of the same
  // conversation waiting on that session is told `will_wake`.
  let releaseFeed: (() => void) | null = null;
  const out = await waitLoop<ConversationChangesPage>(
    // No session of its own: the runner is stamped below, once the read has
    // shown `runnerSessionId` is one of this conversation's sessions.
    { ...p, sessionId: "" },
    { ...deps, pollMs: deps.pollMs ?? CONVERSATION_FALLBACK_POLL_MS },
    async (startedAt, watch) => {
      const page = await list({
        userId: p.userId,
        conversation: p.conversation,
        // Subscribed between listing the set and reading it: no lost wake.
        onSessions: watch,
        kinds: p.kinds,
        since: p.since ?? null,
        limit: p.limit,
        viewerAgentUserId: p.agentUserId ?? null,
        ...(p.since
          ? {}
          : {
              skipPickedUp: true,
              roomSince: new Date(startedAt),
              floor: new Date(startedAt),
            }),
      });
      const runner = p.runnerSessionId;
      if (runner && !releaseFeed && page.sessions.some((s) => s.id === runner))
        releaseFeed = holdConversationFeed({
          userId: p.userId,
          conversation: p.conversation,
          boundSessionId: runner,
          kinds: p.kinds,
          // Never past its own deadline: a client that died mid-wait stops
          // counting then.
          holdMs: Math.max(
            0,
            startedAt + clampWaitSeconds(p.timeoutSeconds) * 1000 - now()
          ),
        });
      if (
        runner &&
        page.sessions.some((s) => s.id === runner) &&
        (runnerStampedAt === null ||
          now() - runnerStampedAt >= RUNNER_RESTAMP_MS)
      ) {
        runnerStampedAt = now();
        await stampRunner({
          sessionId: runner,
          ownerId: p.userId,
          agentUserId: p.agentUserId ?? null,
          waitOpenedAt: new Date(startedAt),
        });
      }
      return page;
    },
    // Any event ends the wait, as before (`wake` is a verdict for clients, not
    // a filter: a read post or an own answer ends it too) EXCEPT an unverified
    // (asserted) fact: news the next page shows, never a doorbell.
    // `hasMore`: the page is one `limit` of a longer feed, so a keyed fact may
    // sit behind a flood of asserted ones; return it and let the next read see.
    (page) => page.hasMore || page.events.some((e) => e.trust !== "asserted"),
    async () => {},
    []
  ).finally(() => releaseFeed?.());
  // `list` never answers null (an empty set is an empty page).
  if (!out) throw new Error("conversation change feed: no page");
  if (out.kind === "hit") return { status: "changed", ...out.page };
  const { page } = out;
  return {
    status: "timeout",
    scope: page.scope,
    conversation: page.conversation,
    sessions: page.sessions,
    since: page.since,
    nextSince: page.nextSince,
    notCovered: page.notCovered,
    waitedSeconds: out.waitedSeconds,
  };
}

/** A session a computer's waker is offered, as the wait reads it. */
export interface ComputerWakeSession {
  id: string;
  /** The agent it is handed to on this computer: the `wake` verdict's viewer. */
  agentUserId: string;
  /** A run of that agent is on it now: its own writes wake nothing here. */
  running: boolean;
  handedAt?: string;
  signalAt?: string | null;
}

/** One read of the wake list: the answer, or the refusal to return as is. */
export type ComputerWakeRead<L, F> =
  | {
      ok: true;
      list: L;
      wakesAgents: boolean;
      sessions: readonly ComputerWakeSession[];
    }
  | { ok: false; failure: F };

export type WaitForComputerWakesResult<L, F> =
  | {
      status: "changed" | "timeout";
      list: L;
      /** The exclusive cursor to pass back as `since` (pod clock). */
      nextSince: string;
      waitedSeconds: number;
    }
  | { status: "failed"; failure: F };

/** The ISO instant of a pod-clock time, null when it names none. */
function isoOf(t: string | null | undefined): string | null {
  if (!t) return null;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * The COMPUTER change feed wait (plan c9b5b7ac D2a): the change-feed
 * long-poll over the sessions a computer's waker is offered
 * (`GET /computers/me/wakes/wait`, the route owns who may call it and
 * builds the list; `read` is that list). It returns the list the moment it
 * has news for the waker, else the last list at the timeout. News, after the
 * exclusive cursor (`since`, else the wait's start):
 *   - a session's `signalAt` (new input for its agent) or `handedAt` (handed
 *     again) moved;
 *   - an event THE wake rule rings for that session's agent
 *     (`isWakeWorthy`, through the set feed: a PR merged, checks finished, a
 *     blocker ended, a pause the pod resumed...);
 *   - during this wait, the offer itself changed (a session handed or taken
 *     away, a run started or ended on one, the "Wakes agents" switch).
 * `nextSince` moves only to a time it saw (the newest of those marks and
 * events), as the feed's cursor does: a change recorded late is never
 * skipped. A failed read is returned at once (`failed`), never a timeout.
 *
 * Only the offered sessions nobody runs now carry news (a run on one hears
 * its own changes); it wakes on their NOTIFY, which re-reads only their
 * changes. The list itself (`read`: the roster, the hands, the runners, the
 * computer's switch) is re-read on the floor poll
 * ({@link COMPUTER_FALLBACK_POLL_MS}): a session handed, a signalAt moved or
 * the switch turned while it waits is seen at the next floor read. A caller
 * that hung up is not read again. Always a peek: it stamps no receipt.
 */
export async function waitForComputerWakes<L, F>(
  p: {
    /** The computer's person: the owner floor of the set's reads. */
    userId: string;
    since?: Date | null;
    timeoutSeconds?: number;
    signal?: AbortSignal;
    read: () => Promise<ComputerWakeRead<L, F>>;
  },
  deps: Pick<WaitForAnswersDeps, "subscribe" | "pollMs" | "now"> & {
    rows?: typeof readSessionSetRows;
    changes?: typeof listSessionSetChanges;
  } = {}
): Promise<WaitForComputerWakesResult<L, F>> {
  const rowsOf = deps.rows ?? readSessionSetRows;
  const changes = deps.changes ?? listSessionSetChanges;
  const now = deps.now ?? Date.now;
  const kinds = new Set(WAKING_SESSION_CHANGE_KINDS);
  let began = 0;
  let cursor: string | null = p.since ? p.since.toISOString() : null;
  let offered: string | null = null;
  let last: Extract<ComputerWakeRead<L, F>, { ok: true }> | null = null;
  type Page = {
    read: ComputerWakeRead<L, F>;
    news: boolean;
    next: string;
  };
  const out = await waitLoop<Page>(
    { ...p, sessionId: "" },
    { ...deps, pollMs: deps.pollMs ?? COMPUTER_FALLBACK_POLL_MS },
    async (startedAt, watch, notified) => {
      began = startedAt;
      const from = (cursor ??= new Date(startedAt).toISOString());
      // A caller that hung up gets its last list: no read, no lease stamp.
      if (last && p.signal?.aborted)
        return { read: last, news: false, next: from };
      // A NOTIFY re-reads only the set's changes; the list (roster, hands,
      // runners, the computer's switch) is re-read on the floor poll.
      const read = last && notified ? last : await p.read();
      if (!read.ok) return { read, news: true, next: from };
      last = read;
      // A session a run is on now is that run's to hear: only the others
      // carry news. Subscribed before their changes are read, so a write
      // landing during the read still wakes the wait.
      const idle = read.sessions.filter((s) => !s.running);
      watch(idle.map((s) => s.id));
      const offer = JSON.stringify([
        read.wakesAgents,
        read.sessions
          .map((s) => `${s.agentUserId}/${s.id}/${s.running}`)
          .sort(),
      ]);
      let news = offered !== null && offer !== offered;
      offered ??= offer;
      let next = from;
      const seen = (at: string | null) => {
        if (at && at > from) {
          news = true;
          if (at > next) next = at;
        }
      };
      // The agent each session is handed to reads its events (the first
      // agent, when two on this computer hold one session).
      const viewer = new Map<string, string>();
      for (const s of idle) {
        seen(isoOf(s.signalAt));
        seen(isoOf(s.handedAt));
        if (!viewer.has(s.id)) viewer.set(s.id, s.agentUserId);
      }
      const rows = await rowsOf({ userId: p.userId, ids: [...viewer.keys()] });
      const page = await changes({
        sessions: rows,
        userId: p.userId,
        kinds,
        since: new Date(from),
        viewerOf: (id) => viewer.get(id) ?? null,
      });
      let rang = false;
      for (const e of page.events) {
        if (!e.wake) continue;
        rang = true;
        seen(e.at);
      }
      // A full page that rang nothing: step the cursor over it, or a run of
      // quiet events would hide a ringing one behind it on every read.
      if (!rang && page.hasMore && page.nextSince) {
        news = true;
        if (page.nextSince > next) next = page.nextSince;
      }
      return { read, news, next };
    },
    (page) => page.news,
    async () => {},
    []
  );
  // `read` never answers null (a refusal is a page).
  if (!out) throw new Error("computer wake wait: no page");
  const { read, next } = out.page;
  if (!read.ok) return { status: "failed", failure: read.failure };
  return {
    status: out.kind === "hit" ? "changed" : "timeout",
    list: read.list,
    nextSince: next,
    waitedSeconds: Math.round((now() - began) / 1000),
  };
}

/**
 * resolveSessionPost — the ONE codec behind a COORDINATION POST: one agent's
 * typed message to another session (`intent`: blocked_on_you | handoff | done
 * | fyi | reply). Every write door that takes `intent` (MCP
 * `synap_post_message`, Hub `POST /threads/:id/messages`) calls this and
 * hands the result to the insert; no door builds the stamp itself. The stamp's shape and its reader live in
 * `@synap-core/types/agents` (session-post), so the readers (the change feed's
 * `session_message`, the continuation packet's `inbox`) cannot drift from it.
 *
 * What it decides, server-side only:
 *   - THE TARGET: `toSessionId` (owner-floored, like every session read) → its
 *     room (`ensureSessionChannel`), or the session whose room `channelId` is
 *     (`resolveRoomSession`). Both given ⇒ they must agree. A teammate's
 *     session is NOT_FOUND: v1 reaches the owner's own sessions only.
 *   - THE SENDER: an explicit `fromSessionId` the caller owns (one it does not
 *     own is REFUSED, never dropped), else the session bound to the request's
 *     client (`findClientSession` on the request client key). Never the
 *     "single unclaimed session" guess: a reply address that is a guess is
 *     worse than none. Never read from the body otherwise. Harness and
 *     conversation come from the client key the door verified.
 *   - THE WAKE (two agents can hold a conversation), stamped ONCE here so
 *     every reader agrees:
 *       · a post whose own intent is `fyi` or `done` NEVER wakes;
 *       · `blocked_on_you` and `handoff` may wake the target;
 *       · a post with a `cause` that is a message the TARGET sent to the
 *         sender (`isAnswerToTarget`) wakes the target, whatever that
 *         message's intent was. A post with a `cause` and no intent IS a
 *         `reply`, so an agent woken by a question answers its asker by
 *         naming it, and the asker's next answer wakes the other side again;
 *       · a post to oneself is refused, so it never wakes;
 *       · `done` CLOSES the conversation: a post whose cause is a `done`
 *         never wakes (`wakeHeld: conversation_done`);
 *       · CONVERSATION CEILING — every post stamps `rootId`: its cause's
 *         `rootId` (else the cause's id), or its own id when it has no
 *         cause. The wakes of one conversation are the `wake: true` rows with
 *         that `rootId`, so citing an OLD message as the cause cannot reset
 *         the count. At most {@link SESSION_POST_MAX_CHAIN_WAKES} per root;
 *         the next is delivered with `wake: false` (`wakeHeld: chain_limit`).
 *         A cause stored before `rootId` existed still counts: its ancestor
 *         walk is read too and the larger count wins;
 *       · FRESH GUARD — a wake-worthy post with NO cause has no root to
 *         count, so it is capped per pair: {@link SESSION_POST_FRESH_WAKE_LIMIT}
 *         per hour (`wakeHeld: fresh_limit`);
 *       · RATE GUARD — at most {@link SESSION_POST_WAKE_LIMIT} waking posts
 *         per (sender session, target session) per
 *         {@link SESSION_POST_WAKE_WINDOW_MINUTES} minutes; the next is
 *         delivered with `wake: false` (`wakeHeld: rate_limited`) and the
 *         sender's reply says so.
 *       · THE COUNT IS SERIALIZED: the three cap reads run in the SAME
 *         transaction as the insert ({@link ResolvedSessionPost.settle}),
 *         under `pg_advisory_xact_lock` on the ordered session pair and on
 *         the root, so two posts racing at count 7 produce one wake.
 *   A held wake is still DELIVERED: the post lands in the room, the feed and
 *   the inbox. Only the doorbell is off.
 *
 * A message is the NOTE, never the state, and never pushes the person's phone
 * (`notify-room-post.ts`) nor starts a pod-agent turn (it is never `triggerAI`).
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  channels,
  focusSessions,
  messages,
  and,
  eq,
  inArray,
  isNull,
  drizzleSql,
  findClientSession,
  getRequestClientKey,
} from "@synap/database";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { HOUR_MS, WEEK_MS } from "@synap-core/types/time";
import {
  SESSION_POST_INTENTS,
  SESSION_POST_META_KEY,
  SESSION_POST_REF_KINDS,
  SESSION_POST_REFS_MAX,
  isAnswerToTarget,
  isSessionPostIntent,
  isWakeWorthySessionPostIntent,
  readSessionPost,
  type SessionPostIntent,
  type SessionPostMeta,
  type SessionPostRef,
  type SessionPostRefKind,
} from "@synap-core/types/agents";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { channelVisibilityWhere } from "../../utils/channel-visibility.js";
import { ensureSessionChannel } from "../focus-sessions/ensure-session-channel.js";
import { requestClientKey } from "../focus-sessions/resolve-work-session.js";
import { parseRunnerClientKey } from "../focus-sessions/session-runners.js";
import { resolveRoomSession } from "./room-session.js";

/** Waking posts per (sender, target) session pair inside the window. */
export const SESSION_POST_WAKE_LIMIT = 3;
export const SESSION_POST_WAKE_WINDOW_MINUTES = 10;
/** Wakes one chain (a `cause` line back to its root) may cause in total. */
export const SESSION_POST_MAX_CHAIN_WAKES = 8;
/** Wake-worthy posts with NO cause one pair may send per hour. */
export const SESSION_POST_FRESH_WAKE_LIMIT = 10;
/** How far back a chain is followed: well past the ceiling, and a hard stop. */
const SESSION_POST_CHAIN_WALK_MAX = 256;
/** How far back one conversation root's wakes are counted (and a walk reads). */
const SESSION_POST_ROOT_WINDOW_SECONDS = Math.floor(WEEK_MS / 1000);
const SESSION_POST_FRESH_WINDOW_SECONDS = Math.floor(HOUR_MS / 1000);

/** A transaction of the one database. */
type Tx = Parameters<Parameters<(typeof db)["transaction"]>[0]>[0];

export interface SessionPostInput {
  /** The authenticated owner (an agent key's operator). */
  userId: string;
  /** The verified agent principal; a coordination post is an agent's. */
  agentUserId: string | undefined;
  intent: unknown;
  toSessionId?: unknown;
  /** The room the door was asked to post into, when it was. */
  channelId?: unknown;
  fromSessionId?: unknown;
  refs?: unknown;
  cause?: unknown;
}

export interface ResolvedSessionPost {
  /** Where the post goes: the target session's room. */
  channelId: string;
  /**
   * The stamp. Until {@link settle} runs it says `wake: false` with no root:
   * the caller MUST settle it in the insert's transaction and read `meta`
   * after (settle replaces it with the final stamp).
   */
  meta: SessionPostMeta;
  /**
   * Decide the wake and the root INSIDE the insert's transaction: take the
   * pair and root advisory locks, read the caps, stamp. `messageId` is the id
   * the insert will use (the root of a post with no cause). Returns the final
   * stamp, which is also `meta` from then on.
   */
  settle: (tx: Tx, messageId: string) => Promise<SessionPostMeta>;
}

const bad = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });

function optionalUuid(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string" || !isLikelyUUID(raw.trim())) {
    throw bad(
      field === "cause"
        ? "cause must be a message id (the feed event id)."
        : `${field} must be an id (UUID).`
    );
  }
  return raw.trim();
}

function parseRefs(raw: unknown): SessionPostRef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw bad("refs must be a list of {kind, id, label?}.");
  }
  if (raw.length > SESSION_POST_REFS_MAX) {
    throw bad(`refs takes at most ${SESSION_POST_REFS_MAX} entries.`);
  }
  return raw.map((r, i) => {
    const ref = (r ?? {}) as Record<string, unknown>;
    if (!(SESSION_POST_REF_KINDS as readonly unknown[]).includes(ref.kind)) {
      throw bad(
        `refs[${i}].kind must be one of ${SESSION_POST_REF_KINDS.join(", ")}.`
      );
    }
    if (typeof ref.id !== "string" || !isLikelyUUID(ref.id.trim())) {
      throw bad(`refs[${i}].id must be an id (UUID).`);
    }
    const label =
      typeof ref.label === "string" && ref.label.trim()
        ? ref.label.trim().slice(0, 500)
        : undefined;
    return {
      kind: ref.kind as SessionPostRefKind,
      id: ref.id.trim(),
      ...(label ? { label } : {}),
    };
  });
}

/** The target session + its room, under the owner floor. */
async function resolveTarget(
  userId: string,
  toSessionId: string | undefined,
  channelId: string | undefined
): Promise<{ sessionId: string; channelId: string }> {
  if (toSessionId) {
    const [target] = await db
      .select({
        id: focusSessions.id,
        workspaceId: focusSessions.workspaceId,
        goal: focusSessions.goal,
      })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, toSessionId), sessionReadableWhere({ userId }))
      )
      .limit(1);
    if (!target) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `Session ${toSessionId} not found.`,
      });
    }
    const room = await ensureSessionChannel({
      sessionId: target.id,
      userId,
      workspaceId: target.workspaceId,
      goal: target.goal,
    });
    if (!room) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `Session ${toSessionId} not found.`,
      });
    }
    if (channelId && channelId !== room) {
      throw bad(
        "channelId is not that session's room — pass toSessionId alone."
      );
    }
    return { sessionId: target.id, channelId: room };
  }
  if (!channelId) {
    throw bad("A coordination post needs toSessionId (the session it is for).");
  }
  const room = await resolveRoomSession(channelId);
  if (!room || room.userId !== userId) {
    throw bad(
      "This room belongs to none of your sessions — pass toSessionId (the session the message is for)."
    );
  }
  return { sessionId: room.id, channelId };
}

/** The sender's own session: explicit (owned) › this client's bound one › none. */
async function resolveSender(
  userId: string,
  agentUserId: string,
  fromSessionId: string | undefined
): Promise<string | null> {
  if (fromSessionId) {
    const [owned] = await db
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, fromSessionId),
          eq(focusSessions.userId, userId)
        )
      )
      .limit(1);
    if (!owned) {
      throw bad(
        `fromSessionId ${fromSessionId} is not one of your sessions — pass the session you are working in, or omit it.`
      );
    }
    return owned.id;
  }
  const clientKey = requestClientKey(agentUserId);
  if (!clientKey) return null;
  // A failed lookup THROWS (the post fails, the caller retries): "this client
  // has no session" and "could not look" are different facts.
  const bound = await findClientSession(userId, clientKey, { database: db });
  return bound?.id ?? null;
}

/** The coordination post the sender is replying to. */
async function readCause(
  userId: string,
  cause: string,
  fromSessionId: string | null
): Promise<SessionPostMeta> {
  const [row] = await db
    .select({ metadata: messages.metadata })
    .from(messages)
    .where(
      and(
        eq(messages.id, cause),
        isNull(messages.deletedAt),
        inArray(
          messages.channelId,
          db
            .select({ id: channels.id })
            .from(channels)
            .where(channelVisibilityWhere(userId))
        )
      )
    )
    .limit(1);
  const meta = row ? readSessionPost(row.metadata) : null;
  if (!meta) {
    throw bad(
      "cause must be the id of a session_message you received (the feed event id)."
    );
  }
  if (fromSessionId && meta.to.sessionId !== fromSessionId) {
    throw bad("cause was not addressed to your session.");
  }
  return meta;
}

/** The sender half of a pair filter: its session, or (bound to none) its agent. */
function senderIs(
  post: ReturnType<typeof drizzleSql>,
  p: { fromSessionId: string | null; agentUserId: string }
) {
  // A sender bound to no session is keyed by its agent principal instead.
  return p.fromSessionId
    ? drizzleSql`${post}->'from'->>'sessionId' = ${p.fromSessionId}`
    : drizzleSql`(${post}->'from'->>'sessionId') IS NULL AND ${post}->'from'->>'agentUserId' = ${p.agentUserId}`;
}

/**
 * Waking posts already sent on this pair: inside the rate window, or (fresh)
 * only the ones with no cause, or a wake-worthy intent, inside the hour.
 */
async function countPairWakes(
  tx: Tx,
  p: {
    channelId: string;
    toSessionId: string;
    fromSessionId: string | null;
    agentUserId: string;
    fresh: boolean;
  }
): Promise<number> {
  const post = drizzleSql`${messages.metadata}->${SESSION_POST_META_KEY}`;
  const since = p.fresh
    ? drizzleSql`${messages.timestamp} > now() - (${SESSION_POST_FRESH_WINDOW_SECONDS}::int * interval '1 second')`
    : drizzleSql`${messages.timestamp} > now() - (${SESSION_POST_WAKE_WINDOW_MINUTES}::int * interval '1 minute')`;
  const [row] = await tx
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(messages)
    .where(
      and(
        // Every post to the target lands in its room: the (channel, timestamp)
        // index bounds the scan to one room's last window.
        eq(messages.channelId, p.channelId),
        since,
        isNull(messages.deletedAt),
        drizzleSql`${post}->'to'->>'sessionId' = ${p.toSessionId}`,
        drizzleSql`(${post}->>'wake')::boolean IS TRUE`,
        // Fresh: no cause, or a wake-worthy post (a relay, or a stale cite
        // of a message that was not the target's): a true answer is not one.
        ...(p.fresh
          ? [
              drizzleSql`(${post}->>'cause' IS NULL OR ${post}->>'intent' in ('blocked_on_you', 'handoff'))`,
            ]
          : []),
        senderIs(post, p)
      )
    );
  return Number(row?.n ?? 0);
}

/**
 * Wakes one conversation has caused: the `wake: true` posts stamped with this
 * `rootId`, inside {@link SESSION_POST_ROOT_WINDOW_SECONDS}. A post lands in a
 * session room of the owner, so the read is the owner's session rooms x the
 * existing (channel, timestamp) index: no new index.
 */
async function countRootWakes(
  tx: Tx,
  userId: string,
  rootId: string
): Promise<number> {
  const post = drizzleSql`${messages.metadata}->${SESSION_POST_META_KEY}`;
  const [row] = await tx
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(messages)
    .where(
      and(
        inArray(
          messages.channelId,
          tx
            .select({ id: focusSessions.channelId })
            .from(focusSessions)
            .where(
              and(
                eq(focusSessions.userId, userId),
                drizzleSql`${focusSessions.channelId} IS NOT NULL`
              )
            )
        ),
        drizzleSql`${messages.timestamp} > now() - (${SESSION_POST_ROOT_WINDOW_SECONDS}::int * interval '1 second')`,
        isNull(messages.deletedAt),
        drizzleSql`${post}->>'rootId' = ${rootId}`,
        drizzleSql`(${post}->>'wake')::boolean IS TRUE`
      )
    );
  return Number(row?.n ?? 0);
}

/**
 * Wakes along the ANCESTORS of `cause` (the posts from `cause` back to the
 * chain's first, with `wake: true`): the count for a row stored before
 * `rootId` existed. One recursive read bounded by
 * {@link SESSION_POST_CHAIN_WALK_MAX} steps and the root window. A stored
 * `cause` that is not a uuid ends the walk instead of throwing.
 */
async function countAncestorWakes(tx: Tx, cause: string): Promise<number> {
  const link = drizzleSql`m.metadata->${SESSION_POST_META_KEY}`;
  const guarded = drizzleSql`case when c.cause ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then c.cause::uuid end`;
  const res = await tx.execute(drizzleSql`
    with recursive chain(id, cause, woke, depth) as (
      select m.id, ${link}->>'cause', coalesce((${link}->>'wake')::boolean, false), 1
        from messages m
       where m.id = ${cause}::uuid and m.deleted_at is null
      union all
      select m.id, ${link}->>'cause', coalesce((${link}->>'wake')::boolean, false), c.depth + 1
        from messages m
        join chain c on m.id = ${guarded}
       where m.deleted_at is null
         and m.timestamp > now() - (${SESSION_POST_ROOT_WINDOW_SECONDS}::int * interval '1 second')
         and c.depth < ${SESSION_POST_CHAIN_WALK_MAX}
    )
    select count(*) filter (where woke)::int as n from chain
  `);
  const rows = (res as unknown as { rows?: Array<{ n: number | string }> })
    .rows;
  return Number(rows?.[0]?.n ?? 0);
}

/** Wake-lock key text: stable for an ordered pair, never a uuid cast to text. */
function pairLockKey(a: string, b: string): string {
  return `session-post-pair|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
}

export async function resolveSessionPost(
  input: SessionPostInput
): Promise<ResolvedSessionPost> {
  if (!input.agentUserId) {
    throw bad(
      "intent is for an agent's message to another session; a person's post has none."
    );
  }
  if (
    input.intent !== undefined &&
    input.intent !== null &&
    !isSessionPostIntent(input.intent)
  ) {
    throw bad(`intent must be one of ${SESSION_POST_INTENTS.join(", ")}.`);
  }
  const citedCause = optionalUuid(input.cause, "cause");
  const intent: SessionPostIntent = isSessionPostIntent(input.intent)
    ? input.intent
    : citedCause
      ? "reply"
      : "fyi";
  const toSessionId = optionalUuid(input.toSessionId, "toSessionId");
  const channelId = optionalUuid(input.channelId, "channelId");
  const fromSessionIdArg = optionalUuid(input.fromSessionId, "fromSessionId");
  const refs = parseRefs(input.refs);

  const target = await resolveTarget(input.userId, toSessionId, channelId);
  const fromSessionId = await resolveSender(
    input.userId,
    input.agentUserId,
    fromSessionIdArg
  );
  if (fromSessionId === target.sessionId) {
    throw bad(
      "That is your own session — post to its room with channelId and no intent."
    );
  }
  const answered = citedCause
    ? await readCause(input.userId, citedCause, fromSessionId)
    : null;
  const cause = citedCause;
  const answersTarget = isAnswerToTarget(answered, {
    fromSessionId,
    toSessionId: target.sessionId,
  });
  const hop = answered ? answered.hop + 1 : 0;

  // `done` closes the conversation: nothing that cites it wakes anyone.
  const closed = answered?.intent === "done";
  const mayWake =
    !closed &&
    intent !== "fyi" &&
    intent !== "done" &&
    (isWakeWorthySessionPostIntent(intent) || answersTarget);
  // A wake-worthy post is checked against the pair's fresh cap unless it is a
  // true answer to its target: citing some other old message (a relay keeps
  // its root and its conversation cap) must not skip the hourly pair cap.
  const checkFresh =
    !cause || (!answersTarget && isWakeWorthySessionPostIntent(intent));

  const runner = parseRunnerClientKey(getRequestClientKey());
  const base: SessionPostMeta = {
    intent,
    from: {
      sessionId: fromSessionId,
      agentUserId: input.agentUserId,
      harness: runner?.harness ?? null,
      conversationId: runner?.conversationId ?? null,
    },
    to: { sessionId: target.sessionId },
    ...(refs.length ? { refs } : {}),
    ...(cause ? { cause } : {}),
    hop,
    wake: false,
    ...(closed && intent !== "fyi" && intent !== "done"
      ? { wakeHeld: "conversation_done" as const }
      : {}),
  };
  const agentUserId = input.agentUserId;
  const resolved: ResolvedSessionPost = {
    channelId: target.channelId,
    meta: base,
    settle: async (tx, messageId) => {
      const rootId = cause ? (answered?.rootId ?? cause) : messageId;
      const stamped: SessionPostMeta = { ...base, rootId };
      if (!mayWake) {
        resolved.meta = stamped;
        return stamped;
      }
      // Serialize every post of this pair, and of this conversation, so two
      // racing posts cannot both read the count below the cap. Pair first,
      // root second, always (no cycle between two posts).
      const sender = fromSessionId ?? `agent:${agentUserId}`;
      await tx.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${pairLockKey(sender, target.sessionId)}))`
      );
      await tx.execute(
        drizzleSql`select pg_advisory_xact_lock(hashtext(${`session-post-root|${rootId}`}))`
      );
      const pair = {
        channelId: target.channelId,
        toSessionId: target.sessionId,
        fromSessionId,
        agentUserId,
      };
      let wakeHeld: SessionPostMeta["wakeHeld"];
      if (cause) {
        // Both reads, the larger wins: the root count (a cause stamped with
        // `rootId` and its descendants) and the ancestor walk (a legacy row).
        const walked = await countAncestorWakes(tx, cause);
        const counted = await countRootWakes(tx, input.userId, rootId);
        if (Math.max(counted, walked) >= SESSION_POST_MAX_CHAIN_WAKES) {
          wakeHeld = "chain_limit";
        }
      }
      if (
        checkFresh &&
        !wakeHeld &&
        (await countPairWakes(tx, { ...pair, fresh: true })) >=
          SESSION_POST_FRESH_WAKE_LIMIT
      ) {
        wakeHeld = "fresh_limit";
      }
      if (
        !wakeHeld &&
        (await countPairWakes(tx, { ...pair, fresh: false })) >=
          SESSION_POST_WAKE_LIMIT
      ) {
        wakeHeld = "rate_limited";
      }
      const final: SessionPostMeta = wakeHeld
        ? { ...stamped, wakeHeld }
        : { ...stamped, wake: true };
      resolved.meta = final;
      return final;
    },
  };
  return resolved;
}

/** The rule, in the words a held or unwoken delivery carries. */
const WAKE_RULE =
  "A message wakes its target when it is blocked_on_you or handoff, or when it replies (cause) to a message that session sent to you; fyi and done never wake, and nothing that replies to a done wakes. Caps: " +
  `${SESSION_POST_WAKE_LIMIT} wakes per session pair per ${SESSION_POST_WAKE_WINDOW_MINUTES} minutes, ${SESSION_POST_MAX_CHAIN_WAKES} per conversation, ${SESSION_POST_FRESH_WAKE_LIMIT} fresh (no cause) per pair per hour.`;

/**
 * The sentence a sender's reply carries when its post was delivered WITHOUT
 * waking anyone — `undefined` when it woke, or was never meant to (an `fyi` or
 * `done`). It states the rule and which guard held the wake.
 */
export function sessionPostDeliveryNote(
  meta: SessionPostMeta
): string | undefined {
  const inbox = "It reads this in its inbox at its next turn.";
  if (meta.wakeHeld === "rate_limited") {
    return `Delivered without waking that session: the per-pair cap held it (${SESSION_POST_WAKE_LIMIT} messages already woke it from yours in the last ${SESSION_POST_WAKE_WINDOW_MINUTES} minutes). ${WAKE_RULE} ${inbox}`;
  }
  if (meta.wakeHeld === "chain_limit") {
    return `Delivered without waking that session: the per-chain ceiling held it (this conversation already woke ${SESSION_POST_MAX_CHAIN_WAKES} times, however old the message you cite). ${WAKE_RULE} ${inbox}`;
  }
  if (meta.wakeHeld === "fresh_limit") {
    return `Delivered without waking that session: the fresh-message cap held it (${SESSION_POST_FRESH_WAKE_LIMIT} messages with no cause already woke it from yours in the last hour). To answer one of its messages, pass cause. ${WAKE_RULE} ${inbox}`;
  }
  if (meta.wakeHeld === "conversation_done") {
    return `Delivered without waking that session: the message you cite is a done, which closes the conversation. To start new work, send a fresh blocked_on_you or handoff with no cause. ${WAKE_RULE} ${inbox}`;
  }
  if (meta.wakeHeld === "hop_limit") {
    return `Delivered without waking that session: an older one-wake-per-chain limit held it. ${WAKE_RULE} ${inbox}`;
  }
  if (meta.intent === "reply" && !meta.wake) {
    return `Delivered without waking that session: this reply's cause is not a message that session sent to you (or you are bound to no session, so it cannot show that). Pass cause = the id of its message to your session and fromSessionId = your session. ${WAKE_RULE} ${inbox}`;
  }
  return undefined;
}

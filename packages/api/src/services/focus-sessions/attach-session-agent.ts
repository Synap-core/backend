/**
 * attachSessionAgent — the ONE append-only door onto `focus_sessions.agentIds`
 * (and its counterpart `detachSessionAgent`, which takes ONE agent off).
 *
 * WHY IT HAS TO EXIST. Every writer of that column REPLACES it wholesale at
 * create time — `create-session.ts`, `open-run-session.ts`, the playbook
 * lifecycle and run paths, and the `focus_session/create` executor all seed it
 * from a caller-supplied array — and the two update doors (tRPC
 * `focusSessions.update`, Hub `PATCH /focus-sessions/:id`) also assign it
 * wholesale. NOTHING appends. So the column is an INVITE LIST, not a roster: an
 * agent that joins a session already in flight can never be recorded in it, and
 * an agent nobody named up front leaves the list empty however much work it does.
 *
 * That is why `focusSessions.get` derives its `participants` from the proposals
 * filed against the session instead. The derivation stays authoritative — it is
 * evidence of work, and this column is a declaration of intent — but a
 * declaration with no append door is a declaration nobody can ever make after
 * the first instant, which is the severance this door closes.
 *
 * SHAPE — deliberately `FacetRepository.attach`'s:
 *   - IDEMPOTENT. Attaching an agent already on the list is a success that
 *     wrote nothing (`added: false`), never an error and never a duplicate.
 *   - ARRAY-UNIQUE. The read-modify-write happens inside a row-locked
 *     transaction, so two concurrent attaches cannot both read the pre-state
 *     and clobber each other (the TOCTOU `update-session.ts` already guards its
 *     own JSONB RMW against).
 *   - OWNER-FLOORED. `focus_sessions` is owner-private and carries no
 *     `VisibilityRule`, so the floor is an explicit `userId` predicate on the
 *     load — the SAME instrument `session-blocked-by.ts`, `session-outputs.ts`
 *     and `update-session.ts` use, and the reason none of them reach for
 *     `assertWorkspaceWrite` (there is no workspace-shaped access question to
 *     ask about a row only its owner can see). A session that is missing and a
 *     session that is not yours are indistinguishable on purpose.
 *
 * ROOM ROSTER. When the session has a room, the agent is also enrolled on its
 * roster (`enrollRoomMember`, idempotent) inside the SAME locked transaction:
 * session rooms are GROUP rooms where an agent answers only when @-mentioned,
 * and a mention routes only to a roster member — staffing a session with an
 * agent the room cannot summon would be the same severance one level down.
 * Enrolled even when the agent was already on the list (`added: false`), so a
 * room minted before its roster existed heals on the next attach.
 *
 * SETTLES THE HAND-OFF. An agent on the list makes every pending hand-off of
 * it to this session moot, whichever door put it there (a person adding it
 * directly never passed through the hand-off proposal): they are EXPIRED in the
 * same transaction (`retireProposalsSatisfiedBy`, fact `agent_attached`, ticket 5de7efaa),
 * except the hand-off being approved right now (`viaProposalId`).
 *
 * OWES THE HAND-OFF. An agent put on the list, or handed again in another
 * role, owes ONE `focus_session.agent_handed` fact in the same locked
 * transaction (`oweEvent`, delivery "full"): it commits iff the hand does,
 * and a lead, a reaction or a Wait can act on it instead of polling the
 * list. An attach that writes nothing owes nothing. Delivered after commit
 * (`dispatchOwed`); with the caller's `tx`, the caller delivers what it is
 * handed in `owedAfterCommit` once ITS transaction commits.
 *
 * NOT A GOVERNANCE GATE. This door writes; deciding whether an agent MAY write
 * is the caller's job, exactly as it is for `recordSessionSpawn` and the
 * blocked-by producer. The MCP and Hub REST doors run `checkPermissionOrPropose`
 * before calling in; the tRPC door is a human operator acting on their own
 * session.
 */

import {
  db,
  focusSessions,
  and,
  eq,
  ChannelMemberKind,
  fenceSessionRuns,
  handedRoleOf,
  markHandedAtSql,
  retireProposalsSatisfiedBy,
  type RunFenceActor,
  type RunFenceCause,
} from "@synap/database";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { enrollRoomMember } from "../messaging/enroll-room-member.js";
import { markProposalNotificationsActioned } from "../../notifications/mark-proposal-notifications-actioned.js";
import {
  removalCause,
  tellRoomOfChildAct,
  type RemoveAs,
} from "./child-run-acts.js";
import {
  FOCUS_SESSION_AGENT_HAND_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";

/** A transaction of the pool: the caller's, when one act writes several doors (a reassign). */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface AttachSessionAgentParams {
  /** The session to staff. */
  sessionId: string;
  /** The agent user id to append. */
  agentId: string;
  /** Owner floor — the session must belong to this user. */
  userId: string;
  /** The hand-off proposal being applied, which is never expired. */
  viaProposalId?: string;
  /**
   * The ROLE the agent wears for this work (a personality slug, already
   * checked by the door: `resolveHandRole`); absent = the hand names none.
   * Stored with its hand time (`handedRole`). An agent already on the list
   * handed in a DIFFERENT role is handed again: new role, new hand time, on
   * purpose even mid-run (its worker reads the moved hand time as a hand-back
   * and takes the work up again wearing the new role).
   */
  role?: string | null;
  /**
   * The caller's transaction: the attach lands with the caller's other
   * writes (a reassign's detach, `reassignSessionAgent`). Absent: its own.
   */
  tx?: Tx;
  /**
   * With `tx`: the hand-off proposals this attach settled are pushed here,
   * for the caller to mark their notifications actioned once ITS transaction
   * commits (a rollback then marks nothing). Required with `tx`.
   */
  settledAfterCommit?: string[];
  /**
   * With `tx`: the hand-off fact this attach owed is pushed here, for the
   * caller to deliver (`dispatchOwed`) once ITS transaction commits. Absent,
   * the outbox sweeper delivers it.
   */
  owedAfterCommit?: OwedEvent[];
}

export type AttachSessionAgentResult =
  | { status: "not_found" }
  | {
      status: "attached";
      /** The full list AFTER the attach — the caller never re-reads. */
      agentIds: string[];
      /** `false` ⇒ already present, nothing was written (unless `rehanded`). */
      added: boolean;
      /** Already present, handed again in the role this add named. */
      rehanded?: boolean;
    };

export async function attachSessionAgent(
  params: AttachSessionAgentParams
): Promise<AttachSessionAgentResult> {
  const { sessionId, agentId, userId } = params;

  const trimmed = agentId.trim();
  if (trimmed === "") return { status: "not_found" };
  const role = params.role?.trim() || null;

  let expiredHandOffs: string[] = [];
  let owed: OwedEvent | null = null;
  /** The hand-off fact, owed in the hand's own locked transaction. */
  const oweHanded = async (
    tx: Tx,
    workspaceId: string | null,
    rehanded: boolean
  ): Promise<void> => {
    owed = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_AGENT_HAND_ACTION,
      subjectId: sessionId,
      userId,
      workspaceId,
      sessionId,
      source: "api",
      data: {
        sessionId,
        agentUserId: trimmed,
        role,
        rehanded,
        viaProposalId: params.viaProposalId ?? null,
        handedAt: new Date().toISOString(),
      },
      delivery: "full",
    });
  };
  const body = async (tx: Tx): Promise<AttachSessionAgentResult> => {
    const [locked] = await tx
      .select({
        agentIds: focusSessions.agentIds,
        channelId: focusSessions.channelId,
        metadata: focusSessions.metadata,
        workspaceId: focusSessions.workspaceId,
      })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .for("update");
    if (!locked) return { status: "not_found" };

    if (locked.channelId) {
      await enrollRoomMember(tx, {
        channelId: locked.channelId,
        userId: trimmed,
        memberType: ChannelMemberKind.AI_AGENT,
        addedBy: userId,
      });
    }

    // Settled even when the agent was already on the list: that is exactly
    // the case a hand-off filed after it joined leaves pending.
    expiredHandOffs = await retireProposalsSatisfiedBy(
      {
        kind: "agent_attached",
        sessionId,
        agentId: trimmed,
        landedByProposalId: params.viaProposalId,
      },
      tx
    );

    const current = Array.isArray(locked.agentIds) ? locked.agentIds : [];
    if (current.includes(trimmed)) {
      // Handed again in another role: the role and its hand time move
      // together (`handedRole`, `handedAt`). The same role, or none named,
      // writes nothing.
      if (role && handedRoleOf(locked.metadata, trimmed) !== role) {
        await tx
          .update(focusSessions)
          .set({
            updatedAt: new Date(),
            metadata: markHandedAtSql([trimmed], undefined, { role }),
          })
          .where(eq(focusSessions.id, sessionId));
        await oweHanded(tx, locked.workspaceId ?? null, true);
        return {
          status: "attached",
          agentIds: current,
          added: false,
          rehanded: true,
        };
      }
      return { status: "attached", agentIds: current, added: false };
    }

    const next = [...current, trimmed];
    await tx
      .update(focusSessions)
      // Its hand time moves with the add, and only then (`handedAt`); the
      // role this hand named rides the same write (`handedRole`).
      .set({
        agentIds: next,
        updatedAt: new Date(),
        metadata: markHandedAtSql([trimmed], undefined, { role }),
      })
      .where(eq(focusSessions.id, sessionId));
    await oweHanded(tx, locked.workspaceId ?? null, false);

    return { status: "attached", agentIds: next, added: true };
  };
  if (params.tx) {
    const result = await body(params.tx);
    params.settledAfterCommit?.push(...expiredHandOffs);
    if (owed) params.owedAfterCommit?.push(owed);
    return result;
  }
  const result = await db.transaction(body);
  markProposalNotificationsActioned(expiredHandOffs);
  if (owed) await dispatchOwed(owed);
  return result;
}

export type DetachSessionAgentResult =
  | { status: "not_found" }
  | {
      status: "detached";
      /** The full list AFTER the detach — the caller never re-reads. */
      agentIds: string[];
      /** `false` ⇒ it was not on the list, nothing was written. */
      removed: boolean;
      /** Its worker runs this detach fenced (0: none was live there). */
      fenced: number;
    };

/**
 * Why an agent comes off, and who did it: the fence's cause and actor
 * (`fenceSessionRuns`, 0538) and the room line of a child act
 * (`tellRoomOfChildAct`). Absent: a plain hand-off, nobody named.
 */
export interface DetachFence {
  cause: RunFenceCause;
  actor?: RunFenceActor;
  /** Who a stop's or a take over's room line names: who acted, or approved. */
  lineByUserId?: string | null;
  /** A reassign: the agent the session went to (its room line names it). */
  handedToAgentId?: string | null;
  /** The act's idempotency key for its room line (an approval: its proposal). */
  key?: string;
}

/**
 * detachSessionAgent — take ONE agent off `focus_sessions.agentIds`, the
 * counterpart of {@link attachSessionAgent}: owner-floored, row-locked,
 * idempotent (an agent not on the list is a success that wrote nothing),
 * never the wholesale replace. The role it was handed in is cleared in the
 * same write. The agent stays a member of the session's
 * room (its history is kept; a mention still reaches it); what it loses is
 * the hand-off: a worker or waker no longer finds the session as handed to
 * it. Its worker runs on the session are fenced (0510, `fenceSessionRuns`):
 * a run of it still going, or a laptop that wakes later, can no longer write
 * here, the fence saying why (`fence.cause`: a plain `handoff`, or a child
 * act's `stop`, `takeover`, `reassign`) and who (0538); a child act's room
 * line follows the commit (`tellRoomOfChildAct`; with the caller's `tx`, the
 * caller says it). Not a governance gate, like the append door: the caller
 * decides.
 */
export async function detachSessionAgent(params: {
  sessionId: string;
  agentId: string;
  userId: string;
  fence?: DetachFence;
  /** The caller's transaction (a reassign); absent: its own. */
  tx?: Tx;
}): Promise<DetachSessionAgentResult> {
  const { sessionId, userId } = params;
  const trimmed = params.agentId.trim();
  if (trimmed === "") return { status: "not_found" };
  const cause = params.fence?.cause ?? "handoff";
  const body = async (tx: Tx): Promise<DetachSessionAgentResult> => {
    const [locked] = await tx
      .select({ agentIds: focusSessions.agentIds })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .for("update");
    if (!locked) return { status: "not_found" } as const;
    const current = Array.isArray(locked.agentIds) ? locked.agentIds : [];
    if (!current.includes(trimmed)) {
      return {
        status: "detached",
        agentIds: current,
        removed: false,
        fenced: 0,
      } as const;
    }
    const next = current.filter((id) => id !== trimmed);
    await tx
      .update(focusSessions)
      // The role it was handed in goes with it (`handedRole`).
      .set({
        agentIds: next,
        updatedAt: new Date(),
        metadata: markHandedAtSql([], undefined, { unhanded: [trimmed] }),
      })
      .where(eq(focusSessions.id, sessionId));
    // Its worker runs on the session are replaced (0510): a laptop that wakes
    // later cannot write to work handed off it.
    const fenced = await fenceSessionRuns(tx, {
      sessionIds: [sessionId],
      agentUserIds: [trimmed],
      by: cause,
      ...(params.fence?.actor ? { actor: params.fence.actor } : {}),
    });
    return {
      status: "detached",
      agentIds: next,
      removed: true,
      fenced,
    } as const;
  };
  if (params.tx) return body(params.tx);
  const result = await db.transaction(body);
  if (result.status === "detached" && result.removed && params.fence) {
    await tellChildAct(sessionId, params.fence, result.fenced);
  }
  return result;
}

/** The room line of a detach's child act (none for a plain hand-off). */
function tellChildAct(
  sessionId: string,
  fence: DetachFence,
  fenced: number
): Promise<void> {
  return tellRoomOfChildAct({
    sessionId,
    cause: fence.cause,
    byUserId: fence.lineByUserId ?? fence.actor?.userId ?? null,
    handedToAgentId: fence.handedToAgentId ?? null,
    fenced,
    ...(fence.key ? { key: fence.key } : {}),
  });
}

/**
 * REASSIGN in one act (plan 50e1ee8e W2): put `agentId` on the session and
 * take `removeAgentId` off, in ONE transaction, so neither a reviewer's
 * approval nor a person's own act ever leaves the session with nobody or
 * with both. The old agent's runs are fenced with cause `reassign` (or the
 * `removeAs` the act named); the room hears it only after the commit.
 * Answers each half as its own door would.
 *
 * With the caller's `tx` (a door that writes the rest of its patch in the
 * same transaction), nothing is said, marked or delivered until the caller
 * runs `afterCommit()` once that transaction committed: a rollback leaves no
 * room line, no notification marked done and no hand-off fact (it was owed
 * in the rolled-back transaction). Without it, this runs it itself.
 */
export async function reassignSessionAgent(params: {
  sessionId: string;
  agentId: string;
  removeAgentId: string;
  userId: string;
  viaProposalId?: string;
  role?: string | null;
  actor?: RunFenceActor;
  /** What the removal is (a child act), when the act named it; default: a reassign. */
  removeAs?: RemoveAs;
  tx?: Tx;
}): Promise<{
  attached: AttachSessionAgentResult;
  detached: DetachSessionAgentResult;
  /** The room line and the settled notifications: after the commit. */
  afterCommit: () => Promise<void>;
}> {
  const fence: DetachFence = {
    cause: removalCause({ removeAs: params.removeAs, reassign: true }),
    ...(params.actor ? { actor: params.actor } : {}),
    handedToAgentId: params.agentId.trim(),
    ...(params.viaProposalId ? { key: params.viaProposalId } : {}),
  };
  const settled: string[] = [];
  const owed: OwedEvent[] = [];
  const body = async (tx: Tx) => {
    const attached = await attachSessionAgent({
      sessionId: params.sessionId,
      agentId: params.agentId,
      userId: params.userId,
      ...(params.viaProposalId ? { viaProposalId: params.viaProposalId } : {}),
      ...(params.role !== undefined ? { role: params.role } : {}),
      tx,
      settledAfterCommit: settled,
      owedAfterCommit: owed,
    });
    if (attached.status === "not_found")
      return { attached, detached: { status: "not_found" } as const };
    const detached = await detachSessionAgent({
      sessionId: params.sessionId,
      agentId: params.removeAgentId,
      userId: params.userId,
      fence,
      tx,
    });
    return { attached, detached };
  };
  const out = params.tx ? await body(params.tx) : await db.transaction(body);
  const afterCommit = async (): Promise<void> => {
    markProposalNotificationsActioned(settled);
    if (owed.length > 0) await dispatchOwed(owed);
    if (out.detached.status === "detached" && out.detached.removed) {
      await tellChildAct(params.sessionId, fence, out.detached.fenced);
    }
  };
  if (!params.tx) await afterCommit();
  return { ...out, afterCommit };
}

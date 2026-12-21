/**
 * AGENT HAND-OFF — an AI agent putting ANOTHER agent on a session's roster.
 *
 * Founder decision (2026-10-12): "If not overridden, ask for approval for
 * non-cancelable actions." Adding an agent to a roster is how work is handed
 * to it: a worker polling for sessions that name it picks the session up, an
 * external agent spends a provider run. None of that can be called back. So
 * when an AGENT does it for an agent other than itself, it is its own governed
 * write, `focus_session/assign_agent` — not in DEFAULT_AUTO_APPROVE, so it
 * PROPOSES by default, and a `governance_rules` row that says `auto` for it
 * (rung 2.8) is the override.
 *
 * Who never reaches this door:
 *  - a PERSON staffing their own session (no `agentUserId`): applied directly
 *    — relay "Give to agent" and pod admin's "Hand to another agent" are
 *    this path (tRPC `attachAgent`) — after THE route's refusal below
 *    (`sessionHandOffRefusal`);
 *  - an agent adding ITSELF: joining work is not handing it to anyone.
 *
 * ONE gate, every door: `updateFocusSession` (MCP `synap_update_session`
 * `addAgentId`), Hub `PATCH /focus-sessions/:id` (`addAgentId` and the
 * additions inside a wholesale `agentIds`), and `createFocusSession` (an
 * agent's start naming other agents). Each asks per added agent, so a proposal
 * names exactly one hand-off and approving it attaches exactly that agent
 * (`focus_session/assign_agent` executor → `attachSessionAgent`).
 *
 * A GOAL is handed on through the same gate (work model W3): an agent naming
 * ANOTHER agent as a goal's delegate passes `track` instead of a session, and
 * files `track/assign_agent` (`services/tracks/track-participants.ts`; the
 * executor re-asks the route, then writes the delegate row).
 *
 * WHICH agent may take it is THE route's answer, asked first
 * (`handOffRefusal` → `route()` with the agent as selector): a paused agent,
 * or one that does not act for the session's owner, is refused by name —
 * otherwise it lands on the roster and never picks the work up, while the AI
 * that handed it reports it handed. A SESSION hand-off refuses a `pod` agent
 * too (`wrong_reach`, finding 1342696f): the pod runs it, it answers in rooms
 * when asked and never picks work up, so no person is asked to approve a
 * hand-off the roster itself marks blocked. A goal's delegate, an
 * orchestrator's agent and a delegated SLOT (whose turn the pod starts,
 * `delegate-output.ts`) keep admitting it.
 *
 * THE ORCHESTRATOR RULE (founder decision 3, plan 50e1ee8e W0): a person may
 * let their CURRENT orchestrator hand sessions to their agents without asking,
 * per space (`governanceRules.setOrchestratorHandOff`, one class row
 * `orchestrator`). The gate proves the acting agent IS that orchestrator
 * (`orchestratorProof`, read fresh) and passes the proof to the ladder; the
 * row matches nothing without it. A reassign (`replacesAgentId`) never
 * carries the proof: it is one proposal, always asked (`forcePropose`).
 */
import {
  db,
  users,
  eq,
  playbookRuns,
  runHolder,
  setRunStatus,
} from "@synap/database";
import { runStatusesIn } from "@synap-core/types/units";
import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { sessionNameField } from "./session-update-goal.js";
import { HAND_OFF_ACCEPT, route } from "../agent-dispatch/route.js";
import { orchestratorProof } from "../agent-dispatch/orchestrator.js";
import {
  readSessionWorkShape,
  workMisfit,
} from "../agent-dispatch/work-fit.js";
import {
  sessionWorkProtocol,
  type SessionWorkShape,
  type WorkProtocol,
} from "@synap-core/types/agents";
import type { HandedRole } from "./hand-role.js";
import { removalCause, type RemoveAs } from "./child-run-acts.js";
import {
  resolveRouteRefusalLine,
  type RouteRefusalReason,
} from "@synap-core/types/vocabulary";

/**
 * Why `agentId` cannot take `ownerId`'s work, as one sentence the caller can
 * relay — or `null` when the route admits it (or it is a pod agent, see
 * above). An unknown id reads as "does not act for you", like a foreign one.
 *
 * With the `session` handed (its shape: `readSessionWorkShape`), the work
 * must also FIT the agent (decision a47cab7b, `work-fit.ts`): the session's
 * work protocol is one its template accepts and its computer takes, or the
 * hand-off is refused here (`wrong_work`), before any person is asked. A
 * GOAL hand-off passes no session: there is no session's work to match.
 */
export async function handOffRefusal(p: {
  ownerId: string;
  agentId: string;
  agentName?: string | null;
  session?: SessionWorkShape | null;
  refusePodAgent?: boolean;
}): Promise<string | null> {
  return (await handOffRefusalOf(p))?.line ?? null;
}

/**
 * {@link handOffRefusal} with its typed reason (`RouteRefusalReason`:
 * `paused`, `not_owned`, `not_member`, `wrong_work`), so a person's door
 * can send the code and let its surface word it (`resolveRouteRefusalLine`)
 * instead of relaying the agent-facing sentence.
 */
export async function handOffRefusalOf(p: {
  ownerId: string;
  agentId: string;
  agentName?: string | null;
  session?: SessionWorkShape | null;
  /**
   * Refuse a `pod` agent (`wrong_reach`) like a foreign one: a SESSION's
   * roster hand-off ({@link sessionHandOffRefusal}, the assign_agent
   * approval). Left out, it is admitted (a goal's delegate, an orchestrator).
   */
  refusePodAgent?: boolean;
}): Promise<{ reason: RouteRefusalReason; line: string } | null> {
  const r = await route({
    ownerId: p.ownerId,
    accept: HAND_OFF_ACCEPT,
    selector: { agentUserId: p.agentId },
    pool: "owned",
  });
  if (r.kind === "refused" && r.reason === "wrong_reach" && !p.refusePodAgent)
    return null;
  const who = p.agentName?.trim() || "This agent";
  if (r.kind === "refused") {
    return {
      reason: r.reason,
      line: `${resolveRouteRefusalLine({ reason: r.reason, who })} ${
        r.reason === "paused"
          ? "Say so, or hand this to another agent (synap_list_agents)."
          : r.reason === "wrong_reach"
            ? "Mention it in the session's room instead, or hand this to an agent that picks work up (synap_list_agents)."
            : "Hand it to one of their agents (synap_list_agents)."
      }`,
    };
  }
  if (!p.session) return null;
  const misfit = await workMisfit({ agentId: p.agentId, session: p.session });
  if (!misfit) return null;
  return {
    reason: "wrong_work",
    line: `${resolveRouteRefusalLine({ reason: "wrong_work", who, ...misfit })} Hand it to an agent that takes it (synap_list_agents).`,
  };
}

/** The agent's name: a refusal and a proposal name the agent, never a bare id. */
async function agentNameOf(agentId: string): Promise<string | null> {
  const [agent] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, agentId))
    .limit(1);
  return agent?.name ?? null;
}

/**
 * {@link handOffRefusalOf} for a SESSION, from ids: the session's work shape
 * (and the agent's name, unless the caller already read it) are read here,
 * so the work must fit (`wrong_work`) as on every other door. A person's
 * own door (tRPC `attachAgent`, Hub `PATCH addAgentId`) and the AI's gate
 * ({@link gateAgentHandOff}) ask it before the append: one rule, not a
 * second check. `sessionId: null` = a GOAL hand-off: no session's work to
 * match. `session`: the shape the caller already read for `sessionId`
 * (the AI's gate reads it once, to also say the work type it hands).
 */
export async function sessionHandOffRefusal(p: {
  ownerId: string;
  sessionId: string | null;
  agentId: string;
  agentName?: string | null;
  session?: SessionWorkShape | null;
  /**
   * Admit a `pod` agent anyway: a declared SLOT delegated with the session
   * (`delegateExpectedOutput`), whose turn the pod starts itself. Every other
   * session hand-off refuses it (`wrong_reach`).
   */
  admitPodAgent?: boolean;
}): Promise<{ reason: RouteRefusalReason; line: string } | null> {
  const [agentName, session] = await Promise.all([
    p.agentName !== undefined ? p.agentName : agentNameOf(p.agentId),
    !p.sessionId
      ? null
      : p.session !== undefined
        ? p.session
        : readSessionWorkShape(p.sessionId),
  ]);
  return handOffRefusalOf({
    ownerId: p.ownerId,
    agentId: p.agentId,
    agentName,
    session,
    // A goal hand-off (`sessionId: null`) and a delegated slot keep
    // admitting a pod agent.
    refusePodAgent: p.sessionId !== null && !p.admitPodAgent,
  });
}

/** The agents in `agentIds` that are NOT the acting agent (a hand-off), deduped. */
export function handedOffAgentIds(
  agentUserId: string | null | undefined,
  agentIds: readonly string[]
): string[] {
  if (!agentUserId) return [];
  const out: string[] = [];
  for (const raw of agentIds) {
    const id = raw.trim();
    if (id !== "" && id !== agentUserId && !out.includes(id)) out.push(id);
  }
  return out;
}

export type AgentHandOffDecision =
  | {
      status: "granted";
      agentId: string;
      /** A session hand-off: the work type the agent is handed (below). */
      work?: WorkProtocol;
    }
  | { status: "denied"; agentId: string; reason: string }
  | {
      status: "proposed";
      agentId: string;
      proposalId: string;
      proposalType?: string;
      summary?: string;
      reviewPath?: string;
      reviewUrl?: string;
      /**
       * A session hand-off: the work type the agent is handed
       * (`sessionWorkProtocol`), so the hander sees what the agent's
       * computer will run: an ad-hoc code hand-off that reads `work-folder`
       * has not declared its pull request yet (decision 8c4193a7).
       */
      work?: WorkProtocol;
    };

/**
 * Ask the governance door whether this agent may hand `sessionId` to
 * `agentId`. `granted` ⇒ the caller attaches now; `proposed` ⇒ the proposal
 * carries `addAgentId` and approval attaches it; `denied` ⇒ nothing happens.
 * The caller has already established `agentId` is not the acting agent.
 */
export async function gateAgentHandOff(p: {
  userId: string;
  agentUserId: string;
  workspaceId: string | null | undefined;
  /**
   * The session handed on — or, with `track`, the session the hand-off is
   * filed under (the caller's own, when it has one).
   */
  sessionId: string | null;
  /** The session's goal and title — named in the proposal's summary by
   *  `resolveSessionTitle`, as the display-only `sessionName`. */
  goal: string | null | undefined;
  title?: string | null;
  /**
   * A GOAL handed on instead of a session (W3): the agent joins it in this
   * role (a delegate, with its commitment) — `track/assign_agent`.
   */
  track?: {
    id: string;
    name: string;
    projectId: string;
    role: "delegate" | "integrator";
    commitment: string | null;
  };
  agentId: string;
  reasoning?: string;
  /**
   * The ROLE the agent wears for this session's work, already checked by the
   * door (`resolveHandRole`): carried on the proposal as `handedRole` so the
   * person sees it (the review title names its label) and approving it
   * stores it (`focus_session/assign_agent` → `roleAtApproval`). Session
   * hand-offs only.
   */
  handedRole?: HandedRole | null;
  /**
   * A declared deliverable handed on with the session (`delegateExpectedOutput`):
   * carried on the proposal so approving it finishes the delegation (the
   * `focus_session/assign_agent` executor).
   */
  slot?: { expectedLabel: string; agentType: string };
  /**
   * A REASSIGN (plan 50e1ee8e W2): the same act takes this agent off the
   * session. Filed as ONE proposal carrying both halves (`removeAgentId`
   * beside `addAgentId`, approved through `reassignSessionAgent` in one
   * transaction), and ALWAYS proposed (`forcePropose`): a rule that lets an
   * agent hand work on without asking never also takes an agent off
   * (security review of #1761; lead's default, 16 Dec 2026). Session
   * hand-offs only.
   */
  replacesAgentId?: string;
  /**
   * The message that set off the acting agent's turn, when the door knows it
   * from a verified seam (never a model-supplied field). The gate resolves
   * its channel and the ladder's origin rung (2.55) proposes a hand-off from
   * an untrusted origin (an external or bridged channel), whatever rule or
   * switch would let it run.
   */
  sourceMessageId?: string;
}): Promise<AgentHandOffDecision> {
  // The reviewer approves a hand-off to a NAMED agent, never to a bare id.
  const replaces = p.track ? undefined : p.replacesAgentId?.trim() || undefined;
  // A session hand-off is matched against the session's work; a goal's is
  // not. The shape is read once: the refusal matches it, the reply says it.
  const [agentName, removedAgentName, shape] = await Promise.all([
    agentNameOf(p.agentId),
    replaces ? agentNameOf(replaces) : Promise.resolve(null),
    !p.track && p.sessionId
      ? readSessionWorkShape(p.sessionId)
      : Promise.resolve(null),
  ]);
  const refused = await sessionHandOffRefusal({
    ownerId: p.userId,
    sessionId: p.track ? null : p.sessionId,
    agentId: p.agentId,
    agentName,
    session: shape,
    // A delegated slot's pod agent is started by the pod (`delegate-output`).
    admitPodAgent: !!p.slot,
  });
  if (refused) {
    return { status: "denied", agentId: p.agentId, reason: refused.line };
  }
  const work = shape ? { work: sessionWorkProtocol(shape) } : {};
  // Only a session hand-off that is not a reassign (`replacesAgentId`, always
  // proposed) may be the orchestrator's.
  const orchestratorOf =
    p.track || replaces
      ? null
      : await orchestratorProof(p.userId, p.agentUserId);
  const perm = p.track
    ? await checkPermissionOrPropose({
        userId: p.userId,
        agentUserId: p.agentUserId,
        workspaceId: p.workspaceId ?? undefined,
        projectId: p.track.projectId,
        subjectType: "track",
        action: "assign_agent",
        source: "intelligence",
        ...(p.reasoning ? { reasoning: p.reasoning } : {}),
        ...(p.sourceMessageId ? { sourceMessageId: p.sourceMessageId } : {}),
        ...(p.sessionId ? { sessionId: p.sessionId } : {}),
        data: {
          id: p.track.id,
          name: p.track.name,
          addAgentId: p.agentId,
          agentName,
          role: p.track.role,
          commitment: p.track.commitment,
        },
      })
    : await checkPermissionOrPropose({
        userId: p.userId,
        agentUserId: p.agentUserId,
        workspaceId: p.workspaceId ?? undefined,
        subjectType: "focus_session",
        action: "assign_agent",
        source: "intelligence",
        ...(p.reasoning ? { reasoning: p.reasoning } : {}),
        // A reassign is never auto-granted (`replacesAgentId`).
        ...(replaces ? { forcePropose: true } : {}),
        ...(p.sourceMessageId ? { sourceMessageId: p.sourceMessageId } : {}),
        // Filed on the session it hands over, so it shows there as waiting on you.
        sessionId: p.sessionId ?? undefined,
        sessionSource: "explicit",
        ...(orchestratorOf ? { orchestratorOf } : {}),
        data: {
          id: p.sessionId,
          goal: p.goal ?? null,
          ...sessionNameField({ title: p.title, goal: p.goal }),
          addAgentId: p.agentId,
          agentName,
          ...(replaces ? { removeAgentId: replaces, removedAgentName } : {}),
          ...(p.handedRole ? { handedRole: p.handedRole } : {}),
          ...(p.slot ?? {}),
        },
      });
  if ("denied" in perm && perm.denied) {
    return { status: "denied", agentId: p.agentId, reason: perm.reason };
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      agentId: p.agentId,
      proposalId: perm.proposalId,
      proposalType: perm.proposalType,
      summary: perm.summary,
      reviewPath: perm.reviewPath,
      reviewUrl: perm.reviewUrl,
      ...work,
    };
  }
  return { status: "granted", agentId: p.agentId, ...work };
}

/**
 * An agent taking ANOTHER agent off a session (`removeAgentId`): its own
 * governed write, `focus_session/remove_agent` (propose unless a rule for THAT
 * door says auto), so neither half of the roster moves without the person's
 * say, and a rule granted for hand-offs never also lets an agent take any
 * other agent off any of the person's sessions (security review of #1761).
 * The proposal carries `removeAgentId`; approving it detaches that agent
 * (`detachSessionAgent`). An agent removing ITSELF (a worker refusing a
 * session) and a person never reach this gate. No route question: taking
 * work away from an agent needs no fit.
 */
export async function gateAgentRemoval(p: {
  userId: string;
  agentUserId: string;
  workspaceId: string | null | undefined;
  sessionId: string;
  goal: string | null | undefined;
  title?: string | null;
  agentId: string;
  reasoning?: string;
  /** What the removal is (a child act): carried so approving it fences with that cause. */
  removeAs?: RemoveAs;
}): Promise<AgentHandOffDecision> {
  const agentName = await agentNameOf(p.agentId);
  const perm = await checkPermissionOrPropose({
    userId: p.userId,
    agentUserId: p.agentUserId,
    workspaceId: p.workspaceId ?? undefined,
    subjectType: "focus_session",
    action: "remove_agent",
    source: "intelligence",
    ...(p.reasoning ? { reasoning: p.reasoning } : {}),
    sessionId: p.sessionId,
    sessionSource: "explicit",
    data: {
      id: p.sessionId,
      goal: p.goal ?? null,
      ...sessionNameField({ title: p.title, goal: p.goal }),
      removeAgentId: p.agentId,
      agentName,
      ...(p.removeAs ? { removeAs: p.removeAs } : {}),
    },
  });
  if ("denied" in perm && perm.denied) {
    return { status: "denied", agentId: p.agentId, reason: perm.reason };
  }
  if ("proposalId" in perm) {
    return {
      status: "proposed",
      agentId: p.agentId,
      proposalId: perm.proposalId,
      proposalType: perm.proposalType,
      summary: perm.summary,
      reviewPath: perm.reviewPath,
      reviewUrl: perm.reviewUrl,
    };
  }
  return { status: "granted", agentId: p.agentId };
}

/**
 * ONE agent off a session's roster (`removeAgentId`): the one path the MCP
 * door (`updateFocusSession`) and Hub `PATCH /focus-sessions/:id` both call.
 * A person, or an agent removing ITSELF (a worker refusing the session),
 * detaches at once; an agent removing ANOTHER agent asks `gateAgentRemoval`
 * and detaches only when granted. Answers the decision (absent when nothing
 * was asked) and the roster as it now stands.
 *
 * The child acts (plan 50e1ee8e W2): `removeAs` says a stop or a take over;
 * `handedToAgentId` (an agent the SAME act put on the session) makes it a
 * reassign. Either way the old run is fenced with that cause and who did it
 * (0538), and the room hears it (`tellRoomOfChildAct`).
 */
export async function removeSessionAgent(p: {
  userId: string;
  agentUserId: string | null | undefined;
  session: {
    id: string;
    workspaceId?: string | null;
    goal?: string | null;
    title?: string | null;
    agentIds?: string[] | null;
  };
  agentId: string;
  reasoning?: string;
  removeAs?: RemoveAs;
  /** The agent the same act put on the session: the removal is a reassign. */
  handedToAgentId?: string;
}): Promise<{ removal?: AgentHandOffDecision; agentIds: string[] }> {
  const removing = p.agentId.trim();
  const agentIds = Array.isArray(p.session.agentIds) ? p.session.agentIds : [];
  let removal: AgentHandOffDecision | undefined;
  if (p.agentUserId && removing !== p.agentUserId) {
    removal = await gateAgentRemoval({
      userId: p.userId,
      agentUserId: p.agentUserId,
      workspaceId: p.session.workspaceId,
      sessionId: p.session.id,
      goal: p.session.goal,
      title: p.session.title,
      agentId: removing,
      ...(p.reasoning ? { reasoning: p.reasoning } : {}),
      ...(p.removeAs ? { removeAs: p.removeAs } : {}),
    });
    if (removal.status !== "granted") return { removal, agentIds };
  }
  const { detachSessionAgent } = await import("./attach-session-agent.js");
  const handedTo = p.handedToAgentId?.trim() || null;
  const detached = await detachSessionAgent({
    sessionId: p.session.id,
    agentId: removing,
    userId: p.userId,
    fence: {
      cause: removalCause({
        removeAs: p.removeAs,
        reassign: handedTo !== null && handedTo !== removing,
      }),
      actor: { userId: p.userId, agentUserId: p.agentUserId ?? null },
      // The line names who acted: the agent when it acted itself.
      lineByUserId: p.agentUserId ?? p.userId,
      handedToAgentId: handedTo,
    },
  });
  return {
    ...(removal ? { removal } : {}),
    agentIds: detached.status === "detached" ? detached.agentIds : agentIds,
  };
}

/**
 * An approved hand-off REVIVES the session's run: a run nobody works yet —
 * `queued`, `blocked` past its window, or `stale` (the live statuses but
 * running, proposed and waiting on the person) — goes
 * back to `queued` with the approved agent as its holder and a fresh claim
 * window, and a stale session is active again. Its agent's first write
 * claims it. A run with a verdict keeps it. Returns the runs re-queued.
 */
export async function requeueRunForHandOff(p: {
  sessionId: string;
  ownerId: string;
  agentId: string;
  proposalId: string;
}): Promise<number> {
  const { rows } = await setRunStatus(db, {
    where: eq(playbookRuns.sessionId, p.sessionId),
    from: runStatusesIn(["open", "paused"]).filter(
      (s) => s !== "proposed" && s !== "waiting_on_you"
    ),
    to: "queued",
    actor: { kind: "human", userId: p.ownerId },
    proposalId: p.proposalId,
    reason: "The hand-off was approved: the run waits for its agent.",
    set: { holder: runHolder("agent", p.agentId) },
  });
  if (rows.length > 0) {
    const { reviveStaleSession } = await import("./revive-stale-session.js");
    await reviveStaleSession(p.sessionId, p.ownerId);
  }
  return rows.length;
}

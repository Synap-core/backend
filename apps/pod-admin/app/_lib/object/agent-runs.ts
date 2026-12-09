/**
 * WHO IS RUNNING IT — pod admin's reading of a session's live run, from the
 * pod's ONE holder read (`continuation.holder` on `focusSessions.get`, and
 * `holder` on each `focusSessions.list` row with `nextMove: true`;
 * `session-holder.ts`). Nothing here derives who holds a session or whether a
 * run is live: the holder says it, its `runner` says where and how, and the
 * wait kind's mark comes from `resolveWaitKindState`.
 *
 *   • A session's run line (`sessionRunView`): the live run ("Claude on
 *     devbox · Working since …"), an ended one (its verdict and exit code one
 *     rung down), the handed session nobody runs (`agent_not_running`), or
 *     nothing (OMIT). A failed holder read is `failed`, never "nothing".
 *   • An agent's live runs (`liveRunsOf`) and a computer's running agents
 *     (`runningByAgent`), from the same holder on each list row.
 *   • Who else could take a session nobody runs, and takes its work
 *     (`handOffCandidates`), and
 *     which act leads (`notRunningActs`): its wake fix when the pod knows
 *     why it cannot wake, else another agent.
 *
 * Pure: no React, no tRPC. Words through the vocabulary door.
 */
import {
  resolveObjectNoun,
  resolveRunnerStateLabel,
  resolveStatusLabel,
  resolveWaitKindLabel,
} from "@synap-core/types/vocabulary";
import { resolveWaitKindState, type UnitTone } from "@synap-core/types/units";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";

/** The holder's agent, as the holder names it (`HolderAgent`). */
export interface HolderAgentLike {
  agentUserId: string;
  name: string | null;
  displayName: string;
  computer: { agentUserId: string | null; name: string } | null;
}

/** The process it runs in (`HolderRunner`). */
export interface HolderRunnerLike {
  live: boolean;
  state: string | null;
  stateSince: string | null;
  lastSeenAt: string | null;
  exitCode?: string | null;
  verdict?: string | null;
}

export interface HolderLike {
  waitKind: string | null;
  since: string | null;
  agent: HolderAgentLike | null;
  runner: HolderRunnerLike | null;
}

export type HolderSectionLike =
  | { status: "ok"; holder: HolderLike }
  | { status: "unavailable"; reason: string };

/** The agent named on a run line: a door to its page. */
export interface RunAgent {
  id: string;
  name: string;
}

/** Its computer: a door when it is a computer of the pod, else plain words (a key's label). */
export interface RunComputer {
  id: string | null;
  name: string;
}

export type SessionRunView =
  /** The holder read failed: said, with a retry; never "nobody runs it". */
  | { kind: "failed" }
  /** No run of an agent to tell: the section is omitted. */
  | { kind: "none" }
  | {
      kind: "live";
      agent: RunAgent;
      computer: RunComputer | null;
      tone: UnitTone;
      /** What the run says it is doing ("Working", "Waiting for your answer"). */
      label: string;
      since: string | null;
    }
  | {
      kind: "ended";
      agent: RunAgent;
      computer: RunComputer | null;
      endedAt: string | null;
      /** Its verdict in words ("Done", "Failed"); null = it said none. */
      verdict: string | null;
      /** Its exit code or signal, as it said it; null = it said none. */
      exitCode: string | null;
    }
  | {
      kind: "not_running";
      agent: RunAgent;
      computer: RunComputer | null;
      tone: UnitTone;
      /** "Agent not running" (the wait kind's word). */
      label: string;
      since: string | null;
    };

function runAgent(a: HolderAgentLike): RunAgent {
  return {
    id: a.agentUserId,
    name: a.name?.trim() || a.displayName || resolveObjectNoun("agent"),
  };
}

function runComputer(a: HolderAgentLike): RunComputer | null {
  return a.computer
    ? { id: a.computer.agentUserId, name: a.computer.name }
    : null;
}

/** A session's run line (see the header). */
export function sessionRunView(
  section: HolderSectionLike | null | undefined
): SessionRunView {
  if (!section || section.status !== "ok") return { kind: "failed" };
  const { holder } = section;
  const agent = holder.agent;
  if (!agent) return { kind: "none" };
  if (holder.waitKind === "agent_not_running") {
    return {
      kind: "not_running",
      agent: runAgent(agent),
      computer: runComputer(agent),
      tone: resolveWaitKindState(holder.waitKind).tone,
      label: resolveWaitKindLabel(holder.waitKind),
      since: holder.since,
    };
  }
  const runner = holder.runner;
  if (!runner) return { kind: "none" };
  if (runner.live) {
    return {
      kind: "live",
      agent: runAgent(agent),
      computer: runComputer(agent),
      tone: resolveWaitKindState(holder.waitKind).tone,
      label:
        resolveRunnerStateLabel(runner.state) ||
        resolveWaitKindLabel(holder.waitKind),
      since: runner.stateSince ?? holder.since,
    };
  }
  return {
    kind: "ended",
    agent: runAgent(agent),
    computer: runComputer(agent),
    endedAt: runner.stateSince ?? runner.lastSeenAt,
    verdict: runner.verdict ? resolveStatusLabel(runner.verdict) : null,
    exitCode: runner.exitCode?.trim() || null,
  };
}

/** A `focusSessions.list` row as the live-run readers read it. */
export interface SessionRowLike {
  id: string;
  title?: string | null;
  goal?: string | null;
  holder?: HolderSectionLike;
}

/** One live run, a door to its session. */
export interface LiveRun {
  sessionId: string;
  title: string;
  tone: UnitTone;
  label: string;
  since: string | null;
}

function liveRunOf(
  row: SessionRowLike
): { agentId: string; run: LiveRun } | null {
  const h = row.holder;
  if (h?.status !== "ok") return null;
  const { agent, runner, waitKind } = h.holder;
  if (!agent || !runner?.live) return null;
  return {
    agentId: agent.agentUserId,
    run: {
      sessionId: row.id,
      title:
        resolveSessionTitle({ title: row.title, goal: row.goal }) ||
        resolveObjectNoun("session"),
      tone: resolveWaitKindState(waitKind).tone,
      label:
        resolveRunnerStateLabel(runner.state) || resolveWaitKindLabel(waitKind),
      since: runner.stateSince ?? h.holder.since,
    },
  };
}

/** The sessions this agent runs now, in the list's order. */
export function liveRunsOf(
  rows: readonly SessionRowLike[],
  agentId: string
): LiveRun[] {
  return rows.flatMap((row) => {
    const found = liveRunOf(row);
    return found && found.agentId === agentId ? [found.run] : [];
  });
}

/** What each agent runs now, by agent id: its first live run in the list's order. */
export function runningByAgent(
  rows: readonly SessionRowLike[]
): Map<string, LiveRun> {
  const out = new Map<string, LiveRun>();
  for (const row of rows) {
    const found = liveRunOf(row);
    if (found && !out.has(found.agentId)) out.set(found.agentId, found.run);
  }
  return out;
}

/** A roster agent (`agentUsers.roster`, `HandoffAgent`) as the hand-off reads it. */
export interface RosterAgentLike {
  agentUserId: string;
  name: string | null;
  canTakeYourWork: boolean;
  paused: boolean;
  live: boolean;
  computer: { agentUserId: string | null; name: string } | null;
  wake: { state: string; why: string | null };
  /** The work it may be handed (template accepts ∩ computer takes). */
  allowedWork: readonly string[];
}

/**
 * Who else could pick a session up: an agent that takes the person's work
 * (`canTakeYourWork`, THE route's answer), takes THIS session's work
 * (`allowedWork` holds its protocol, `sessionWorkProtocol`: else the pod
 * refuses it `wrong_work`), is not paused and can be got working (not
 * `cant_wake`). Running ones first; never the agent nobody runs.
 */
export function handOffCandidates(
  agents: readonly RosterAgentLike[],
  currentAgentId: string,
  work: string
): RosterAgentLike[] {
  return agents
    .filter(
      (a) =>
        a.agentUserId !== currentAgentId &&
        a.canTakeYourWork &&
        a.allowedWork.includes(work) &&
        !a.paused &&
        a.wake.state !== "cant_wake"
    )
    .sort((a, b) => Number(b.live) - Number(a.live));
}

/**
 * Handing a session nobody runs to another agent, as ONE act on
 * `focusSessions.attachAgent`: the new agent on, the one nobody runs off.
 */
export function handOverInput(
  sessionId: string,
  toAgentId: string,
  fromAgentId: string
): { id: string; agentId: string; removeAgentId: string } {
  return { id: sessionId, agentId: toAgentId, removeAgentId: fromAgentId };
}

export type NotRunningAct = "fix_wake" | "hand_off";

/**
 * The acts on a session nobody runs, the first one filled. Its own agent
 * first when the pod knows why it cannot wake and the fix has a page (its
 * computer); otherwise another agent that can take it. Absent when neither
 * applies (never a dead button).
 */
export function notRunningActs(p: {
  /** Its agent's wake, as the roster reads it; null = not on the roster. */
  wake: { state: string; why: string | null } | null;
  /** The page its wake fix names, when there is one. */
  fixHref: string | null;
  candidates: number;
}): { primary: NotRunningAct | null; secondary: NotRunningAct | null } {
  const fix = p.wake?.state === "cant_wake" && p.fixHref ? "fix_wake" : null;
  const hand = p.candidates > 0 ? "hand_off" : null;
  if (fix) return { primary: fix, secondary: hand };
  return { primary: hand, secondary: null };
}

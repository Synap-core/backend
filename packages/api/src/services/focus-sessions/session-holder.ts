/**
 * WHO HAS IT — the ONE read that says who holds a session (and a playbook run,
 * through its session: `playbook_runs.session_id`), so no app derives it
 * (plan v2 ba56aa13 §0 sentence 4; Content Studio's `holderOf` guessed it
 * from its room read).
 *
 * No new state set. The holder's one word is a WAIT KIND (`WAIT_KINDS`), and
 * its `kind` is that word's ball (`agent` → agent, `me` → person). Each source
 * keeps its own word in `source`, and maps onto the wait kind once, here:
 *
 *   session status done / lost (closed, failed, cancelled) → nobody (ended)
 *   external agent (`EXTERNAL_AGENT_STATUSES`, its newest run)
 *     running → agent_work · pending_start → approval · needs_input → answer
 *   a LIVE runner of an agent (the one runner order, `RUNNER_STATE_WAIT_KIND`
 *     in @synap-core/types/units, the most urgent first)
 *     needs_permission → approval · needs_answer → answer
 *     busy → agent_work · idle → agent_stopped
 *     no word (its client names none) → the live rule below
 *     (an ENDED runner is not live: the roster's live rule decides, so with
 *     a roster it reads agent_stopped, never "nobody")
 *   the session's last-added roster agent, by the live rule
 *     (`isSessionWorkingNow` on the agent's own clock, `lastAgentWorkAt`)
 *     working → agent_work · not working → agent_stopped
 *     (the live rule's "working", with no turn in flight, yields to a
 *     person's lead wait: a guess never outranks a move the person owes)
 *   not at work, and the lead wait (`leadWaitKind` over `readWaitingOn`) is
 *     the person's (ball `me`): that wait kind → person (handed back)
 *   no agent anywhere, nothing on the person → nobody (no_agent)
 *
 * A handed session NOBODY RUNS (0497, THE rule in
 * `agent-dispatch/nobody-running.ts`: no live run of the agent it was handed
 * to and no claim of a run still alive, at once when the agent cannot be
 * woken, else after the wake lease and the claim window) reads
 * `agent_not_running`, ball: the person, naming THE agent that rule names —
 * the one the needs-you row names ({@link withNobodyRunning}, applied after
 * the derivation by every holder read). Before it fires, it reads `agent_stopped` (with
 * `agent.nobodyRuns` when measured).
 *
 * WHERE IT RUNS: `runner` names the process the holder's agent runs in, from
 * the runners the derivation already read (no query of its own): the live
 * runner its word came from, else that agent's most recently seen runner
 * (`live: false`), else none. "Claude Code on devbox, opus, busy" on a card.
 * A run that replaced an earlier one by its claim (0510, the run fence) says
 * so (`runner.tookOver`): the session page's "Run 2 took over" line.
 * A subagent's runner (`*-subagent` harness) is never read here: it shares
 * its lead's agent user and runs inside its process (`isSubagentHarness`).
 *
 * EMPTY vs FAILED: any read the holder needs that failed makes the whole
 * answer `unavailable`, never "nobody".
 */

import { db, desc, inArray, playbookRuns, users } from "@synap/database";
import { createLogger } from "@synap-core/core";
import {
  agentDisplayName,
  MACHINE_AGENT_TYPE,
  type AgentReach,
  type ExternalAgentStatus,
} from "@synap-core/types/agents";
import { sessionStatusCategory } from "@synap-core/types/focus-sessions";
import {
  isSessionWorkingNow,
  type SessionActivityLive,
} from "@synap-core/types/run-activity";
import {
  leadWaitKind,
  runnerStateRank,
  runnerStateWaitKind,
  WAIT_KIND_BALL,
  type WaitKind,
  type WaitingOnMark,
} from "@synap-core/types/units";
import type { ExpectedOutput } from "@synap/playbooks";
import { actorComputer, nameWithComputer } from "../actor-computer.js";
import { loadAgentPresence, nobodyRunsOf } from "../agent-presence.js";
import { loadAgentDispatchSummaries } from "../agent-dispatch/agent-binding.js";
import {
  readSessionExternalAgentsFor,
  type SessionExternalAgent,
} from "../agent-dispatch/session-external-agent.js";
import { loadMachineNames } from "../machine-roster.js";
import { loadSessionLiveness } from "../runs/session-liveness.js";
import {
  readWaitingOnFor,
  sessionWaitingOnQuestion,
} from "../status/status-facts.js";
import { isOwedSlot } from "./owed-outputs.js";
import {
  loadSessionRunnersFor,
  type SessionRunner,
} from "./session-runners.js";
import { listSessionsNobodyRuns } from "../agent-dispatch/nobody-running.js";

const logger = createLogger({ module: "session-holder" });

/** The agent on a session, named in the one attribution order (S10). */
export interface HolderAgent {
  agentUserId: string;
  name: string | null;
  /** "Claude Code on devbox" (its host) or "Claude Code, last seen on MacBook" (a key label). */
  displayName: string;
  agentType: string | null;
  /** Its computer: the host machine, else the label of the key it was last seen on. */
  computer: {
    /** The machine's own principal; `null` when it is only a key label. */
    agentUserId: string | null;
    name: string;
    source: "host" | "key";
  } | null;
  reach: AgentReach;
  /** The newest call a process RUNNING this agent made; `null` = never measured. */
  servedAt: string | null;
  /** `nobodyRunsOf`: true = nothing runs it now; null = not measured / not applicable. */
  nobodyRuns: boolean | null;
}

/** Where the holder's word came from, in that source's own words. */
export type HolderSource =
  | { from: "session"; status: string }
  | { from: "external_agent"; status: ExternalAgentStatus | "unknown" }
  | { from: "runner"; state: SessionRunner["state"] }
  | { from: "live"; working: boolean }
  | { from: "waiting_on" }
  | { from: "roster" }
  /** A handed session nobody runs (0497, `nobody-running.ts`). */
  | { from: "nobody_running" }
  /** The session's playbook run, turning under its own executor. */
  | { from: "playbook_run"; status: string };

/**
 * WHO RUNS IT when the session's newest playbook run is newer than the roster
 * agent's runner: the run's own executor (an agent it names, else Synap AI for
 * this playbook) and where the run stands. The roster `agent` stays the one
 * the work was handed to.
 */
export interface HolderExecutor {
  /** The agent the run names; `null` = Synap AI (the playbook's `is-agent` executor). */
  agentUserId: string | null;
  /** Its name, when the run names an agent and the pod knows it. */
  name: string | null;
  /** The run's status (`playbook_runs.status`). */
  status: string;
}

/**
 * The process the holder's agent runs in (`session_runners`, see the header):
 * which harness, which model, which computer, in what state. Each `null` =
 * its client named none (unknown), never a default.
 */
export interface HolderRunner {
  harness: string | null;
  model: string | null;
  provider: SessionRunner["provider"];
  /** The computer hosting the agent (a `machine` agent user); its name is `agent.computer`. */
  machineUserId: string | null;
  /** The host the process named itself on. */
  processHost: string | null;
  state: SessionRunner["state"];
  stateSince: string | null;
  lastSeenAt: string | null;
  /** Stamped recently and not ended: it is running now. */
  live: boolean;
  /**
   * How it ended, as its last call said (0497): the exit code (a number or a
   * signal name, as text) and the verdict (`RUN_VERDICTS`). `null` = it said
   * none, or it has not ended.
   */
  exitCode: string | null;
  verdict: string | null;
  /**
   * Why, with the verdict (0537, `X-Synap-Run-Reason`): the run's own
   * one-line reason, as it wrote it. `null` = it said none, or no verdict.
   */
  verdictReason: string | null;
  /**
   * Why it cannot run (0557): a HELD code of the one cannot-run vocabulary
   * (`CANNOT_RUN_REASONS`), from its end report or the pod's refusal of its
   * GitHub pass; a surface reads its line and door there. `null` = none
   * known, or the run was replaced.
   */
  reasonCode: string | null;
  /**
   * This run TOOK OVER from an earlier run of the session that was replaced
   * by its claim (0510, the run fence): its own epoch, and where the replaced
   * run ran and when it was last heard from. Absent = it replaced no run.
   */
  tookOver?: {
    epoch: number | null;
    from: {
      /** Its computer's name, else the host it named (`computerOf`); null = unknown. */
      computer: string | null;
      /** When the replaced run last called the pod. */
      lastSeenAt: string;
    };
  };
}

export interface SessionHolder {
  /** Whose move: the ball of `waitKind` (`agent` → agent, `me` → person); nobody when none. */
  kind: "agent" | "person" | "nobody";
  /** THE one word (`WAIT_KINDS`); `null` for nobody. */
  waitKind: WaitKind | null;
  /** When it entered this state (ISO); `null` = not measured. */
  since: string | null;
  /** The agent on it — for a person, the one that handed it back; `null` = none. */
  agent: HolderAgent | null;
  /** Where that agent runs (see the header); `null` = no runner of it was ever seen. */
  runner: HolderRunner | null;
  /** The newer playbook run's executor, when it ran more recently than the runner. */
  executor?: HolderExecutor;
  source: HolderSource;
  /** Nobody only: the session ended, or no agent is on it. */
  reason?: "ended" | "no_agent";
}

export type SessionHolderSection =
  | { status: "ok"; holder: SessionHolder }
  | { status: "unavailable"; reason: string };

/** The facts the holder is derived from — each read by its own door. */
export interface SessionHolderFacts {
  session: {
    status: string;
    agentIds: readonly string[] | null;
    expectedOutputs: unknown;
    startedAt?: Date | string | null;
    closedAt?: Date | string | null;
    updatedAt?: Date | string | null;
  };
  externalAgent: SessionExternalAgent | null;
  runners: ReadonlyArray<HolderFactRunner>;
  live: SessionActivityLive;
  waitingOn: readonly WaitingOnMark[];
  now: number;
}

/** A runner as the derivation reads it: what decides, plus where it runs. */
export type HolderFactRunner = Pick<
  SessionRunner,
  "agentUserId" | "live" | "state" | "stateSince" | "lastSeenAt"
> &
  Partial<
    Pick<
      SessionRunner,
      | "harness"
      | "model"
      | "provider"
      | "machineUserId"
      | "processHost"
      | "exitCode"
      | "verdict"
      | "verdictReason"
      | "reasonCode"
      | "processId"
      | "epoch"
      | "fenced"
      | "computer"
    >
  >;

/** The {@link HolderRunner} of one runner row. */
function holderRunnerOf(r: HolderFactRunner): HolderRunner {
  return {
    harness: r.harness ?? null,
    model: r.model ?? null,
    provider: r.provider ?? null,
    machineUserId: r.machineUserId ?? null,
    processHost: r.processHost ?? null,
    state: r.state,
    stateSince: r.stateSince ?? null,
    lastSeenAt: r.lastSeenAt ?? null,
    live: r.live,
    exitCode: r.exitCode ?? null,
    verdict: r.verdict ?? null,
    verdictReason: r.verdictReason ?? null,
    // A replaced run's reason is that run's, not the session's (the same
    // rule as "nobody is running it", `cannotRunOfLastRun`).
    reasonCode: r.fenced ? null : (r.reasonCode ?? null),
  };
}

/**
 * A subagent's runner row (`<harness>-subagent`, e.g. `claude-code-subagent`,
 * synap-bridge#2): it runs inside its lead's process under the lead's agent
 * user, so it never says who holds the session nor where it runs.
 */
export function isSubagentHarness(harness: string | null | undefined): boolean {
  return typeof harness === "string" && harness.endsWith("-subagent");
}

/** The holder before its agent is named: the agent is an id. */
export type SessionHolderVerdict = Omit<SessionHolder, "agent"> & {
  agentUserId: string | null;
};

const iso = (v: Date | string | null | undefined): string | null => {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

const EXTERNAL_WORD: Partial<Record<ExternalAgentStatus, WaitKind>> = {
  running: "agent_work",
  pending_start: "approval",
  needs_input: "answer",
};

/** The earliest hand-back among the person's owed slots on the row. */
function owedSince(expectedOutputs: unknown): string | null {
  const slots = Array.isArray(expectedOutputs)
    ? (expectedOutputs as ExpectedOutput[])
    : [];
  let first: string | null = null;
  for (const slot of slots) {
    if (!slot || typeof slot !== "object" || !isOwedSlot(slot, slots)) {
      continue;
    }
    const at = iso((slot as { owedSince?: string }).owedSince ?? null);
    if (at && (!first || at < first)) first = at;
  }
  return first;
}

/**
 * THE derivation. Pure: every fact is read by its own door, the clock is a
 * parameter. The agent comes back as an id; {@link loadHolderAgents} names it.
 */
export function deriveSessionHolder(
  f: SessionHolderFacts
): SessionHolderVerdict {
  // A subagent's process runs INSIDE its lead's and shares its agent user:
  // never the holder's word or its runner (it stays a runner elsewhere).
  const runners = f.runners.filter((r) => !isSubagentHarness(r.harness));
  const { runner: from, ...verdict } = deriveHolderWord({ ...f, runners });
  // Where it runs: the runner the word came from, else the agent's newest
  // (the runners are read most recently seen first).
  return {
    ...verdict,
    runner: from
      ? holderRunnerIn(from, runners)
      : agentRunnerOf(runners, verdict.agentUserId),
  };
}

/**
 * Where an agent runs: its most recently seen runner on the session (the
 * runners are read most recently seen first; a subagent's never counts),
 * else none.
 */
function agentRunnerOf(
  runners: ReadonlyArray<HolderFactRunner>,
  agentUserId: string | null
): HolderRunner | null {
  const own = runners.filter((r) => !isSubagentHarness(r.harness));
  const runner = agentUserId
    ? own.find((r) => r.agentUserId === agentUserId)
    : undefined;
  return runner ? holderRunnerIn(runner, own) : null;
}

/** The {@link HolderRunner} of one runner, with the run it replaced by its claim (0510). */
function holderRunnerIn(
  runner: HolderFactRunner,
  runners: ReadonlyArray<HolderFactRunner>
): HolderRunner {
  // The run it replaced by its claim, the most recently seen.
  const replaced = runner.processId
    ? runners.find((r) => r.fenced?.by === runner.processId)
    : undefined;
  return {
    ...holderRunnerOf(runner),
    ...(replaced
      ? {
          tookOver: {
            epoch: runner.epoch ?? null,
            from: {
              computer: replaced.computer ?? null,
              lastSeenAt: replaced.lastSeenAt,
            },
          },
        }
      : {}),
  };
}

/** The verdict's word, and the runner it came from when it did. */
function deriveHolderWord(
  f: SessionHolderFacts
): Omit<SessionHolderVerdict, "runner"> & { runner?: HolderFactRunner } {
  const category = sessionStatusCategory(f.session.status);
  if (category === "done" || category === "lost") {
    return {
      kind: "nobody",
      waitKind: null,
      since: iso(f.session.closedAt ?? f.session.updatedAt ?? null),
      agentUserId: null,
      source: { from: "session", status: f.session.status },
      reason: "ended",
    };
  }

  // The agent's own clock: a person's act or the agent's question is not work.
  // A run that ended wins over it (the one rule): never "at work" after it.
  const working = isSessionWorkingNow(
    {
      turnInFlight: f.live.turnInFlight,
      lastAt: f.live.lastAgentWorkAt ?? null,
      runner: f.live.runner,
    },
    f.now
  );
  const workSince = f.live.turnInFlight
    ? iso(f.live.since ?? f.live.lastAgentWorkAt ?? null)
    : iso(f.live.lastAgentWorkAt ?? null);
  const byLiveRule = {
    waitKind: (working ? "agent_work" : "agent_stopped") as WaitKind,
    since: workSince,
  };

  let candidate: {
    agentUserId: string;
    waitKind: WaitKind;
    since: string | null;
    source: HolderSource;
    runner?: HolderFactRunner;
  } | null = null;

  const roster = (f.session.agentIds ?? []).filter(Boolean);
  const ext = f.externalAgent;
  const extWord =
    ext && ext.status !== "unknown" ? EXTERNAL_WORD[ext.status] : undefined;
  if (ext && extWord) {
    candidate = {
      agentUserId: ext.agentUserId,
      waitKind: extWord,
      since: iso(ext.status === "running" ? ext.lastNewsAt : ext.startedAt),
      source: { from: "external_agent", status: ext.status },
    };
  } else {
    // A live runner of an AGENT (a person's own key holds no run for anyone
    // else), the roster's first; the most urgent word wins.
    const live = f.runners.filter(
      (r): r is typeof r & { agentUserId: string } => r.live && !!r.agentUserId
    );
    const onRoster = live.filter((r) => roster.includes(r.agentUserId));
    const pool = onRoster.length > 0 ? onRoster : live;
    // The one order (`RUNNER_STATE_ORDER`), the fold's: most urgent first.
    const runner = [...pool].sort(
      (a, b) => runnerStateRank(a.state) - runnerStateRank(b.state)
    )[0];
    if (runner) {
      const said = runnerStateWaitKind(runner.state);
      candidate = said
        ? {
            agentUserId: runner.agentUserId,
            waitKind: said,
            since: iso(runner.stateSince ?? runner.lastSeenAt),
            source: { from: "runner", state: runner.state },
            runner,
          }
        : {
            agentUserId: runner.agentUserId,
            ...byLiveRule,
            source: { from: "live", working },
            runner,
          };
    } else if (roster.length > 0) {
      // The last hand-off is the last id on the roster (the starter is first).
      candidate = {
        agentUserId: roster[roster.length - 1]!,
        ...byLiveRule,
        source: { from: "live", working },
      };
    }
  }

  // The agent's own word puts the ball with the person (a permission dialog,
  // a start to approve, a question): that word, the agent named.
  if (candidate && WAIT_KIND_BALL[candidate.waitKind] === "me") {
    return { kind: "person", ...candidate };
  }
  const lead = leadWaitKind(f.waitingOn);
  const personLeads = !!lead && WAIT_KIND_BALL[lead] === "me";
  // At work, unless that is only the live rule's guess (the agent acted a
  // moment ago, no turn in flight, no runner or outside agent saying so)
  // while the person owes the next move: then it is the person's (an import
  // run whose proposal waits for review read "Agent at work", finding
  // 63bc678d).
  const guessed = candidate?.source.from === "live" && !f.live.turnInFlight;
  if (candidate?.waitKind === "agent_work" && !(guessed && personLeads)) {
    return { kind: "agent", ...candidate };
  }
  // Not at work: handed back when the lead wait is the person's.
  if (lead && personLeads) {
    return {
      kind: "person",
      waitKind: lead,
      since: lead === "approval" ? null : owedSince(f.session.expectedOutputs),
      agentUserId: candidate?.agentUserId ?? null,
      source: { from: "waiting_on" },
      ...(candidate?.runner ? { runner: candidate.runner } : {}),
    };
  }
  if (candidate) return { kind: "agent", ...candidate };
  return {
    kind: "nobody",
    waitKind: null,
    since: null,
    agentUserId: null,
    source: { from: "roster" },
    reason: "no_agent",
  };
}

/**
 * Name agents for the holder: the S10 attribution order (host machine, else
 * the last-seen key's label), reach, and whether anything runs them
 * (`nobodyRunsOf`, the hand-off roster's rule). The ids come from a session
 * the caller already read through its floor. THROWS on a failed read.
 */
export async function loadHolderAgents(
  agentUserIds: readonly string[],
  now: Date = new Date()
): Promise<Map<string, HolderAgent>> {
  const ids = [...new Set(agentUserIds)].filter(Boolean);
  const out = new Map<string, HolderAgent>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      agentType: users.agentType,
      hostUserId: users.hostUserId,
    })
    .from(users)
    .where(inArray(users.id, ids));
  const agents = rows.filter((r) => r.agentType !== MACHINE_AGENT_TYPE);
  const agentIds = agents.map((r) => r.id);
  const [machines, presence, dispatch] = await Promise.all([
    loadMachineNames(
      agents.map((r) => r.hostUserId).filter((h): h is string => !!h)
    ),
    loadAgentPresence(agentIds, now),
    loadAgentDispatchSummaries(agentIds),
  ]);
  for (const r of agents) {
    const seen = presence.get(r.id);
    const named = actorComputer({
      hostName: r.hostUserId ? machines.get(r.hostUserId)?.name : null,
      keyLabel: seen?.hostLabel,
    });
    const reach = dispatch.get(r.id)?.reach ?? "pull";
    const servedAt = seen?.servedAt ?? null;
    out.set(r.id, {
      agentUserId: r.id,
      name: r.name,
      displayName: named
        ? nameWithComputer(r.name, named)
        : agentDisplayName({ name: r.name }),
      agentType: r.agentType,
      computer: named
        ? {
            agentUserId: named.source === "host" ? r.hostUserId : null,
            name: named.name,
            source: named.source,
          }
        : null,
      reach,
      servedAt,
      nobodyRuns: nobodyRunsOf({
        reach,
        onComputer: !!named,
        servedAt,
        now,
      }),
    });
  }
  return out;
}

/** The verdict with its agent named. An id that names no agent reads as none. */
export function nameHolder(
  verdict: SessionHolderVerdict,
  agents: ReadonlyMap<string, HolderAgent>
): SessionHolder {
  const { agentUserId, ...rest } = verdict;
  return {
    ...rest,
    agent: agentUserId ? (agents.get(agentUserId) ?? null) : null,
  };
}

/**
 * A playbook run's own ending, as the runner it stands for (a run under its
 * own executor leaves no `session_runners` row: its turns are the run's).
 * `null` while it is still going (queued or running), which is no ending.
 * Pure.
 */
export function playbookRunAsRunner(run: {
  status: string;
  startedAt: Date | string;
  completedAt?: Date | string | null;
  error?: string | null;
  summary?: string | null;
}): HolderRunner | null {
  if (run.status === "queued" || run.status === "running") return null;
  const verdict =
    run.status === "completed" || run.status === "proposed"
      ? "done"
      : run.status === "failed"
        ? "failed"
        : run.status === "cancelled"
          ? null
          : "blocked";
  const at = iso(run.completedAt ?? run.startedAt);
  const reason = (run.status === "failed" ? run.error : run.summary)?.trim();
  return {
    harness: null,
    model: null,
    provider: null,
    machineUserId: null,
    processHost: null,
    state: "ended",
    stateSince: at,
    lastSeenAt: at,
    live: false,
    exitCode: null,
    verdict,
    verdictReason: reason || null,
    reasonCode: null,
  };
}

/** The session's newest playbook run, as the holder reads it. */
export interface HolderPlaybookRun {
  status: string;
  startedAt: Date | string;
  completedAt?: Date | string | null;
  error?: string | null;
  summary?: string | null;
  /** The agent the run was dispatched to (`runOn`), else the one that started it. */
  agentUserId: string | null;
  agentName?: string | null;
}

/**
 * A handed session that nobody-running would call "Agent not running", with
 * its newest playbook run in hand. When that run's turns are NEWER than the
 * roster agent's runner, the run is who runs it, in its real state:
 *   running / queued  → working (the executor named);
 *   waiting_on_you    → the person's answer, the executor named;
 *   ended             → the run's own ending as the last run (its verdict).
 * Never "not running" while the run ran more recently. Otherwise the verdict
 * is the rule's, unchanged (with the runner as before). Pure.
 */
export function holderWithPlaybookRun(
  verdict: SessionHolderVerdict,
  own: HolderRunner | null,
  run: HolderPlaybookRun | null
): SessionHolderVerdict {
  const executor: HolderExecutor | null = run
    ? {
        agentUserId: run.agentUserId,
        name: run.agentName?.trim() || null,
        status: run.status,
      }
    : null;
  const ended = run ? playbookRunAsRunner(run) : null;
  const runAt = run ? (iso(run.completedAt ?? run.startedAt) ?? "") : "";
  const ownAt = own ? (own.stateSince ?? own.lastSeenAt ?? "") : "";
  const newer =
    !!run && !!executor && (!own || Date.parse(runAt) > Date.parse(ownAt));
  if (!newer || !run || !executor) {
    return { ...verdict, runner: own };
  }
  if (run.status === "queued" || run.status === "running") {
    return {
      ...verdict,
      kind: "agent",
      waitKind: "agent_work",
      since: iso(run.startedAt),
      runner: null,
      executor,
      source: { from: "playbook_run", status: run.status },
    };
  }
  if (run.status === "waiting_on_you") {
    return {
      ...verdict,
      kind: "person",
      waitKind: "answer",
      since: runAt || verdict.since,
      runner: null,
      executor,
      source: { from: "playbook_run", status: run.status },
    };
  }
  // Ended: the run's own ending is the last run, and it ran last.
  return {
    ...verdict,
    kind: "agent",
    waitKind: "agent_stopped",
    since: runAt || verdict.since,
    runner: ended,
    executor,
    source: { from: "playbook_run", status: run.status },
  };
}

/**
 * The newer of the agent's runner and the session's newest playbook run, as
 * the one "last run" a page tells: a run's turns under its own executor count
 * as much as a worker's (a run last seen 5 days ago must not hide a run that
 * ended an hour ago). The runner wins a tie and when the run has not ended.
 */
export function newestRun(
  runner: HolderRunner | null,
  run: HolderRunner | null
): HolderRunner | null {
  if (!run) return runner;
  if (!runner) return run;
  const when = (r: HolderRunner) =>
    Date.parse(r.stateSince ?? r.lastSeenAt ?? "") || 0;
  return when(run) > when(runner) ? run : runner;
}

/**
 * THE holder's word for a handed session NOBODY RUNS (0497): a verdict whose
 * agent is not at work (`agent_stopped`) moves to `agent_not_running` (ball:
 * the person) when THE rule (`listSessionsNobodyRuns`) says so, and names
 * the agent THE rule names: the latest handed agent that could be waited on,
 * which is the one Needs-you names. The derivation's roster agent may be
 * another one (the starter, or a later hand that cannot be waited on); its
 * runner is then replaced by the NAMED agent's newest runner on the session
 * (`ctx.runners`, the rows the derivation read), so a run that agent did
 * finish is still told (finding 86dca58d), or none when it never ran. Only those
 * rows are read, per owner; a verdict the rule leaves is kept as derived.
 * THROWS on a failed read: the caller makes those rows `unavailable`, never
 * "stopped".
 */
export async function withNobodyRunning(
  verdicts: ReadonlyMap<string, SessionHolderVerdict>,
  ownerOf: ReadonlyMap<string, string>,
  ctx: {
    now: Date;
    /** Each session's runners, as the derivation read them (most recently seen first). */
    runners: ReadonlyMap<string, ReadonlyArray<HolderFactRunner>>;
    database?: typeof db;
  }
): Promise<Map<string, SessionHolderVerdict>> {
  const out = new Map(verdicts);
  const byOwner = new Map<string, string[]>();
  for (const [id, v] of verdicts) {
    const owner = ownerOf.get(id);
    if (
      !owner ||
      v.kind !== "agent" ||
      v.waitKind !== "agent_stopped" ||
      !v.agentUserId
    )
      continue;
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), id]);
  }
  const reads = await Promise.all(
    [...byOwner].map(([owner, sessionIds]) =>
      listSessionsNobodyRuns({
        userId: owner,
        sessionIds,
        now: ctx.now,
        ...(ctx.database ? { database: ctx.database } : {}),
      })
    )
  );
  // The newest playbook run of each session that is about to read "not
  // running": its own turns under its executor are a run too.
  const moving = reads.flatMap((r) => r.sessions.map((s) => s.id));
  const newestRunBySession = new Map<string, HolderPlaybookRun>();
  if (moving.length > 0) {
    const database = ctx.database ?? db;
    const rows = await database
      .select({
        sessionId: playbookRuns.sessionId,
        status: playbookRuns.status,
        startedAt: playbookRuns.startedAt,
        completedAt: playbookRuns.completedAt,
        error: playbookRuns.error,
        summary: playbookRuns.summary,
        runOn: playbookRuns.runOn,
        agentUserId: playbookRuns.agentUserId,
      })
      .from(playbookRuns)
      .where(inArray(playbookRuns.sessionId, moving))
      .orderBy(desc(playbookRuns.startedAt));
    for (const r of rows) {
      if (r.sessionId && !newestRunBySession.has(r.sessionId)) {
        newestRunBySession.set(r.sessionId, {
          status: r.status,
          startedAt: r.startedAt,
          completedAt: r.completedAt,
          error: r.error,
          summary: r.summary,
          agentUserId: r.runOn?.agentUserId ?? r.agentUserId ?? null,
        });
      }
    }
    const ids = [
      ...new Set(
        [...newestRunBySession.values()].flatMap((r) =>
          r.agentUserId ? [r.agentUserId] : []
        )
      ),
    ];
    if (ids.length > 0) {
      const named = await database
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids));
      const names = new Map(named.map((u) => [u.id, u.name]));
      for (const r of newestRunBySession.values()) {
        if (r.agentUserId) r.agentName = names.get(r.agentUserId) ?? null;
      }
    }
  }
  for (const { sessions } of reads) {
    for (const s of sessions) {
      const v = out.get(s.id);
      if (!v) continue;
      const own =
        v.agentUserId === s.agentUserId
          ? v.runner
          : agentRunnerOf(ctx.runners.get(s.id) ?? [], s.agentUserId);
      const notRunning: SessionHolderVerdict = {
        ...v,
        kind: "person",
        waitKind: "agent_not_running",
        agentUserId: s.agentUserId,
        since: s.since.toISOString(),
        source: { from: "nobody_running" },
      };
      // A run's turns under its own executor, newer than the runner, are who
      // runs it: the line then never says "not running" over them.
      const run = newestRunBySession.get(s.id) ?? null;
      const ranLast = holderWithPlaybookRun(
        { ...v, agentUserId: s.agentUserId },
        own,
        run
      );
      out.set(
        s.id,
        ranLast.executor ? ranLast : { ...notRunning, runner: own }
      );
    }
  }
  return out;
}

/** The session-row fields the holder reads. */
export interface HolderSessionRow {
  id: string;
  userId: string;
  status: string;
  channelId: string | null;
  agentIds: string[] | null;
  expectedOutputs: unknown;
  startedAt?: Date | string | null;
  closedAt?: Date | string | null;
  updatedAt?: Date | string | null;
}

/**
 * The holder of one session, read on its own — for a door that does not build
 * the continuation packet (Hub GET /focus-sessions/:id when the packet is
 * withheld from an app key). One row of {@link readSessionHolders}, the read
 * the list and graph rows run too. The packet derives the same answer from
 * the sections it already read, through the same loaders. The row must
 * already be read through the caller's floor. A failed read is
 * `unavailable`, never "nobody".
 */
export async function readSessionHolder(
  row: HolderSessionRow,
  ctx: { userId: string; roster?: boolean; database?: typeof db; now?: Date }
): Promise<SessionHolderSection> {
  return (
    (await readSessionHolders([row], ctx)).get(row.id) ?? holderUnavailable()
  );
}

/**
 * THE holder of MANY sessions, in a bounded number of reads whatever their
 * number: the runners (one query), the external agents (one query, plus a
 * few for the sessions that have one), the liveness (taken from `live` when
 * the caller already attached it, else one batch), the waiting-on (one
 * collector call for every session) and the agents' names (four queries). An
 * ended session needs none of them.
 *
 * EMPTY vs FAILED, per row: a read that failed makes `unavailable` every row
 * that needed it (a row whose liveness is `null`, a row whose agent could not
 * be named), never "nobody". Every row is in the map. Rows are read through
 * the caller's floor.
 */
export async function readSessionHolders(
  rows: readonly HolderSessionRow[],
  ctx: {
    userId: string;
    roster?: boolean;
    /** A bound key's workspace: the waiting-on's PR facts are read under it. */
    lens?: string;
    database?: typeof db;
    now?: Date;
    /**
     * Liveness already read for these rows (`attachSessionLiveness`, same
     * reader): not read again. A row absent from it is read; a `null` is a
     * failed read and stays one.
     */
    live?: ReadonlyMap<string, SessionActivityLive | null>;
    /**
     * Liveness the caller is reading for these same rows right now: awaited
     * once the holder's own facts are read, so both reads run together and
     * the liveness is never read twice. A row absent from its answer is
     * `unavailable`, never read again.
     */
    liveRead?: Promise<ReadonlyMap<string, SessionActivityLive | null>>;
  }
): Promise<Map<string, SessionHolderSection>> {
  const now = ctx.now ?? new Date();
  const database = ctx.database ?? db;
  const out = new Map<string, SessionHolderSection>();
  const sessionOf = (row: HolderSessionRow) => ({
    status: row.status,
    agentIds: row.agentIds,
    expectedOutputs: row.expectedOutputs,
    startedAt: row.startedAt,
    closedAt: row.closedAt,
    updatedAt: row.updatedAt,
  });
  const open: HolderSessionRow[] = [];
  for (const row of rows) {
    const ended = ["done", "lost"].includes(
      sessionStatusCategory(row.status) ?? ""
    );
    if (!ended) {
      open.push(row);
      continue;
    }
    const verdict = deriveSessionHolder({
      session: sessionOf(row),
      externalAgent: null,
      runners: [],
      live: { turnInFlight: false, since: null, lastAt: null },
      waitingOn: [],
      now: now.getTime(),
    });
    out.set(row.id, { status: "ok", holder: nameHolder(verdict, new Map()) });
  }
  if (open.length === 0) return out;

  const ids = open.map((r) => r.id);
  const toRead = ctx.liveRead ? [] : open.filter((r) => !ctx.live?.has(r.id));
  let facts: {
    externalAgents: Map<string, SessionExternalAgent | null>;
    runners: Map<string, SessionRunner[]>;
    liveness: Map<string, SessionActivityLive | null>;
    waitingOn: Map<string, WaitingOnMark[]>;
  };
  try {
    const [externalAgents, runners, liveness, waitingOn] = await Promise.all([
      readSessionExternalAgentsFor(ids, database),
      loadSessionRunnersFor(ids, { database, limit: 100, now }),
      toRead.length > 0
        ? loadSessionLiveness(
            { userId: ctx.userId, roster: !!ctx.roster },
            toRead
          )
        : Promise.resolve(new Map<string, SessionActivityLive | null>()),
      readWaitingOnFor(
        {
          userId: ctx.userId,
          roster: ctx.roster,
          ...(ctx.lens !== undefined ? { lens: ctx.lens } : {}),
        },
        new Map(ids.map((id) => [id, sessionWaitingOnQuestion(id)]))
      ),
    ]);
    facts = {
      externalAgents,
      runners,
      liveness: ctx.liveRead ? new Map(await ctx.liveRead) : liveness,
      waitingOn,
    };
  } catch (err) {
    logger.warn({ err, sessions: ids.length }, "session holder read failed");
    for (const id of ids) out.set(id, holderUnavailable());
    return out;
  }

  const verdicts = new Map<string, SessionHolderVerdict>();
  for (const row of open) {
    const live = ctx.live?.has(row.id)
      ? ctx.live.get(row.id)
      : facts.liveness.get(row.id);
    if (!live) {
      out.set(row.id, holderUnavailable());
      continue;
    }
    verdicts.set(
      row.id,
      deriveSessionHolder({
        session: sessionOf(row),
        externalAgent: facts.externalAgents.get(row.id) ?? null,
        runners: facts.runners.get(row.id) ?? [],
        live,
        waitingOn: facts.waitingOn.get(row.id) ?? [],
        now: now.getTime(),
      })
    );
  }

  // A handed session nobody runs is the person's (0497). A failed read makes
  // the rows it could move `unavailable`, never "stopped".
  try {
    const moved = await withNobodyRunning(
      verdicts,
      new Map(open.map((r) => [r.id, r.userId])),
      { now, database, runners: facts.runners }
    );
    for (const [id, v] of moved) verdicts.set(id, v);
  } catch (err) {
    logger.warn(
      { err, sessions: verdicts.size },
      "session holder: nobody-running read failed"
    );
    for (const [id, v] of [...verdicts]) {
      if (v.kind === "agent" && v.waitKind === "agent_stopped") {
        verdicts.delete(id);
        out.set(id, holderUnavailable());
      }
    }
  }

  const agentIds = [...verdicts.values()].flatMap((v) =>
    v.agentUserId ? [v.agentUserId] : []
  );
  let agents: Map<string, HolderAgent> | null = new Map();
  if (agentIds.length > 0) {
    try {
      agents = await loadHolderAgents(agentIds, now);
    } catch (err) {
      logger.warn(
        { err, agents: agentIds.length },
        "session holder agents read failed"
      );
      agents = null;
    }
  }
  for (const [id, verdict] of verdicts) {
    out.set(
      id,
      verdict.agentUserId && agents === null
        ? holderUnavailable()
        : { status: "ok", holder: nameHolder(verdict, agents ?? new Map()) }
    );
  }
  return out;
}

/**
 * THE holder on every list and graph row (sessions cockpit C5): the
 * `attachNextMove` / `attachSessionLiveness` family's member for "who has
 * it", run AFTER liveness so its `live` is reused, never read twice. Same
 * floor as the rows' door. Each row gets `holder`, a section: `unavailable`
 * when a fact it needed could not be read, never "nobody".
 */
export async function attachSessionHolder<
  R extends HolderSessionRow & { live?: SessionActivityLive | null },
>(
  rows: readonly R[],
  ctx: {
    userId: string;
    roster?: boolean;
    /** A bound key's workspace (the graph door's `boundWorkspaceId`). */
    lens?: string;
    database?: typeof db;
    now?: Date;
    /** Liveness being read for these rows (`readSessionHolders`' `liveRead`). */
    liveRead?: Promise<ReadonlyMap<string, SessionActivityLive | null>>;
  }
): Promise<Array<R & { holder: SessionHolderSection }>> {
  const live = new Map<string, SessionActivityLive | null>();
  for (const r of rows) {
    if (r.live !== undefined) live.set(r.id, r.live);
  }
  const holders = await readSessionHolders(rows, { ...ctx, live });
  return rows.map((r) => ({
    ...r,
    holder: holders.get(r.id) ?? holderUnavailable(),
  }));
}

export const HOLDER_UNAVAILABLE_REASON =
  "Who has this session could not be read.";

export function holderUnavailable(): SessionHolderSection {
  return { status: "unavailable", reason: HOLDER_UNAVAILABLE_REASON };
}

/**
 * WHO IS RUNNING IT — pod admin's reading of a session's live run, from the
 * pod's ONE holder read (`continuation.holder` on `focusSessions.get`, and
 * `holder` on each `focusSessions.list` row with `nextMove: true`;
 * `session-holder.ts`). Nothing here derives who holds a session or whether a
 * run is live: the holder says it, its `runner` says where and how, and the
 * wait kind's mark comes from `resolveWaitKindState`.
 *
 *   • A session's run line (`sessionRunView`): the live run ("Claude on
 *     devbox · Working since …"), a handed session waiting for its agent to
 *     start ("Starting…"), an ended one (its verdict the mark, its exit code
 *     one rung down), the handed session nobody runs (`agent_not_running`:
 *     its agent's last run on it, when one ran, else "not started yet"),
 *     an open one with no agent on it at all (`unhanded`: one to hand it
 *     to), or nothing (OMIT). A failed holder read is `failed`, never
 *     "nothing".
 *   • An agent's live runs (`liveRunsOf`) and a computer's running agents
 *     (`runningByAgent`), from the same holder on each list row.
 *   • Why its agent's run cannot run (`cannotRunOf`): the held code of the
 *     one cannot-run vocabulary the holder's runner carries (`reasonCode`,
 *     0557), its line, and the ONE pod admin page its door opens
 *     (`cannotRunDoorHref`; a door with no page here shows the line only).
 *   • Who else could take a session nobody runs, and takes its work
 *     (`handOffCandidates`), which act leads (`notRunningActs`: another
 *     agent when one can take it, else resuming a paused agent in place, else
 *     its start fix), the ONE page each start refusal's fix names
 *     (`wakeFixDoor`), and where to go when no agent takes the work
 *     (`noTakerDoor`).
 *
 * Pure: no React, no tRPC. Words through the vocabulary door.
 */
import {
  ROUTE_REFUSAL_REASONS,
  cannotRunDoor,
  heldCannotRunCode,
  resolveObjectNoun,
  resolveRouteRefusalLine,
  resolveRunnerStateLabel,
  resolveWaitKindLabel,
  type CannotRunCode,
  type CannotRunDoor,
  type RouteRefusalReason,
} from "@synap-core/types/vocabulary";
import { navHref } from "../../../lib/console-nav";
import type { Locale } from "@synap-core/types/i18n";
import { resolveWaitKindState, type UnitTone } from "@synap-core/types/units";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";

/** The holder's agent, as the holder names it (`HolderAgent`). */
/** Who runs a playbook run that names no agent: Synap AI itself. */
export const EXECUTOR_SYNAP_AI = "Synap AI, for this playbook";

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
  /** Why, with the verdict (the run's own words); absent on an older pod. */
  verdictReason?: string | null;
  /** Why it cannot run: a held cannot-run code (0557); absent on an older pod. */
  reasonCode?: string | null;
  /** It replaced an earlier run of the session by its claim (the run fence); absent = none. */
  tookOver?: {
    epoch: number | null;
    from: {
      /** Its computer's name, else the host it named; null = unknown. */
      computer: string | null;
      lastSeenAt: string;
    };
  };
}

export interface HolderLike {
  /** Whose move (`agent` | `person` | `nobody`); absent on an older pod. */
  kind?: string;
  /** Nobody only: `ended`, or `no_agent` (no agent is on it). */
  reason?: string | null;
  waitKind: string | null;
  since: string | null;
  agent: HolderAgentLike | null;
  runner: HolderRunnerLike | null;
  /**
   * The session's newest playbook run, when it ran more recently than the
   * agent's runner: who actually runs it. The `agent` stays the one it was
   * handed to. Absent on an older pod.
   */
  executor?: {
    agentUserId: string | null;
    name: string | null;
    status: string;
  };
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

/** How an agent's run on the session ended, as the holder's runner said it. */
export interface LastRun {
  endedAt: string | null;
  /** Its verdict token (`RUN_VERDICTS`: done, blocked, failed); null = it said none. */
  verdict: string | null;
  /** Why, with the verdict, in the run's own words; null = it said none. */
  reason: string | null;
  /** Its exit code or signal, as it said it; null = it said none. */
  exitCode: string | null;
}

export type SessionRunView =
  /** The holder read failed: said, with a retry; never "nobody runs it". */
  | { kind: "failed" }
  /** No run of an agent to tell: the section is omitted. */
  | { kind: "none" }
  /** Open, and no agent is on it at all (holder `nobody`, `no_agent`): one to hand it to. */
  | { kind: "unhanded" }
  | {
      kind: "live";
      agent: RunAgent;
      computer: RunComputer | null;
      tone: UnitTone;
      /** What the run says it is doing ("Working", "Waiting for your answer"). */
      label: string;
      since: string | null;
      /**
       * It took over from an earlier run that stopped answering (the run
       * fence): its run number, the earlier run's computer (its name, else
       * the host it named, as the pod reads it; null = unknown) and when that
       * run was last heard from. Absent = none.
       */
      tookOver?: { epoch: number; computer: string | null; stoppedAt: string };
    }
  | ({
      kind: "ended";
      agent: RunAgent;
      computer: RunComputer | null;
    } & LastRun)
  /** Handed, no run of it yet: its agent and "Starting…". */
  | {
      kind: "starting";
      agent: RunAgent;
      computer: RunComputer | null;
      tone: UnitTone;
    }
  | {
      kind: "not_running";
      agent: RunAgent;
      computer: RunComputer | null;
      tone: UnitTone;
      /** "Agent not running" (the wait kind's word). */
      label: string;
      since: string | null;
      /**
       * Its agent's newest run on the session, ended: it WAS picked up, and
       * this is how that run ended. null = no run of it ever (handed, not
       * started yet).
       */
      lastRun: LastRun | null;
      /** Why that run cannot run (`cannotRunOf`); null = not known. */
      cannotRun: CannotRunWhy | null;
    };

/** Why a run cannot run: its held code, and the page that clears it here (null = none). */
export interface CannotRunWhy {
  code: CannotRunCode;
  href: string | null;
}

/** The anchor of the review settings' "agents may push to GitHub" card. */
export const GITHUB_PUSH_ANCHOR = "github-push";

/**
 * THE pod admin page each cannot-run door opens (`CANNOT_RUN_DOORS`, keys,
 * never URLs). Exhaustive on purpose: a new door decides here whether pod
 * admin has its page; null = none yet, and the reason shows its line with
 * no button (never a dead link).
 */
const CANNOT_RUN_DOOR_PAGES: Record<CannotRunDoor, (() => string) | null> = {
  "pod-admin:settings/review#github-push": () =>
    `${navHref("settings")}#${GITHUB_PUSH_ANCHOR}`,
  "pod-admin:code-host/connect": null,
  "pod-admin:settings/control-plane": null,
  "pod-admin:settings/updates": () => navHref("updates"),
  "cp:mint-enabled": null,
  // Handing a session to another agent is done on the session, not on a
  // settings page.
  "session:hand-off": null,
};

/** The page a cannot-run door opens in pod admin, or null when it has none. */
export function cannotRunDoorHref(door: unknown): string | null {
  if (typeof door !== "string" || !Object.hasOwn(CANNOT_RUN_DOOR_PAGES, door))
    return null;
  return CANNOT_RUN_DOOR_PAGES[door as CannotRunDoor]?.() ?? null;
}

/**
 * Why a run cannot run, from the code the pod read (a runner's `reasonCode`,
 * a needs-you row's `notRunningAgent.cannotRun.code`): a HELD code of the
 * vocabulary and its page, else null (unknown or transient: nothing to say
 * beyond "Agent not running").
 */
export function cannotRunOf(code: unknown): CannotRunWhy | null {
  const held = heldCannotRunCode(code);
  if (!held) return null;
  return { code: held, href: cannotRunDoorHref(cannotRunDoor(held)) };
}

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

/** How the holder's runner ended (it is not live). */
function lastRunOf(runner: HolderRunnerLike): LastRun {
  return {
    endedAt: runner.stateSince ?? runner.lastSeenAt,
    verdict: runner.verdict?.trim() || null,
    reason: runner.verdictReason?.trim() || null,
    exitCode: runner.exitCode?.trim() || null,
  };
}

/** A session's run line (see the header). */
export function sessionRunView(
  section: HolderSectionLike | null | undefined,
  /** The session is still open (not done, failed or cancelled). */
  open = true
): SessionRunView {
  if (!section || section.status !== "ok") return { kind: "failed" };
  const { holder } = section;
  const agent = holder.agent;
  // A playbook run turning under its own executor: it is who runs it, by the
  // name the run carries, else "Synap AI, for this playbook".
  const executor = holder.executor;
  const whoRuns = (a: HolderAgentLike): RunAgent =>
    executor
      ? {
          id: executor.agentUserId ?? "synap-ai",
          name:
            executor.name?.trim() ||
            (executor.agentUserId ? runAgent(a).name : EXECUTOR_SYNAP_AI),
        }
      : runAgent(a);
  if (!agent)
    return open && holder.kind === "nobody" && holder.reason === "no_agent"
      ? { kind: "unhanded" }
      : { kind: "none" };
  if (holder.waitKind === "agent_not_running") {
    return {
      kind: "not_running",
      agent: whoRuns(agent),
      computer: executor ? null : runComputer(agent),
      tone: resolveWaitKindState(holder.waitKind).tone,
      label: resolveWaitKindLabel(holder.waitKind),
      since: holder.since,
      // The holder names the agent's newest runner on the session (THE
      // holder read keeps it for the agent it names): a run that ended is
      // history to tell, never "nothing has picked it up" (finding 86dca58d).
      lastRun:
        holder.runner && !holder.runner.live ? lastRunOf(holder.runner) : null,
      // Why that run cannot run (0557), when its runner carries a held code.
      cannotRun:
        holder.runner && !holder.runner.live
          ? cannotRunOf(holder.runner.reasonCode)
          : null,
    };
  }
  const runner = holder.runner;
  // The run waits on the person's answer: its executor is live, asking.
  if (executor && !runner && holder.waitKind === "answer") {
    return {
      kind: "live",
      agent: whoRuns(agent),
      computer: null,
      tone: resolveWaitKindState(holder.waitKind).tone,
      label: resolveWaitKindLabel(holder.waitKind),
      since: holder.since,
    };
  }
  if (!runner) {
    // Working by the roster's live rule, with no runner row to name.
    if (holder.waitKind === "agent_work") {
      return {
        kind: "live",
        agent: whoRuns(agent),
        computer: executor ? null : runComputer(agent),
        tone: resolveWaitKindState(holder.waitKind).tone,
        label: resolveWaitKindLabel(holder.waitKind),
        since: holder.since,
      };
    }
    // Handed, and no run of it yet: the wake has not started it (THE rule
    // turns this into `agent_not_running` once its window passes).
    if (open && holder.waitKind === "agent_stopped") {
      return {
        kind: "starting",
        agent: whoRuns(agent),
        computer: executor ? null : runComputer(agent),
        tone: resolveWaitKindState("agent_work").tone,
      };
    }
    return { kind: "none" };
  }
  if (runner.live) {
    const computer = executor ? null : runComputer(agent);
    const took = runner.tookOver;
    return {
      kind: "live",
      agent: whoRuns(agent),
      computer,
      tone: resolveWaitKindState(holder.waitKind).tone,
      label:
        resolveRunnerStateLabel(runner.state) ||
        resolveWaitKindLabel(holder.waitKind),
      since: runner.stateSince ?? holder.since,
      ...(took && took.epoch !== null
        ? {
            tookOver: {
              epoch: took.epoch,
              computer: took.from.computer,
              stoppedAt: took.from.lastSeenAt,
            },
          }
        : {}),
    };
  }
  return {
    kind: "ended",
    agent: whoRuns(agent),
    computer: executor ? null : runComputer(agent),
    ...lastRunOf(runner),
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

/**
 * Whether any row's run moves on its own (live, or handed and starting):
 * what bounds a list's refetch. A settled list (nothing runs, or nobody runs
 * what was handed) is read again only when a write invalidates it.
 */
export function runsMove(rows: readonly SessionRowLike[]): boolean {
  return rows.some((row) => {
    const kind = sessionRunView(row.holder).kind;
    return kind === "live" || kind === "starting";
  });
}

/** A session handed to an agent that is not running it yet, a door to it. */
export interface WaitingRun {
  sessionId: string;
  title: string;
  tone: UnitTone;
  /** "Starting…" is the caller's word; this is the wait kind's ("Agent not running"). */
  label: string | null;
  /** Handed and its window not passed yet (`starting`), or nobody runs it. */
  kind: "starting" | "not_running";
}

/**
 * The sessions handed to this agent that nobody runs yet ("Waiting to
 * start"), in the list's order: the holder names this agent and its run
 * line reads starting or not running (`sessionRunView`).
 */
export function waitingRunsOf(
  rows: readonly SessionRowLike[],
  agentId: string
): WaitingRun[] {
  return rows.flatMap((row) => {
    const h = row.holder;
    if (h?.status !== "ok" || h.holder.agent?.agentUserId !== agentId)
      return [];
    const view = sessionRunView(h);
    if (view.kind !== "starting" && view.kind !== "not_running") return [];
    return [
      {
        sessionId: row.id,
        title:
          resolveSessionTitle({ title: row.title, goal: row.goal }) ||
          resolveObjectNoun("session"),
        tone: view.tone,
        label: view.kind === "not_running" ? view.label : null,
        kind: view.kind,
      },
    ];
  });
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
  p: {
    /** The session's work protocol. */
    work: string;
    /** The agent it is handed to now, never offered again; null = none. */
    except: string | null;
  }
): RosterAgentLike[] {
  return agents
    .filter(
      (a) =>
        a.agentUserId !== p.except &&
        a.canTakeYourWork &&
        a.allowedWork.includes(p.work) &&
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

export type NotRunningAct = "resume" | "fix_wake" | "hand_off";

/**
 * The acts on a session nobody runs, the first one filled. Another agent
 * that can take it leads (the work moves now); its own agent's fix is the
 * other act: a paused agent is resumed in place (`resume`, with Undo), any
 * other reason it cannot start opens the page its fix names (`wakeFixDoor`).
 * With no candidate the fix leads. Absent when neither applies (never a
 * dead button).
 */
export function notRunningActs(p: {
  /** Its agent's wake, as the roster reads it; null = not on the roster. */
  wake: { state: string; why: string | null } | null;
  /** The page its wake fix names, when there is one. */
  fixHref: string | null;
  candidates: number;
}): { primary: NotRunningAct | null; secondary: NotRunningAct | null } {
  const why = p.wake?.state === "cant_wake" ? p.wake.why : null;
  const fix =
    why === "paused" ? "resume" : why && p.fixHref ? "fix_wake" : null;
  const hand = p.candidates > 0 ? "hand_off" : null;
  if (hand) return { primary: hand, secondary: fix };
  return { primary: fix, secondary: null };
}

/** Where a start fix is made, by kind of page (the words are the caller's). */
export type WakeFixDoorKind = "move" | "marketplace" | "computer";

/**
 * THE page each start refusal's fix names (`resolveAgentWakeRefusalFix` says
 * the sentence): no_template → the Marketplace; no_computer (the agent is on
 * no computer) → its agent page's "Computer" section, where it is moved onto
 * one (`#computer`); no_waker, computer_offline, wakes_off → its computer's
 * "Starts its agents" card (`#start-agents`); cli_outdated → its computer's
 * update card (`#update`), where "Update now" is. paused has no page: it is
 * resumed in place (`notRunningActs`). No page fits the rest
 * (binding_broken: the roster names no connector; no_template_wake: nothing
 * starts it) → null, no act. A page needs no door to itself: on the agent's
 * own page `agentHref` is null.
 */
export function wakeFixDoor(
  why: string | null | undefined,
  at: {
    agentHref: string | null;
    computerHref: (id: string) => string;
    computerId: string | null;
    marketplaceHref: string;
  }
): { kind: WakeFixDoorKind; href: string } | null {
  switch (why) {
    case "no_template":
      return { kind: "marketplace", href: at.marketplaceHref };
    case "no_computer":
      return at.agentHref
        ? { kind: "move", href: `${at.agentHref}#${MOVE_ANCHOR}` }
        : null;
    case "no_waker":
    case "computer_offline":
    case "wakes_off":
      return at.computerId
        ? {
            kind: "computer",
            href: `${at.computerHref(at.computerId)}#${START_AGENTS_ANCHOR}`,
          }
        : null;
    case "cli_outdated":
      return at.computerId
        ? {
            kind: "computer",
            href: `${at.computerHref(at.computerId)}#${UPDATE_ANCHOR}`,
          }
        : null;
    default:
      return null;
  }
}

/**
 * Why a handed agent nobody runs cannot start (its wake on the roster;
 * null = it could start, or it is not on the roster) and the ONE page its
 * fix names (`wakeFixDoor`): what the session page and every needs-you card
 * about it read, so the card offers the session page's own fix.
 */
export function notRunningFixOf(
  agents: readonly RosterAgentLike[],
  agentId: string,
  at: {
    agentHref: string | null;
    computerHref: (id: string) => string;
    marketplaceHref: string;
  }
): {
  own: RosterAgentLike | null;
  why: string | null;
  door: { kind: WakeFixDoorKind; href: string } | null;
} {
  const own = agents.find((a) => a.agentUserId === agentId) ?? null;
  const why = own?.wake.state === "cant_wake" ? own.wake.why : null;
  return {
    own,
    why,
    door: wakeFixDoor(why, {
      ...at,
      computerId: own?.computer?.agentUserId ?? null,
    }),
  };
}

/** The computer page's anchors a fix lands on (focused on arrival). */
export const START_AGENTS_ANCHOR = "start-agents";
export const TAKES_ANCHOR = "takes";
/** The computer page's update card ("Update now"): a `cli_outdated` fix lands here. */
export const UPDATE_ANCHOR = "update";
/** The agent page's "Computer" section, where it is moved onto one. */
export const MOVE_ANCHOR = "computer";

/**
 * Where to go when NO agent takes a session's work (the EXPLAIN state): the
 * computer whose Takes refuses it (its agent's first, else any of the
 * person's agents that would take the work but for its computer), else the
 * Agents page.
 */
export function noTakerDoor(
  agents: readonly RosterAgentLike[],
  currentAgentId: string,
  work: string
):
  | { kind: "takes"; computerId: string; computerName: string }
  | { kind: "agents" } {
  const refusedByComputer = (a: RosterAgentLike) =>
    a.canTakeYourWork &&
    !a.paused &&
    !a.allowedWork.includes(work) &&
    !!a.computer?.agentUserId;
  const own = agents.find(
    (a) => a.agentUserId === currentAgentId && refusedByComputer(a)
  );
  const pick = own ?? agents.find(refusedByComputer);
  return pick?.computer?.agentUserId
    ? {
        kind: "takes",
        computerId: pick.computer.agentUserId,
        computerName: pick.computer.name,
      }
    : { kind: "agents" };
}

/**
 * A refused hand-off, in the person's words: the pod's typed reason
 * (`data.reasonCode` from `focusSessions.attachAgent`: paused, not_owned,
 * wrong_reach, not_member, wrong_work) through the route's refusal line
 * (`resolveRouteRefusalLine`, en + fr). Null for no typed reason: the caller
 * then says it could not hand it over, never the pod's raw sentence.
 */
export function handOffRefusalWords(
  reasonCode: unknown,
  p: {
    who: string;
    work: string;
    takes: readonly string[];
    locale?: Locale;
  }
): string | null {
  if (
    typeof reasonCode !== "string" ||
    !(ROUTE_REFUSAL_REASONS as readonly string[]).includes(reasonCode)
  )
    return null;
  return resolveRouteRefusalLine({
    reason: reasonCode as RouteRefusalReason,
    who: p.who,
    work: p.work,
    takes: p.takes,
    locale: p.locale,
  });
}

/**
 * The Agents page's view model — pure, so every rule here is unit-tested.
 *
 * It composes the shared rules in `@synap-core/types/agents` (the ONE agent
 * mark, the ONE whose-agent direction, host humanizing) — the same ones the
 * browser and relay Settings › Agents read — and adds only what the console
 * needs on top: the status pill tone, one plain sentence per row, the join
 * with `diagnose.agents` standings, and the roster order.
 */

import {
  agentDirectionOf,
  agentMarkText,
  isSynapAccountSeat,
  resolveAgentMark,
  resolveAgentRunsOn,
  type AgentDirection,
  type AgentRunsOn,
  type AgentMark,
  type AgentMarkRowLike,
  type AgentReachRowLike,
  type AgentTemplateRef,
  type AgentWake,
} from "@synap-core/types/agents";
import {
  resolveAgentWakeRefusalFix,
  resolveAgentWakeRefusalLabel,
  resolveAgentWakeStateLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import type { UnitTone } from "@synap-core/types/units";
import {
  yourAiView,
  type SynapAiStatusLike,
} from "../../intelligence/_lib/intelligence-model";
import { computerHref, navHref } from "../../../../lib/console-nav";
import {
  setupCommandFor,
  type SetupCommand,
} from "../../devices/_lib/computer-model";
import {
  wakeFixDoor,
  type WakeFixDoorKind,
} from "../../../_lib/object/agent-runs";
import type { StatusKind } from "../../components/status-pill";
import { AGENT_MARK_STATUS } from "../../components/status-tone";

/** The slice of an `agentUsers.list` row this page reads. */
export interface AgentRosterRowLike
  extends AgentMarkRowLike, AgentReachRowLike {
  email?: string | null;
  /** It acts on the viewer's behalf (one of its keys is linked to them). */
  operatedByViewer?: boolean;
  /** `users.created_via`. */
  origin?: string | null;
  direction?: string | null;
  isPersonalAgent?: boolean | null;
  /** The person who created it — its owner (the scorecard's read floor, with pod admins). */
  createdByUserId?: string | null;
  /** Its open `agent/connect` request, when the viewer may decide it. */
  pendingProposalId?: string | null;
  /** `/approve-agents?keys=…` for its pending keys, when the viewer may approve them. */
  approveUrl?: string | null;
  /** The computer it runs on (`host_user_id`), named by the pod. */
  hostComputer?: { id: string; name: string } | null;
  /** 0395: the OS user it runs as on that computer, and its job. */
  hostSeat?: string | null;
  agentRole?: string | null;
  /** When its owner or a pod admin paused it (`agentUsers.setPaused`); null = not paused. */
  pausedAt?: string | Date | null;
  /** Its stored metadata; its limits (`capabilities`) decide its role. */
  agentMetadata?: unknown;
}

/** The slice of a `diagnose.agents` standing this page reads. */
export interface AgentStandingLike {
  agentUserId: string;
  approveRate: number;
  refuseRate: number;
  scoredTotal: number;
}

export interface AgentRowView<
  R extends AgentRosterRowLike = AgentRosterRowLike,
> {
  row: R;
  mark: AgentMark;
  status: { kind: StatusKind; label: string };
  /** One plain sentence: where the agent stands, in words. */
  sentence: string;
  direction: AgentDirection;
  /** A key or connect request waits on a person — the row's one action. */
  needsReview: boolean;
  /** The viewer is the agent's owner (so its scorecard is readable to them). */
  ownedByViewer: boolean;
  /** Lifetime approve / refuse standing, when the viewer may see it. */
  standing: AgentStandingLike | null;
}

/** Short pill words per mark — the sentence carries the detail. */
const PILL_LABEL: Record<AgentMark["kind"], string> = {
  builtIn: "Built-in",
  seen: "Active",
  stale: "Quiet",
  approve: "Needs approval",
  waiting: "Not called yet",
  disconnected: "Disconnected",
  noKey: "No key",
  unmeasured: "Unknown",
};

/**
 * It reaches the pod through the person's Synap account (mcp.synap.live): its
 * own identity, the Synap account seat (0400). Disconnecting it here revokes
 * the key that connector holds; this page is where that is done (founder
 * decision 3 of 4 Nov 2026).
 */
export function viaSynapAccount(row: AgentRosterRowLike): boolean {
  return isSynapAccountSeat(row.hostSeat);
}

/** What a pause does, in one line: the fact a person needs before pausing. */
export const AGENT_PAUSE_NOTE = "Takes no new work until you resume it.";

/** Paused by its owner or a pod admin: it takes no work until resumed. */
export function isAgentPaused(row: Pick<AgentRosterRowLike, "pausedAt">) {
  return row.pausedAt != null;
}

export function agentNeedsReview(row: AgentRosterRowLike): boolean {
  return (row.pendingKeys ?? 0) > 0 || !!row.pendingProposalId;
}

/**
 * Where a waiting agent is decided: its pending keys' approval page (the one
 * `synap init` opens) when the pod offers it to this viewer, else its connect
 * request in Review's Access view.
 */
export function agentReviewHref(row: AgentRosterRowLike): string {
  if (row.approveUrl) return row.approveUrl;
  return navHref("review", {
    type: "access",
    focus: row.pendingProposalId ?? undefined,
  });
}

/** The page of the computer an agent runs on; null when it runs on none. */
export function hostComputerHref(row: AgentRosterRowLike): string | null {
  return row.hostComputer ? computerHref(row.hostComputer.id) : null;
}

/** Why the pod cannot hand this agent work, as a sentence. */
const REACH_ERROR_SENTENCE: Record<string, string> = {
  ambiguous:
    "More than one connector is set up for it, so the pod cannot tell which to use.",
  tool_missing: "The connector it was set up with has been removed.",
  tool_inactive: "The connector it was set up with is turned off.",
  not_an_agent_tool: "It is set up with a connector that cannot run agents.",
  malformed: "Its connector is set up wrong.",
};

export function reachErrorSentence(code: string | null | undefined): string {
  return (
    (code ? REACH_ERROR_SENTENCE[code] : undefined) ??
    "The pod cannot reach it through its connector."
  );
}

/**
 * One sentence for the row. `relative` renders an ISO instant ("3d ago") —
 * the console's own `formatRelative`, injected so this stays pure.
 */
export function agentStatusSentence(
  row: AgentRosterRowLike,
  mark: AgentMark,
  relative: (iso: string) => string
): string {
  // The computer it runs on, by its name, beats the label of the key it
  // was last seen with — one "on …", never both.
  const where = row.hostComputer?.name ?? mark.host;
  const on = where ? ` on ${where}` : "";
  switch (mark.kind) {
    case "builtIn":
      return "Built into the pod — it needs no key.";
    case "unmeasured":
      return "This pod does not report when its agents were last seen.";
    case "approve":
      return "Waiting for your approval before it can connect.";
    case "disconnected":
      return mark.seenAt
        ? `Disconnected — no live key. Last seen ${relative(mark.seenAt)}${on}.`
        : "Disconnected — no live key.";
    case "waiting":
      return "Has a key but has not called the pod yet.";
    case "noKey":
      return "Never connected — it has no key yet.";
    case "seen":
    case "stale": {
      const text = agentMarkText(mark, relative) ?? "Seen";
      const pending = agentNeedsReview(row)
        ? " Another key is waiting for your approval."
        : "";
      return mark.kind === "stale"
        ? `Quiet — ${text.charAt(0).toLowerCase()}${text.slice(1)}${on}.${pending}`
        : `${text}${on}.${pending}`;
    }
  }
}

/**
 * Join the roster with the standings (on `agentUserId`) and the viewer, and
 * order it: rows that wait on a person first, then most recently seen, then
 * by name.
 */
export function buildAgentRoster<R extends AgentRosterRowLike>(
  rows: readonly R[],
  standings: readonly AgentStandingLike[],
  viewerId: string | null,
  relative: (iso: string) => string,
  now: number = Date.now()
): AgentRowView<R>[] {
  const byAgent = new Map(standings.map((s) => [s.agentUserId, s]));
  const views = rows.map((row): AgentRowView<R> => {
    const mark = resolveAgentMark(row, now);
    const needsReview = agentNeedsReview(row);
    const paused = isAgentPaused(row);
    // A waiting key still outranks a pause: it is the row's one action.
    const status =
      needsReview && mark.kind !== "approve"
        ? { kind: "stale" as const, label: PILL_LABEL.approve }
        : paused
          ? { kind: "stale" as const, label: resolveStatusLabel("paused") }
          : {
              kind:
                mark.kind === "stale" ? "stale" : AGENT_MARK_STATUS[mark.tone],
              label: PILL_LABEL[mark.kind],
            };
    const base = viaSynapAccount(row)
      ? `${agentStatusSentence(row, mark, relative)} Through your Synap account.`
      : agentStatusSentence(row, mark, relative);
    return {
      row,
      mark,
      status,
      sentence: paused ? `Paused: it takes no work. ${base}` : base,
      direction: agentDirectionOf(row),
      needsReview,
      ownedByViewer:
        !!viewerId && !!row.createdByUserId && row.createdByUserId === viewerId,
      standing: byAgent.get(row.id) ?? null,
    };
  });
  return views.sort((a, b) => {
    if (a.needsReview !== b.needsReview) return a.needsReview ? -1 : 1;
    const sa = a.mark.seenAt ?? "";
    const sb = b.mark.seenAt ?? "";
    if (sa !== sb) return sa < sb ? 1 : -1;
    return (a.row.name ?? "").localeCompare(b.row.name ?? "");
  });
}

/** "79% approved of 120 reviewed" — `null` when nothing was decided yet. */
export function standingLine(s: AgentStandingLike | null): string | null {
  if (!s || s.scoredTotal === 0) return null;
  return `${Math.round(s.approveRate * 100)}% approved of ${s.scoredTotal} reviewed`;
}

/** "2 live · 1 waiting · 3 revoked" — only the non-zero parts. */
export function keyCountsLine(row: AgentRosterRowLike): string {
  const parts: string[] = [];
  if (row.activeKeys) parts.push(`${row.activeKeys} live`);
  if (row.pendingKeys) parts.push(`${row.pendingKeys} waiting`);
  if (row.revokedKeys) parts.push(`${row.revokedKeys} revoked`);
  return parts.length > 0 ? parts.join(" · ") : "No keys";
}

const ORIGIN_LINE: Record<string, string> = {
  cli: "Connected from a terminal (synap init)",
  ui: "Made or added by a person",
  device: "Came with an approved computer",
  system: "Made by the pod for itself",
  "intelligence-service": "An Intelligence persona the pod runs",
};

/**
 * Where the agent came from, in words; `null` when the pod did not record it.
 * The Synap account seat wins over `created_via`: that door stamps none of
 * its own, so such an agent would read as made in a terminal.
 */
export function originLine(
  origin: string | null | undefined,
  hostSeat?: string | null
): string | null {
  if (isSynapAccountSeat(hostSeat))
    return "Connected through your Synap account (mcp.synap.live)";
  if (!origin) return null;
  return ORIGIN_LINE[origin] ?? null;
}

/**
 * The roster rows `agentUsers.removeByUserId(creatorId)` would remove — every
 * agent that creator made. The roster is the viewer's floor, so this is what
 * the viewer can SEE; the pod may remove more (stated in the confirm copy).
 */
export function agentsByCreator<R extends AgentRosterRowLike>(
  rows: readonly R[],
  creatorId: string
): R[] {
  return rows.filter((r) => r.createdByUserId === creatorId);
}

// ─── Wake: can the pod get it working, and if not, what to do ──────────

/** The slice of an `agentUsers.roster` agent this page reads. */
export interface AgentWakeRowLike {
  agentUserId: string;
  template: AgentTemplateRef | null;
  wake: AgentWake;
}

/**
 * Where the roster's wake read stands: its agents by id once read, or the
 * read failed. Loading is not a failure, and a failure is never "no agent".
 */
export type AgentWakeSource =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "read"; byAgent: ReadonlyMap<string, AgentWakeRowLike> };

export type AgentWakeView =
  /** Still reading, or the roster does not list it (the pod's own agents). */
  | { kind: "unknown" }
  /** The roster read failed: said, never drawn as "can't start". */
  | { kind: "unavailable" }
  | {
      kind: "known";
      /** The template's name, or `null` when its type names none. */
      template: string | null;
      /** "Ready" · "Can start" · "Can’t start" (the vocabulary's words). */
      state: string;
      cantWake: boolean;
      /** Why not, in a few words; only when it can't wake. */
      why: string | null;
      /** Why not, as the pod's token (`wake.why`): which act fixes it. */
      reason: string | null;
      /** What to do about it, one sentence; only when it can't wake. */
      fix: string | null;
      /**
       * The command its computer runs so it can start agents (`no_waker`),
       * for that computer's OS (`setupCommandFor`); null when the OS is not
       * known here (the computer's own card then hands it over).
       */
      setup: SetupCommand | null;
      /** The page the fix names (`wakeFixDoor`), when there is one. */
      fixHref: string | null;
      /** Which page that is, for its words. */
      fixKind: WakeFixDoorKind | null;
    };

/** Index the roster's agents by id: the join this page makes with `list`. */
export function agentWakeSource(read: {
  isLoading: boolean;
  isError: boolean;
  data?: { agents: readonly AgentWakeRowLike[] } | null;
}): AgentWakeSource {
  if (read.isError) return { status: "failed" };
  if (read.isLoading || !read.data) return { status: "loading" };
  return {
    status: "read",
    byAgent: new Map(read.data.agents.map((a) => [a.agentUserId, a])),
  };
}

/**
 * One agent's wake, in words, with the door its fix names. The state and
 * reason come from the pod (`deriveAgentWake`, served by `agentUsers.roster`);
 * the words from the vocabulary door. Nothing is derived here.
 * `hostPlatform` is its computer's OS when the viewer can read it: the setup
 * command is OS-aware, never the macOS/Linux one handed to any computer.
 */
export function agentWakeView(
  row: AgentRosterRowLike,
  source: AgentWakeSource,
  hostPlatform?: string | null
): AgentWakeView {
  if (source.status === "failed") return { kind: "unavailable" };
  if (source.status === "loading") return { kind: "unknown" };
  const read = source.byAgent.get(row.id);
  if (!read) return { kind: "unknown" };
  const cantWake = read.wake.state === "cant_wake";
  const why = cantWake ? read.wake.why : null;
  // THE map (`wakeFixDoor`); on its own page an agent needs no door to itself.
  const door = wakeFixDoor(why, {
    agentHref: null,
    computerHref,
    computerId: row.hostComputer?.id ?? null,
    marketplaceHref: navHref("marketplace"),
  });
  return {
    kind: "known",
    template: read.template?.label ?? null,
    state: resolveAgentWakeStateLabel(read.wake.state),
    cantWake,
    why: why ? resolveAgentWakeRefusalLabel(why) : null,
    reason: why,
    fix: why ? resolveAgentWakeRefusalFix(why) : null,
    setup:
      why === "no_waker" && hostPlatform ? setupCommandFor(hostPlatform) : null,
    fixHref: door?.href ?? null,
    fixKind: door?.kind ?? null,
  };
}

/**
 * "Claude Code · Can’t start: No computer" — `null` when nothing is known. An
 * agent with no template names none (the pod's own agents need none); when
 * that is why it can't wake, the reason says so.
 */
export function agentWakeLine(view: AgentWakeView): string | null {
  if (view.kind !== "known") return null;
  const state = view.why ? `${view.state}: ${view.why}` : view.state;
  return view.template ? `${view.template} · ${state}` : state;
}

// ─── The list, grouped by how each agent runs (variant A, 10–11 Dec 2026) ──

/**
 * How one agent runs (`resolveAgentRunsOn`, the ONE rule): its direction, the
 * computer it sits on, and how the roster's wake read says the pod would
 * start it. While that read is loading or failed, an agent on no computer
 * reads as connecting by itself, which is what the pod can prove.
 */
export function agentRunsOnOf(
  row: AgentRosterRowLike,
  wakes: AgentWakeSource
): AgentRunsOn {
  const read = wakes.status === "read" ? wakes.byAgent.get(row.id) : undefined;
  return resolveAgentRunsOn({
    direction: agentDirectionOf(row),
    onComputer: !!row.hostComputer,
    wakeHow: read?.wake.how ?? null,
  });
}

/** The three groups, in the order the list draws them. */
export type AgentGroups<R extends AgentRosterRowLike = AgentRosterRowLike> =
  Record<AgentRunsOn, AgentRowView<R>[]>;

/** Split rows into the three groups, each keeping the roster's order. */
export function groupAgentsByRunsOn<R extends AgentRosterRowLike>(
  views: readonly AgentRowView<R>[],
  wakes: AgentWakeSource
): AgentGroups<R> {
  const out: AgentGroups<R> = { managed: [], computer: [], self: [] };
  for (const v of views) out[agentRunsOnOf(v.row, wakes)].push(v);
  return out;
}

/**
 * Who an agent works for: the person who brought it (or whose Synap AI it
 * is), or the pod itself for the pod's own agents. `null` when the pod did
 * not record a person for an agent people brought (never guessed).
 */
export type AgentOwner = { kind: "pod" } | { kind: "person"; id: string };

export function agentOwnerOf(row: AgentRosterRowLike): AgentOwner | null {
  if (row.isPersonalAgent && row.createdByUserId)
    return { kind: "person", id: row.createdByUserId };
  if (agentDirectionOf(row) === "house") return { kind: "pod" };
  return row.createdByUserId
    ? { kind: "person", id: row.createdByUserId }
    : null;
}

/** The "Works for" filter's value for one row: a person's id, or `pod`. */
export function agentOwnerKey(row: AgentRosterRowLike): string | null {
  const o = agentOwnerOf(row);
  return o === null ? null : o.kind === "pod" ? "pod" : o.id;
}

/**
 * The state a row draws (founder polish rule 1: mark the exception, not the
 * default). A healthy agent is a quiet dot and when it was last seen; words
 * appear only where the reader is needed: Needs your OK, Paused, Not
 * connected. `exception` keys the Status filter.
 */
export type AgentException = "needs_your_ok" | "paused" | "not_connected";

export interface AgentListMark {
  tone: UnitTone;
  /** The word, only for an exception. */
  word: string | null;
  /** When it was last seen (an ISO instant), for a dot with no word. */
  seenAt: string | null;
  /** The dot's accessible name when no word is drawn ("Active", "Idle"). */
  label: string;
  exception: AgentException | null;
}

/** The Status filter's values, in the order its menu lists them. */
export const AGENT_EXCEPTIONS: readonly AgentException[] = [
  "needs_your_ok",
  "paused",
  "not_connected",
];

export function agentListMark(view: AgentRowView): AgentListMark {
  const exception: AgentException | null = view.needsReview
    ? "needs_your_ok"
    : isAgentPaused(view.row)
      ? "paused"
      : // The pod's own agents need no key: never "Not connected". A
        // person's Synap AI does: with no live key it is not connected.
        (view.direction === "external" || !!view.row.isPersonalAgent) &&
          (view.mark.kind === "disconnected" || view.mark.kind === "noKey")
        ? "not_connected"
        : null;
  if (exception) {
    const word = resolveStatusLabel(exception);
    return {
      tone: exception === "not_connected" ? "textMuted" : "warning",
      word,
      seenAt: null,
      label: word,
      exception,
    };
  }
  const active = resolveStatusLabel("active");
  const idle = resolveStatusLabel("idle");
  switch (view.mark.kind) {
    case "seen":
      return {
        tone: "success",
        word: null,
        seenAt: view.mark.seenAt,
        label: active,
        exception,
      };
    case "stale":
      return {
        tone: "textMuted",
        word: null,
        seenAt: view.mark.seenAt,
        label: idle,
        exception,
      };
    case "builtIn":
      return {
        tone: "success",
        word: null,
        seenAt: null,
        label: active,
        exception,
      };
    default:
      return {
        tone: "textMuted",
        word: null,
        seenAt: null,
        label: idle,
        exception,
      };
  }
}

/** The person's own Synap AI as the list's mark: Paused, Not connected, or a dot. */
export function yourAiMark(s: SynapAiStatusLike): AgentListMark {
  if (s.paused) {
    const word = resolveStatusLabel("paused");
    return {
      tone: "warning",
      word,
      seenAt: null,
      label: word,
      exception: "paused",
    };
  }
  if (!s.connected) {
    const word = resolveStatusLabel("not_connected");
    return {
      tone: "textMuted",
      word,
      seenAt: null,
      label: word,
      exception: "not_connected",
    };
  }
  return {
    tone: "success",
    word: null,
    seenAt: null,
    label: yourAiView(s).status.label,
    exception: null,
  };
}

// ─── Add agent: first how it runs, then the one next step ──────────────

/** The ways a person can add an agent (Managed by Synap: the pod makes those). */
export type AddAgentWay = Exclude<AgentRunsOn, "managed">;

export type AddAgentStep =
  /** Go where it is added: one computer's page, or Devices (`computerId` null). */
  | { kind: "page"; computerId: string | null }
  /** No computer yet: the one command that connects one first. */
  | { kind: "setup" }
  /** An AI app: the one command that connects it. */
  | { kind: "connect" };

/**
 * The step after "how it runs". On a computer: the person's only computer's
 * page (its Add agent), Devices when they have several or the read failed
 * (their computers are listed there, never a guessed "none"), the setup
 * command when they have none.
 */
export function addAgentNextStep(
  way: AddAgentWay,
  computers: {
    data?: readonly { id: string }[] | null;
    isError: boolean;
  }
): AddAgentStep {
  if (way === "self") return { kind: "connect" };
  if (computers.isError || !computers.data)
    return { kind: "page", computerId: null };
  if (computers.data.length === 0) return { kind: "setup" };
  return {
    kind: "page",
    computerId: computers.data.length === 1 ? computers.data[0]!.id : null,
  };
}

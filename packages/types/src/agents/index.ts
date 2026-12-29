/**
 * Agent connection — the ONE rule for "has an agent reached this pod, and
 * which one was seen last".
 *
 * Browser Home (the "Connect your agent" invite) and Relay's first-run screen
 * ("Your agents can reach you here") both answer this question. They read the
 * same `agentUsers.list` rows and must never disagree, so the rule lives here
 * and neither surface re-derives it.
 *
 * Its only import is the vocabulary leaf, which is itself pure and
 * dependency-free: this leaf is loaded by Electron, React Native and Node alike.
 */

import {
  type AGENT_BINDING_ERROR_LABELS,
  type AGENT_REACH_LABELS,
  type SESSION_POST_INTENT_LABELS,
  resolveAgentBindingErrorLabel,
  resolveAgentReachLabel,
} from "../vocabulary/index.js";
import {
  resolveActionLabel,
  resolveObjectNoun,
  resolveStatusLabel,
} from "../vocabulary/index.js";
import { resolveServiceName } from "../service-marks/index.js";
import type { SessionPostIntent } from "./session-post.js";
import { resolveUnitState, type UnitStateView } from "../units/state.js";
import { LIVE_RUN_STATUSES } from "../units/run-status.js";
import { workClockIn } from "../work-clock/index.js";

/**
 * The one command that connects a person's own agents (Claude Code, Codex,
 * Cursor…) to their pod. Every surface that invites them to connect shows this
 * exact string, so the copy cannot drift from what the CLI accepts.
 */
export const AGENT_CONNECT_COMMAND = "npx @synap-core/cli init";

/** The slice of an `agentUsers.list` row this rule reads. */
export interface AgentPresenceLike {
  id: string;
  name: string | null;
  /**
   * When the agent last called the pod. `null` / absent = it never has.
   * A string is accepted because tRPC without a transformer serialises dates.
   */
  lastSeenAt?: Date | string | null;
}

export type AgentConnection =
  /** No agent has ever called the pod (or the pod has no agents at all). */
  | { kind: "never" }
  /**
   * The pod has agents but does not report when they were last seen (a pod
   * older than the `lastSeenAt` field). NOT "never": nobody measured it.
   */
  | { kind: "unmeasured" }
  /** At least one agent has; `agent` is the one seen most recently. */
  | {
      kind: "seen";
      agent: { id: string; name: string | null; lastSeenAt: Date };
      /** How many OTHER agents have also been seen. */
      others: number;
    };

function seenAt(value: AgentPresenceLike["lastSeenAt"]): Date | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Resolve the connection state from the roster rows.
 *
 * A row whose timestamp cannot be parsed counts as not seen: it proves
 * nothing, and "seen" is the state that hides the invite. Rows that do not
 * carry the field at all are `unmeasured`, never `never`: an older pod cannot
 * tell, and saying "no agent connected" to someone whose agent is working
 * would be a calm, wrong screen.
 */
export function resolveAgentConnection(
  rows: readonly AgentPresenceLike[]
): AgentConnection {
  let latest: { row: AgentPresenceLike; at: Date } | null = null;
  let seenCount = 0;
  for (const row of rows) {
    const at = seenAt(row.lastSeenAt);
    if (!at) continue;
    seenCount += 1;
    if (!latest || at.getTime() > latest.at.getTime()) latest = { row, at };
  }
  if (!latest) {
    const measured =
      rows.length === 0 || rows.some((row) => "lastSeenAt" in row);
    return measured ? { kind: "never" } : { kind: "unmeasured" };
  }
  return {
    kind: "seen",
    agent: { id: latest.row.id, name: latest.row.name, lastSeenAt: latest.at },
    others: seenCount - 1,
  };
}

// ---------------------------------------------------------------------------
// Agent MARK — one agent's state as a mark (kind + tone + words), for every
// surface that lists agents (browser Settings › Agents, relay Settings › AI &
// agents). Before this rule each surface derived its own and they disagreed:
// the same agent read "Disconnected" on the desktop and a green "Seen" on the
// phone.
// ---------------------------------------------------------------------------

/**
 * Seen more than this many days ago ⇒ `stale`: neutral, never healthy green.
 * A week is one working cycle — an agent a person uses at all calls at least
 * that often, so older silence is worth noticing, not yet an error.
 */
export const AGENT_STALE_AFTER_DAYS = workClockIn("stuck", "days");

/** The slice of an `agentUsers.list` row the mark reads. */
export interface AgentMarkRowLike extends AgentPresenceLike {
  /** Raw instance label of the key last seen (`api_keys.instance_id`). */
  host?: string | null;
  /** Live keys. Absent on a pod older than V1 G3. */
  activeKeys?: number;
  /** Keys awaiting the person's approval. Absent on older pods. */
  pendingKeys?: number;
  /**
   * Keys that existed and can no longer authenticate (revoked or expired).
   * The ONLY evidence for "Disconnected". Absent on older pods ⇒ never claimed.
   */
  revokedKeys?: number;
  /** The pod made this agent for itself and it never held a key. */
  builtIn?: boolean;
  /**
   * The pod's answer to "may THIS viewer disconnect it" (owner or pod admin).
   * Absent on older pods ⇒ offered, and the pod's refusal is said plainly.
   */
  viewerCanDisconnect?: boolean;
  /** The ONE approval door for its pending keys, for this viewer; `null` = none. */
  approveUrl?: string | null;
}

export type AgentMarkKind =
  /** The pod's own agent — no key to connect, nothing to cut. */
  | "builtIn"
  /** Called the pod within `AGENT_STALE_AFTER_DAYS`. */
  | "seen"
  /** Called the pod, but longer ago than `AGENT_STALE_AFTER_DAYS`. */
  | "stale"
  /** Its only key awaits the person's approval — the person's move. */
  | "approve"
  /** A live key, and it has never called. */
  | "waiting"
  /** It had a key, the key was revoked or expired, and no live or pending one is left. */
  | "disconnected"
  /** It never had a key (nor a call): nothing has started. */
  | "noKey"
  /** The pod does not report presence (older pod): no mark at all. */
  | "unmeasured";

/** A tone token — each surface maps it to its own chip / dot. Never a colour. */
export type AgentMarkTone = "success" | "warning" | "danger" | "neutral";

export interface AgentMark {
  kind: AgentMarkKind;
  tone: AgentMarkTone;
  /**
   * The mark's words WITHOUT the time — `null` = no mark (unmeasured). When
   * `seenAt` is set the surface appends its relative time ("Seen" + " 3m ago"):
   * this package has no relative-time formatter, and value formatting is its
   * own SSOT (`.claude/rules/vocabulary.md`), so the time clause is the one
   * part each surface formats.
   */
  label: string | null;
  /** ISO instant of the last call, or `null` (never / unmeasured / builtIn). */
  seenAt: string | null;
  /** Readable machine / client name (`humanizeAgentHost`), or `null`. */
  host: string | null;
  /** A live or pending key exists AND this viewer may cut it. */
  canDisconnect: boolean;
  /** Where to approve its pending keys (the pod's door), or `null`. */
  approveUrl: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** A machine-minted id segment: long hex, or digits only. */
const ID_RE = /^(?:[0-9a-f]{8,}|\d+)$/i;
/** Transport prefixes a door stamps on an instance label; they name no machine. */
const TRANSPORT_SEGMENTS = new Set(["mcp", "oauth", "hub", "cli", "key"]);

/**
 * An instance label as a person reads it. Labels are written by the door that
 * minted the key — `mcp:<userId>:<podId>` (the claude.ai connector),
 * `oauth:<clientId>:<userId>`, or whatever the CLI sent (a hostname). Keeps the
 * readable segments (a machine or client name), drops ids and transport
 * prefixes; `null` when nothing readable is left.
 */
export function humanizeAgentHost(
  raw: string | null | undefined
): string | null {
  if (raw == null) return null;
  const parts = raw
    .split(/[:/|]/)
    .map((p) => p.trim().replace(/\.local$/i, ""))
    .filter(
      (p) =>
        p.length > 0 &&
        !UUID_RE.test(p) &&
        !ID_RE.test(p) &&
        !TRANSPORT_SEGMENTS.has(p.toLowerCase())
    );
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * The ONE agent mark. Order of the rules, and why:
 *  1. `builtIn` — key-based presence says nothing about the pod's own agents.
 *  2. unmeasured — a pod that serves no `lastSeenAt` gets no mark, never a guess.
 *  3. `approve` — no live key but one awaits approval: the person's move
 *     outranks everything the agent did before.
 *  4. no live key, a revoked/expired one on record ⇒ `disconnected`. Without
 *     that evidence (field absent, or zero) it is never claimed.
 *  5. seen ⇒ `seen`, or `stale` past `AGENT_STALE_AFTER_DAYS`.
 *  6. never seen: a live key ⇒ `waiting` ("Waiting for first call"); no key at
 *     all ⇒ `noKey` ("No key yet") — "Waiting for first call" there would
 *     promise a call that cannot come, since there is no key to call with.
 */
export function resolveAgentMark(
  row: AgentMarkRowLike | null | undefined,
  now: number = Date.now()
): AgentMark {
  const host = humanizeAgentHost(row?.host);
  const active = row?.activeKeys ?? 0;
  const pending = row?.pendingKeys ?? 0;
  const canDisconnect =
    !!row &&
    !row.builtIn &&
    active + pending > 0 &&
    row.viewerCanDisconnect !== false;
  const approveUrl = (pending > 0 && row?.approveUrl) || null;
  const mark = (
    kind: AgentMarkKind,
    tone: AgentMarkTone,
    label: string | null,
    seenAt: string | null = null
  ): AgentMark => ({
    kind,
    tone,
    label,
    seenAt,
    host,
    canDisconnect,
    approveUrl,
  });

  if (!row) return mark("unmeasured", "neutral", null);
  if (row.builtIn)
    return { ...mark("builtIn", "neutral", "Built-in"), host: null };
  const connection = resolveAgentConnection([row]);
  if (connection.kind === "unmeasured")
    return mark("unmeasured", "neutral", null);
  const seenAt =
    connection.kind === "seen"
      ? connection.agent.lastSeenAt.toISOString()
      : null;

  if (active === 0 && pending > 0) {
    return mark("approve", "warning", "Key awaiting your approval", seenAt);
  }
  if (active === 0 && (row.revokedKeys ?? 0) > 0) {
    return mark("disconnected", "danger", "Disconnected", seenAt);
  }
  if (connection.kind === "seen") {
    const ageMs = now - connection.agent.lastSeenAt.getTime();
    return ageMs > AGENT_STALE_AFTER_DAYS * 86_400_000
      ? mark("stale", "neutral", "Seen", seenAt)
      : mark("seen", "success", "Seen", seenAt);
  }
  if (active > 0) return mark("waiting", "neutral", "Waiting for first call");
  return mark("noKey", "neutral", "No key yet");
}

/**
 * The mark's full words, given the surface's relative rendering of `seenAt`
 * ("3m ago"). Composition lives here so the two surfaces cannot word it
 * differently: seen/stale ⇒ "Seen 3m ago"; any other mark with a last call ⇒
 * "Disconnected · seen 3m ago"; otherwise the label alone. `null` = no mark.
 */
export function agentMarkText(
  mark: AgentMark,
  relativeSeen: (iso: string) => string
): string | null {
  if (mark.label == null) return null;
  if (!mark.seenAt) return mark.label;
  const rel = relativeSeen(mark.seenAt);
  if (!rel) return mark.label;
  if (mark.kind === "seen" || mark.kind === "stale")
    return `${mark.label} ${rel}`;
  return `${mark.label} · seen ${rel}`;
}

// ---------------------------------------------------------------------------
// Agent DIRECTION — whose agent is this: one the person brought to the pod
// (`external`), or the pod's own intelligence (`house`: the twin, the capture
// and form agents, Intelligence Service personas).
//
// WHY. `builtIn` answers a different question ("would a key-based mark lie
// about it?") and is false for an IS persona, because the registry mints it a
// hub key — so every persona listed among "your agents". Direction is decided
// from ORIGIN alone, never from keys, and the pod computes it once
// (`agentUsers.list` → `direction`) so every surface reads the same value.
// ---------------------------------------------------------------------------

/**
 * Every value `users.created_via` may hold for an agent. The database column
 * is typed with this union (`AgentCreatedVia`, `@synap/database`), so a new
 * writer value fails the build until it is added here, and adding it here
 * fails the build until {@link AGENT_DIRECTION_BY_ORIGIN} classifies it.
 */
export const AGENT_ORIGINS = [
  "cli",
  "ui",
  "system",
  "intelligence-service",
  "device",
] as const;
export type AgentOrigin = (typeof AGENT_ORIGINS)[number];

export type AgentDirection = "external" | "house";

/**
 * Every origin, classified. `satisfies Record<AgentOrigin, …>` is the coverage
 * floor: an unclassified origin is a missing key, and the build stops.
 *  - `cli`  — a person ran `synap init` for their own agent;
 *  - `ui`   — a person made or activated it from the app (an add-on agent);
 *  - `system` — the pod made it for itself (twin, capture, form agents);
 *  - `intelligence-service` — an IS persona the pod runs;
 *  - `device` — a person approved a computer (and the agents on it) through
 *    the device flow (`/setup/device`, MACHINE-IDENTITY-PLAN §4).
 */
export const AGENT_DIRECTION_BY_ORIGIN = {
  cli: "external",
  ui: "external",
  system: "house",
  "intelligence-service": "house",
  device: "external",
} as const satisfies Record<AgentOrigin, AgentDirection>;

/** The slice of an agent row the direction reads. */
export interface AgentDirectionInput {
  /** `users.created_via` (`agentUsers.list` → `origin`). */
  origin: string | null | undefined;
  isPersonalAgent?: boolean | null;
}

/**
 * The ONE direction rule:
 *  1. a personal agent (the twin) is the pod's own, whatever its origin says;
 *  2. a known origin → its classification;
 *  3. no origin (an agent older than migration 0225 that 0285 did not
 *     backfill) or an origin this build does not know → `external`. Hiding a
 *     person's connected agent under "the pod's own" is the worse error, so the
 *     unknown case is shown as theirs — the same stance `builtIn` takes on NULL.
 */
export function resolveAgentDirection(
  row: AgentDirectionInput
): AgentDirection {
  if (row.isPersonalAgent === true) return "house";
  const origin = row.origin;
  if (
    origin != null &&
    Object.prototype.hasOwnProperty.call(AGENT_DIRECTION_BY_ORIGIN, origin)
  ) {
    return AGENT_DIRECTION_BY_ORIGIN[origin as AgentOrigin];
  }
  return "external";
}

/** A roster row as a surface receives it (`agentUsers.list`). */
export interface ServedAgentDirectionRow {
  /** The pod's own answer (`agentUsers.list` → `direction`), when it sends one. */
  direction?: string | null;
  /** `users.created_via` — what an older pod without `direction` still sends. */
  origin?: string | null;
  isPersonalAgent?: boolean | null;
}

/**
 * Whose agent a SERVED roster row is: the pod's `direction` when it sent a
 * known one, else {@link resolveAgentDirection} over the origin it did send.
 * Surfaces read this, never `builtIn` — `builtIn` is "pod-made AND never
 * keyed", so a keyed IS persona has `builtIn: false` and would be listed as
 * the person's own agent.
 */
export function agentDirectionOf(row: ServedAgentDirectionRow): AgentDirection {
  if (row.direction === "house" || row.direction === "external") {
    return row.direction;
  }
  return resolveAgentDirection({
    origin: row.origin,
    isPersonalAgent: row.isPersonalAgent,
  });
}

// ---------------------------------------------------------------------------
// Agent WRITE MODE — how an agent's writes land, as ONE rule + ONE sentence.
// ---------------------------------------------------------------------------

/**
 * How one agent's writes land (founder, 2026-09-28: "reversible writes act"):
 *  - `pod-default`      — creates and edits apply directly with Undo;
 *  - `create-with-undo` — only creates apply directly (a stricter preset);
 *  - `ask-first`        — every change asks (the agent's "Require approval"
 *                          override, or the pod default switched off for a
 *                          strict agent).
 * Deletions and structural changes ask in every mode (engine floors).
 */
export type AgentWriteMode = "pod-default" | "create-with-undo" | "ask-first";

export interface AgentWriteModeInput {
  /** The agent's named override (`agentMetadata.governancePosture`), if any. */
  posture: string | null | undefined;
  /** Is the pod default (`@reversible` rule) on? */
  podDefaultEnabled: boolean;
  /** Legacy rung-5 flag — only matters when the pod default is off. */
  writesRequireProposal: boolean;
}

/** The ONE derivation — the pod computes it, every surface reads it. */
export function resolveAgentWriteMode(
  input: AgentWriteModeInput
): AgentWriteMode {
  if (input.posture === "ask-first") return "ask-first";
  if (input.posture === "create-with-undo") return "create-with-undo";
  if (input.podDefaultEnabled) return "pod-default";
  // Pod default off: a strict agent proposes everything; a non-strict one
  // (twin / capture) keeps the platform floor's creates and edits.
  return input.writesRequireProposal ? "ask-first" : "pod-default";
}

/** The ONE sentence per mode — summary line and switch caption both read it. */
export const AGENT_WRITE_MODE_LINE: Record<AgentWriteMode, string> = {
  "pod-default":
    "Creates and edits apply directly with Undo; deletions and structural changes ask you.",
  "create-with-undo":
    "Creates apply directly with Undo; edits, deletions and structural changes ask you.",
  "ask-first": "Every change asks you first.",
};

/**
 * Every write mode, in the order a person is offered them — which is also
 * looser → stricter: each mode asks for everything the one before it asks for.
 */
export const AGENT_WRITE_MODES = [
  "pod-default",
  "create-with-undo",
  "ask-first",
] as const satisfies readonly AgentWriteMode[];

/**
 * Which side set the mode an agent's writes actually follow:
 *  - `agent`       — the agent's own named override;
 *  - `computer`    — the computer it runs on, whose mode is stricter (the
 *                    host step: an agent on a computer is judged as itself AND
 *                    as its computer, and the stricter answer wins);
 *  - `pod-default` — neither has an override: the pod default decides.
 */
export type AgentWriteModeDecidedBy = "agent" | "computer" | "pod-default";

/** One side of {@link effectiveAgentWriteMode}: its mode, and whether it named one. */
export interface AgentWriteModeSide {
  mode: AgentWriteMode;
  /** Its stored override (`governancePosture`), null = follows the pod default. */
  posture: string | null | undefined;
}

/**
 * How an agent's writes REALLY land: the stricter of its own mode and its
 * computer's (`AGENT_WRITE_MODES` order), the same "stricter wins" the
 * resolver's host step applies to each write (`resolveAgentGovernanceDecision`,
 * founder decision b955033e "never looser"). On a tie the agent's own side is
 * named: the computer changed nothing.
 */
export function effectiveAgentWriteMode(
  own: AgentWriteModeSide,
  computer?: AgentWriteModeSide | null
): { mode: AgentWriteMode; decidedBy: AgentWriteModeDecidedBy } {
  const rank = (m: AgentWriteMode) => AGENT_WRITE_MODES.indexOf(m);
  if (computer && rank(computer.mode) > rank(own.mode)) {
    return { mode: computer.mode, decidedBy: "computer" };
  }
  return {
    mode: own.mode,
    decidedBy: isAgentWriteMode(own.posture) ? "agent" : "pod-default",
  };
}

/**
 * The effective write mode as the pod serves it (`agentUsers.governance`
 * `effective`, Hub `GET /agent-users/:id/governance` `effective`). `line` is
 * `AGENT_WRITE_MODE_LINE[writeMode]`; `computer` is the computer the agent
 * runs on (null when it runs on none), named so a surface can link to it when
 * `decidedBy` is `computer`.
 */
export interface AgentEffectiveWriteMode {
  writeMode: AgentWriteMode;
  line: string;
  decidedBy: AgentWriteModeDecidedBy;
  computer: { id: string; name: string | null } | null;
}

export function isAgentWriteMode(v: unknown): v is AgentWriteMode {
  return (
    typeof v === "string" &&
    (AGENT_WRITE_MODES as readonly string[]).includes(v)
  );
}

/**
 * The mode a person is offered first when they ADD or APPROVE an agent
 * (founder, 2026-11-02: "the normal one … accept every undoable option to be
 * automatic"): the pod default, which acts on reversible writes with Undo.
 */
export const RECOMMENDED_AGENT_WRITE_MODE: AgentWriteMode = "pod-default";

export interface AgentWriteModeChoice {
  mode: AgentWriteMode;
  /** The short name of the choice. */
  label: string;
  /** What it does, in one sentence: `AGENT_WRITE_MODE_LINE[mode]`. */
  line: string;
  recommended: boolean;
}

const AGENT_WRITE_MODE_LABEL: Record<AgentWriteMode, string> = {
  "pod-default": "Acts, with Undo",
  "create-with-undo": "Creates only",
  "ask-first": "Checks with you",
};

/**
 * THE list a person chooses from, on every surface that adds an agent or
 * changes how its writes land (pod-admin `/device`, the agent page, Relay,
 * the CLI). A surface draws these rows; it never writes its own labels.
 */
export const AGENT_WRITE_MODE_CHOICES: readonly AgentWriteModeChoice[] =
  AGENT_WRITE_MODES.map((mode) => ({
    mode,
    label: AGENT_WRITE_MODE_LABEL[mode],
    line: AGENT_WRITE_MODE_LINE[mode],
    recommended: mode === RECOMMENDED_AGENT_WRITE_MODE,
  }));

/**
 * The pod posture a mode is stored as (`applyAgentPosture`): `pod-default`
 * is NO posture (the agent follows the pod rule), the others are the named
 * postures of `@synap/governance-policy/postures`.
 */
export function agentPostureOfWriteMode(
  mode: AgentWriteMode
): "create-with-undo" | "ask-first" | null {
  return mode === "pod-default" ? null : mode;
}

// ---------------------------------------------------------------------------
// Agent REACH — how the pod reaches an agent, as a mark (tone + glyph + words).
// The pod computes the reach (`resolveAgentReach`) and serves it with the
// binding on `agentUsers.list` / Hub `GET /agent-users`; every surface draws
// this ONE mark from those two fields and never re-derives it.
// ---------------------------------------------------------------------------

/** Every reach the pod serves (`services/agent-dispatch/agent-binding.ts`). */
export const AGENT_REACHES = ["pod", "dispatch", "pull"] as const;
export type AgentReach = (typeof AGENT_REACHES)[number];

/** Every reason the pod gives for a binding it cannot use. */
export const AGENT_BINDING_ERROR_CODES = [
  "ambiguous",
  "tool_missing",
  "tool_inactive",
  "not_an_agent_tool",
  "malformed",
] as const;
export type AgentBindingErrorCode = (typeof AGENT_BINDING_ERROR_CODES)[number];

// Coverage floors: a reach or an error code without its words fails the build,
// and so does a word for a value this union does not have.
type _ReachWords =
  Exclude<AgentReach, keyof typeof AGENT_REACH_LABELS> extends never
    ? Exclude<keyof typeof AGENT_REACH_LABELS, AgentReach> extends never
      ? true
      : never
    : never;
const _reachWords: _ReachWords = true;
type _BindingWords =
  Exclude<
    AgentBindingErrorCode,
    keyof typeof AGENT_BINDING_ERROR_LABELS
  > extends never
    ? Exclude<
        keyof typeof AGENT_BINDING_ERROR_LABELS,
        AgentBindingErrorCode
      > extends never
      ? true
      : never
    : never;
const _bindingWords: _BindingWords = true;
// A coordination-post intent without its words fails the build too.
type _IntentWords =
  Exclude<
    SessionPostIntent,
    keyof typeof SESSION_POST_INTENT_LABELS
  > extends never
    ? Exclude<
        keyof typeof SESSION_POST_INTENT_LABELS,
        SessionPostIntent
      > extends never
      ? true
      : never
    : never;
const _intentWords: _IntentWords = true;
void _reachWords;
void _bindingWords;
void _intentWords;

/** The slice of an `agentUsers.list` row the reach mark reads. */
export interface AgentReachRowLike {
  /** Absent on a pod older than the dispatch binding ⇒ no mark, never a guess. */
  reach?: string | null;
  binding?: {
    toolId: string | null;
    provider: string | null;
    /** Set when the edge exists but the binding cannot be used. */
    error?: { code: string; message: string } | null;
  } | null;
}

/** A glyph TOKEN — each surface maps it to its own icon. */
export type AgentReachGlyph = "pod" | "dispatch" | "pull" | "failed";

export interface AgentReachMark {
  reach: AgentReach;
  tone: AgentMarkTone;
  glyph: AgentReachGlyph;
  /** A few words, never a sentence. */
  label: string;
  /** The bound connector's tool id, or `null` (not bound / not served). */
  toolId: string | null;
  /** The provider token the binding names (`resolveServiceName` it), or `null`. */
  provider: string | null;
  /** The binding is broken: the pod's code + diagnostic. `null` = healthy / unbound. */
  error: { code: string; message: string } | null;
}

/**
 * The ONE reach mark:
 *  1. no `reach` served, or one this build does not know ⇒ `null` (no mark):
 *     an older pod cannot tell, and "Connects in" would be a guess;
 *  2. `dispatch` with a binding error ⇒ the FAILED mark, worded by the error
 *     (`danger`) — a broken binding is never shown as a calm "sends it work";
 *  3. `dispatch` ⇒ `success` — the pod can hand it work;
 *  4. `pod` / `pull` ⇒ `neutral`: a fact about the agent, nothing to fix.
 */
export function resolveAgentReachMark(
  row: AgentReachRowLike | null | undefined
): AgentReachMark | null {
  const reach = row?.reach;
  if (!reach || !(AGENT_REACHES as readonly string[]).includes(reach)) {
    return null;
  }
  const r = reach as AgentReach;
  const binding = r === "dispatch" ? (row?.binding ?? null) : null;
  const base = {
    reach: r,
    toolId: binding?.toolId ?? null,
    provider: binding?.provider ?? null,
  };
  if (binding?.error) {
    return {
      ...base,
      tone: "danger",
      glyph: "failed",
      label: resolveAgentBindingErrorLabel(binding.error.code),
      error: { code: binding.error.code, message: binding.error.message },
    };
  }
  return {
    ...base,
    tone: r === "dispatch" ? "success" : "neutral",
    glyph: r,
    label: resolveAgentReachLabel(r),
    error: null,
  };
}

// ---------------------------------------------------------------------------
// EXTERNAL AGENT — a session's run handed to an agent Synap dispatches work to
// (`focusSessions.get` → `continuation.externalAgent.agent`). Browser's room
// and relay's room draw this ONE view: the state as the shared unit mark, the
// ONE door to the provider, what the agent reported as outputs (PR, branch,
// preview), its summary, and whether Cancel may be offered.
// ---------------------------------------------------------------------------

/**
 * Every task state the pod normalizes a provider's status to, plus
 * `pending_start`: the `start` verb was PROPOSED and waits on a person's
 * approval — nothing has reached the provider yet.
 */
export const EXTERNAL_AGENT_STATUSES = [
  "pending_start",
  "running",
  "needs_input",
  "done",
  "failed",
  "cancelled",
] as const;
export type ExternalAgentStatus = (typeof EXTERNAL_AGENT_STATUSES)[number];

/**
 * Consecutive failed status reads after which the task reads "Can't reach
 * <service>" instead of its last known state. One or two misses are a blip the
 * next tick usually heals; three in a row (minutes, at the poll's cadence) is
 * a provider the pod genuinely cannot read.
 */
export const EXTERNAL_AGENT_UNREACHABLE_AFTER = 3;

/**
 * How long a working task may stay silent before it reads "No news from
 * <agent>", for a binding that CANNOT be asked how its task is going (no
 * `status` verb — a Claude Code routine's fire token reads nothing). Such a
 * task only ever speaks by reporting into the room, so silence past this is
 * the one honest signal there is: we no longer know it is working. A binding
 * that can be polled never goes quiet this way — the poll knows.
 */
export const EXTERNAL_AGENT_QUIET_AFTER_MS = 60 * 60 * 1000;

/**
 * Why a call to an external agent (start / send) did not go through, in the
 * words both the room notice and the run's error use. A TRANSIENT failure
 * (`classifyDispatchFailure`: a 429 rate limit, a timeout, a 5xx) is named as
 * such — a Claude Code routine allows ~30 runs an hour, and "callProvider
 * failed: …429…" reads like a bug rather than "wait and try again". Any other
 * class keeps the provider's own message.
 */
export function externalAgentCallFailedReason(p: {
  providerName: string;
  errorClass?: string | null;
  message: string;
}): string {
  if (p.errorClass === "transient" || p.errorClass === "rate_limited") {
    return `${p.providerName} is busy or at its run limit right now — try again in a few minutes (${p.message})`;
  }
  return p.message;
}

export type ExternalAgentOutputKey = "pull_request" | "branch" | "preview";

/** The slice of `SessionExternalAgent` the view reads. */
export interface ExternalAgentLike {
  runStatus: string;
  provider: string;
  status: string;
  /** The agent user the work was handed to — the door to its own page. */
  agentUserId?: string | null;
  /** The agent's name. Absent/blank ⇒ the section is titled by the provider. */
  agentName?: string | null;
  url?: string | null;
  prUrl?: string | null;
  branch?: string | null;
  previewUrl?: string | null;
  summary?: string | null;
  /**
   * The status reads that failed IN A ROW (cleared on the next good read).
   * `count >= EXTERNAL_AGENT_UNREACHABLE_AFTER` ⇒ the unreadable mark.
   */
  pollError?: { firstSeenAt: string; count: number } | null;
  /** `pending_start` only: the proposal the start waits on. */
  proposalId?: string | null;
  /**
   * The binding can stop the agent (`supports.cancel`). `false` ⇒ cancelling
   * ends the run in Synap while the agent may keep going. Absent ⇒ unknown
   * (an older pod): the honest, weaker wording.
   */
  cancelStopsAgent?: boolean | null;
  /** When the agent FIRST reported each output (ISO), by output key. */
  reportedAt?: Partial<Record<ExternalAgentOutputKey, string | null>> | null;
  /**
   * The newest sign of life from the task (ISO): the agent's newest post in
   * the session room, else when it was started. Absent/unparseable ⇒ never
   * quiet (silence is not inferred from a missing read).
   */
  lastNewsAt?: string | null;
  /**
   * Silence (ms) after which a RUNNING task reads "No news" — served only for
   * a binding that cannot be polled. Absent/null ⇒ the task is never marked
   * quiet.
   */
  quietAfterMs?: number | null;
}

/** One thing the agent reported, as an output card reads it. */
export interface ExternalAgentOutput {
  key: ExternalAgentOutputKey;
  /** `resolveObjectNoun(key)` — "Pull request", "Branch", "Preview". */
  noun: string;
  /** Empty ⇒ the card is led by its noun. */
  title: string;
  /** An https address to open, or `null` (a branch has none: a plain card). */
  url: string | null;
  /** When the agent first reported it (ISO), or `null` (not recorded). */
  producedAt: string | null;
}

export interface ExternalAgentView {
  /** The shared unit mark (`resolveUnitState`) — tone + glyph, never a sentence. */
  mark: UnitStateView;
  /**
   * The mark's accessible words (a cancelled task reads "Cancelled", not
   * "Done"; an unreachable provider reads "Can't reach <service>").
   */
  label: string;
  /** The section title: the AGENT's name, else the provider's. */
  title: string;
  /** The door to the agent's own page, or `null` (no agent id served). */
  agentDoor: { kind: "agent"; id: string } | null;
  /**
   * `pending_start`: the start proposal to decide — the section's primary door
   * ("Needs you"). `null` in every other state.
   */
  proposalDoor: { kind: "proposal"; id: string } | null;
  /** The provider as a person reads it (`resolveServiceName`). */
  providerName: string;
  /** The last status reads failed {@link EXTERNAL_AGENT_UNREACHABLE_AFTER}+ times in a row. */
  unreachable: boolean;
  /**
   * A running task that cannot be polled has been silent past its
   * `quietAfterMs`: "No news from <agent>" — we no longer know it is working.
   */
  quiet: boolean;
  /** `quiet` only: the last sign of life (ISO), for "since <time>". */
  quietSince: string | null;
  /** Cancel stops the agent itself (the binding's `supports.cancel`). */
  cancelStopsAgent: boolean;
  /** The cancel confirm's words — both surfaces show exactly these. */
  cancelConfirm: { title: string; description: string };
  /** The ONE door to the provider's page — https only, else `null` (no door). */
  url: string | null;
  /** "Open in <provider>". */
  openLabel: string;
  outputs: ExternalAgentOutput[];
  /** The agent's own summary, trimmed; `null` = none reported. */
  summary: string | null;
  /** The RUN is still live, so Cancel may be offered. */
  cancellable: boolean;
  /**
   * The agent is waiting on the person (`needs_you`): the provider door is
   * where they answer it, so both surfaces draw it as the primary action.
   */
  openProminent: boolean;
  /** The task failed: the agent's summary is the why, so it starts unfolded. */
  summaryOpen: boolean;
}

/**
 * Only an https address becomes a door: the provider reports these links and
 * the pod passes them through, so a `javascript:` / `file:` value must never
 * reach an open call on either surface.
 */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!/^https:\/\//i.test(value)) return null;
  try {
    return new URL(value).toString();
  } catch {
    return null;
  }
}

function pullRequestTitle(url: string): string {
  const n = /\/(?:pull|merge_requests|pulls)\/(\d+)/.exec(url);
  return n ? `#${n[1]}` : "";
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * The ONE external-agent view. The status → unit-state arms, and why:
 *  - `pending_start` ⇒ needs you, the start PROPOSAL as the door (nothing
 *    reached the provider; rejecting the proposal is how it is called off);
 *  - `running` ⇒ working (an agent is at it);
 *  - `needs_input` ⇒ needs you (the answer wakes the agent);
 *  - `done` ⇒ done; `cancelled` ⇒ done, worded "Cancelled";
 *  - `failed` ⇒ failed;
 *  - a LIVE task (running / needs_input) whose status reads failed
 *    {@link EXTERNAL_AGENT_UNREACHABLE_AFTER}+ times in a row ⇒ unmeasured,
 *    worded "Can't reach <service>": its last known state is no longer known;
 *  - a RUNNING task that cannot be polled (`quietAfterMs` served) and has
 *    been silent past it ⇒ unmeasured, worded "No news from <agent>": the
 *    room is its only voice, so silence means we no longer know;
 *  - a status this build does not know ⇒ unmeasured — never a guess.
 *
 * `now` is a parameter so the view stays pure; a surface re-deriving on its
 * next render picks up a task that went quiet in between
 * ({@link externalAgentQuietFlipInMs} says when).
 */
export function resolveExternalAgentView(
  agent: ExternalAgentLike,
  now: number = Date.now()
): ExternalAgentView {
  const status = agent.status;
  const known = (EXTERNAL_AGENT_STATUSES as readonly string[]).includes(status);
  const providerName = resolveServiceName(agent.provider);
  const live = status === "running" || status === "needs_input";
  const unreachable =
    live && (agent.pollError?.count ?? 0) >= EXTERNAL_AGENT_UNREACHABLE_AFTER;
  const pendingStart = status === "pending_start";
  const quietIn = unreachable ? null : externalAgentQuietFlipInMs(agent, now);
  const quiet = quietIn === 0;
  const mark =
    !known || unreachable || quiet
      ? resolveUnitState({ unreadable: true })
      : resolveUnitState({
          failed: status === "failed",
          terminal: status === "done" || status === "cancelled",
          waitingOnYou: status === "needs_input" || pendingStart,
          running: status === "running",
          everStarted: true,
        });
  const agentName = agent.agentName?.trim() || null;
  const label = unreachable
    ? `Can't reach ${providerName}`
    : quiet
      ? `No news from ${agentName ?? providerName}`
      : status === "cancelled"
        ? resolveStatusLabel("cancelled")
        : resolveStatusLabel(mark.state);
  const agentUserId = agent.agentUserId?.trim() || null;
  const proposalId = pendingStart ? agent.proposalId?.trim() || null : null;
  const cancelStopsAgent = agent.cancelStopsAgent === true;
  const seen = agent.reportedAt ?? {};
  const cancelLabel = resolveActionLabel("cancel", "imperative");

  const outputs: ExternalAgentOutput[] = [];
  const prUrl = safeExternalUrl(agent.prUrl);
  if (prUrl) {
    outputs.push({
      key: "pull_request",
      noun: resolveObjectNoun("pull_request"),
      title: pullRequestTitle(prUrl),
      url: prUrl,
      producedAt: seen.pull_request ?? null,
    });
  }
  const branch = agent.branch?.trim();
  if (branch) {
    outputs.push({
      key: "branch",
      noun: resolveObjectNoun("branch"),
      title: branch,
      url: null,
      producedAt: seen.branch ?? null,
    });
  }
  const previewUrl = safeExternalUrl(agent.previewUrl);
  if (previewUrl) {
    outputs.push({
      key: "preview",
      noun: resolveObjectNoun("preview"),
      title: hostOf(previewUrl),
      url: previewUrl,
      producedAt: seen.preview ?? null,
    });
  }

  const subject = agentName ?? providerName;
  return {
    mark,
    label,
    title: subject,
    agentDoor: agentUserId ? { kind: "agent", id: agentUserId } : null,
    proposalDoor: proposalId ? { kind: "proposal", id: proposalId } : null,
    providerName,
    unreachable,
    quiet,
    quietSince: quiet ? (agent.lastNewsAt ?? null) : null,
    cancelStopsAgent,
    cancelConfirm: {
      title: `${cancelLabel} the agent's task?`,
      description: cancelStopsAgent
        ? `${subject} stops working on it, and this run ends.`
        : `This ends the run in Synap. ${subject} cannot be stopped from here and may keep going — open it in ${providerName} to stop it there.`,
    },
    url: safeExternalUrl(agent.url),
    openLabel: `Open in ${providerName}`,
    outputs,
    summary: agent.summary?.trim() || null,
    // A start waiting on approval has no task to cancel: rejecting the
    // proposal is the way (its run is `proposed`, never live, either way).
    cancellable:
      !pendingStart &&
      (LIVE_RUN_STATUSES as readonly string[]).includes(agent.runStatus),
    // The provider door is primary when the agent waits on the person — but a
    // pending start's move is the PROPOSAL, so the provider stays secondary.
    openProminent: mark.state === "needs_you" && !pendingStart,
    summaryOpen: mark.state === "failed",
  };
}

/**
 * Milliseconds until a RUNNING task that cannot be polled reads "No news"
 * (`0` = it already does), or `null` when it never will: not running, no
 * `quietAfterMs` served (the binding can be polled), or no readable last sign
 * of life. A surface schedules ONE re-render at this delay.
 */
export function externalAgentQuietFlipInMs(
  agent: Pick<ExternalAgentLike, "status" | "lastNewsAt" | "quietAfterMs">,
  now: number = Date.now()
): number | null {
  if (agent.status !== "running") return null;
  const after = agent.quietAfterMs;
  if (typeof after !== "number" || !(after > 0)) return null;
  const at = agent.lastNewsAt ? Date.parse(agent.lastNewsAt) : NaN;
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at + after - now);
}

// ---------------------------------------------------------------------------
// Computers (MACHINE-IDENTITY-PLAN §2). A computer is an agent user of type
// `machine`; an agent created on it points at it (`users.host_user_id`), so
// "Claude Code on devbox" is its own principal, not the Mac's Claude Code.
// ---------------------------------------------------------------------------

/** `users.agent_type` of a computer principal. */
export const MACHINE_AGENT_TYPE = "machine";

/**
 * The ONE way an agent is named where it might be confused with its twin on
 * another computer: "Claude Code on devbox". An agent with no computer keeps
 * its own name. Rosters, governance rows, proposals and the approval card all
 * read this, so the phrasing cannot fork.
 */
export function agentDisplayName(input: {
  name: string | null | undefined;
  /** The display name of the computer it runs on, when it has one. */
  hostName?: string | null;
}): string {
  const name = input.name?.trim() || resolveObjectNoun("agent");
  const host = input.hostName?.trim();
  return host ? `${name} on ${host}` : name;
}

// The reopenable agent conversation behind a piece of work.
export * from "./conversation.js";
// How a client names itself (`X-Synap-Client`).
export * from "./client-header.js";
export * from "./harnesses.js";
// The model a run used and its provider: facts a client reports, not identity.
export * from "./model-providers.js";
export * from "./route-choice.js";
// Agents inside a computer: seat + engine + role (0395).
export * from "./seats.js";
// What an agent is for: the duty catalog, its words and its one picker.
export * from "./duties.js";
// The message metadata keys only the pod writes, and the one helper that drops them.
export * from "./server-owned-message-meta.js";
// One agent's typed message to another session (the coordination post).
export * from "./session-post.js";
// Can the pod get an agent working now (the roster's `wake`), and its template.
export * from "./wake.js";
// How an agent runs (Managed by Synap · On a computer · Connects by itself).
export * from "./runs-on.js";
// The catalog kind `agent`: the pod's reading of `definition.agent` (D8). The
// rule is the `@synap-core/types/agent-template` leaf; these are the names
// this subpath exported before it.
export {
  AGENT_TEMPLATE_SLUG,
  AGENT_WAKE_PARAM_TYPES,
  parseAgentTemplateSpec,
  type AgentWakeParamType,
  type AgentTemplateDetect,
  type AgentTemplateParse,
  type AgentTemplateSpec,
  type AgentTemplateWake,
} from "../agent-template/index.js";
export * from "./tool-surface.js";
// Who runs a playbook for a person: asked once, remembered (slice 5a).
export * from "./run-choice.js";
// How a handed session is worked (code | work-folder), and what fits an agent.
export * from "./work-protocol.js";
// The CLI a computer runs: its minimum version and where an update stands.
export * from "./cli-version.js";

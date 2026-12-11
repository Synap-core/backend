/**
 * Computers as the console shows them — pure, so every rule is unit-tested.
 *
 * A computer (MACHINE-IDENTITY-PLAN) is an agent user of type `machine`; the
 * pod's `machines.list` / `machines.adminList` already derive each key's
 * state (`MachineKeyState`, `services/machine-roster.ts`). This file only
 * decides the words and the pill for that state, the list's filters, and the
 * impact a revoke has — the same reading the desktop's Connected › Computers
 * makes (`computers-model.ts` in the browser repo), so the two cannot disagree
 * about what "Expiring" means.
 *
 * Shared by `/devices` (every member's, pod admin) and `/my-devices` (the
 * person's own): the rows are the same shape, `owner` is only on the admin's.
 */

import {
  COMPUTER_BELONGS_TO,
  computerKeyRead,
  computerKeyState,
  days,
  isLiveKey,
  platformLabel,
  seenLine,
  type ComputerBelongsTo,
  type ComputerKeyLike as SharedComputerKeyLike,
  type ComputerKeyState,
} from "@synap-core/types/computers";
import { computersT } from "./copy";
import {
  AGENT_CONNECT_COMMAND,
  WORK_PROTOCOLS,
  type WorkProtocol,
} from "@synap-core/types/agents";
import {
  resolveComputerBelongsToLabel,
  resolveWorkProtocolLabel,
  sentenceCaseLabel,
} from "@synap-core/types/vocabulary";
import type { SubjectEventLike } from "../../../_lib/object/subject-activity";
import type { StatusKind } from "../../components/status-pill";

// The key rule, the "never seen" words, the OS names and the commands are the
// ONE computer rule (`@synap-core/types/computers`), shared with the desktop
// and Relay. This file keeps only what is the console's: pills, filters, impact.
export {
  computerKeyState,
  days,
  daysLeft,
  CONNECT_COMMAND,
  isLiveKey,
  platformLabel,
  RECONNECT_COMMAND,
  type ComputerKeyState,
} from "@synap-core/types/computers";

export interface ComputerKeyLike extends SharedComputerKeyLike {
  id: string;
}

export interface ComputerAgentLike {
  id: string;
  agentType: string | null;
  name: string;
  displayName: string;
  lastSeenAt: Date | string | null;
  key: ComputerKeyLike | null;
}

/** A row of `machines.list` (and of `machines.adminList`, which adds `owner`). */
export interface ComputerLike {
  id: string;
  name: string;
  hostname: string | null;
  platform: string | null;
  createdAt: Date | string;
  lastSeenAt: Date | string | null;
  key: ComputerKeyLike | null;
  keyTtlDays: number | null;
  effectiveKeyTtlDays: number;
  minKeyTtlDays: number;
  maxKeyTtlDays: number;
  accessName: string | null;
  /** "Runs scripts" is on: it leases its person's box runs. */
  runsScripts?: boolean;
  /** "Installs from the pod" is on: it leases the install, update and remove jobs of the tools on it (`host.runner`). */
  hostsServices?: boolean;
  /**
   * One of its live keys carries `host.runner`, what the install jobs' door
   * reads. The switch on with this false: installs wait until the switch is
   * applied to its key again (Repair) or the computer reconnects.
   */
  hostRunnerKey?: boolean;
  /** When its worker last leased an install job (backend `hostRunnerSeenAt`); null = never. */
  hostRunnerSeenAt?: Date | string | null;
  /**
   * When its worker was last refused at the install jobs' door because the
   * key it sent lacks the permission (backend `hostRunnerRefusedAt`).
   */
  hostRunnerRefusedAt?: Date | string | null;
  /** The last 4 characters of that refused key's id. */
  hostRunnerRefusedKeyHint?: string | null;
  /** "Starts its agents" is on: the pod may count on it to start its agents. */
  wakesAgents?: boolean;
  /** What starts its agents, as the start rule reads it: null = never set up; online = within the lease. */
  waker?: { online: boolean; wakesAgents: boolean } | null;
  /** Whose computer it is (0388): the person's own, an agent's, or shared. */
  belongsTo?: ComputerBelongsTo | null;
  /** The work it takes, by work protocol (`machines.setTakes`): null = all. */
  takes?: readonly WorkProtocol[] | null;
  agents: ComputerAgentLike[];
  owner?: { id: string; name: string } | null;
}

// ─── Key state → words ───────────────────────────────────────────────

const KEY_PILL: Record<ComputerKeyState, StatusKind> = {
  active: "healthy",
  expiring: "stale",
  expired: "down",
  revoked: "unknown",
  none: "unknown",
};

/**
 * A key's state as the console's pill. A live key is healthy; one about to
 * lapse is amber and says how long it has (the computer renews it on its own
 * at `synap login`); a lapsed key failed; a revoked one is simply off.
 *
 * `withDetail` is for a pill with room (the computer's own header): an active
 * key then adds the shared rule's detail, "Active · 12 days left".
 */
export function keyStatus(
  key: ComputerKeyLike | null,
  now: number = Date.now(),
  { withDetail = false }: { withDetail?: boolean } = {}
): { kind: StatusKind; label: string } {
  const { state, label, detail } = computerKeyRead(key, now);
  return {
    kind: KEY_PILL[state],
    label: withDetail && detail ? `${label} · ${detail}` : label,
  };
}

// ─── The list ────────────────────────────────────────────────────────

export type ComputerFilter =
  "all" | "active" | "expiring" | "expired" | "revoked";

export const COMPUTER_FILTERS: ReadonlyArray<{
  key: ComputerFilter;
  label: string;
}> = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "expiring", label: "Expiring" },
  { key: "expired", label: "Expired" },
  { key: "revoked", label: "Revoked" },
];

/** `?status=` → a filter; anything unknown is the default. */
export function computerFilterOf(
  value: string | null | undefined
): ComputerFilter {
  return COMPUTER_FILTERS.some((f) => f.key === value)
    ? (value as ComputerFilter)
    : "all";
}

/** A computer with no key at all shows under All only. */
export function computerMatches(
  filter: ComputerFilter,
  c: Pick<ComputerLike, "key">
): boolean {
  return filter === "all" || computerKeyState(c) === filter;
}

export function computerCounts(
  computers: readonly Pick<ComputerLike, "key">[]
): Record<ComputerFilter, number> {
  const counts: Record<ComputerFilter, number> = {
    all: computers.length,
    active: 0,
    expiring: 0,
    expired: 0,
    revoked: 0,
  };
  for (const c of computers) {
    const state = computerKeyState(c);
    if (state !== "none") counts[state] += 1;
  }
  return counts;
}

/** "Runs 3 agents" · "Runs 1 agent" · "No agents". */
export function agentsPhrase(n: number): string {
  if (n === 0) return "No agents";
  return computersT()("model.runsAgents", { n });
}

/** "6 agents on 3 computers" — the list's one-line roll-up. */
export function rosterLine(computers: readonly ComputerLike[]): string {
  const agents = computers.reduce((n, c) => n + c.agents.length, 0);
  return computersT()("model.roster", { agents, computers: computers.length });
}

/** How many computers lost their key to expiry. */
export function expiredCount(
  computers: readonly Pick<ComputerLike, "key">[]
): number {
  return computers.filter((c) => computerKeyState(c) === "expired").length;
}

/**
 * The callout over the list: how many computers lost their key to expiry. A
 * computer whose key is only expiring renews it on its own, so it is not
 * called out; one that expired has to be reconnected from the machine.
 */
export function expiredLine(
  computers: readonly Pick<ComputerLike, "key">[]
): string | null {
  const n = expiredCount(computers);
  if (n === 0) return null;
  return computersT()("model.expired", { n });
}

/** The callout's body over the reconnect command, for `n` expired computers. */
export function expiredReconnectLine(n: number): string {
  return computersT()("model.expiredReconnect", { n });
}

// ─── One computer ────────────────────────────────────────────────────

/**
 * Whose computer it is, as the reader says it: "you" for their own (the
 * self-service page, or an admin's own computer), else the owner's name.
 */
export function ownerWords(
  c: Pick<ComputerLike, "owner">,
  viewerId: string | null
): string | null {
  if (c.owner === undefined) return "you";
  if (!c.owner) return null;
  return viewerId && c.owner.id === viewerId ? "you" : c.owner.name;
}

/**
 * Whose computer it is, as its mark: "Personal", "An agent's", "Shared" —
 * the vocabulary's words. Null when the pod did not say (a row from before
 * 0388): no mark, never a guess.
 */
export function belongsToMark(
  c: Pick<ComputerLike, "belongsTo">
): string | null {
  return c.belongsTo ? resolveComputerBelongsToLabel(c.belongsTo) : null;
}

/** What each answer to "whose computer is it" changes (decision c83e0661). */
const BELONGS_TO_LINE: Record<ComputerBelongsTo, string> = {
  person: "Each agent on it needs its own approval.",
  agent: "It gets the approvals you give its agent.",
  shared: "Used by several people or agents. It gets no agent's approvals.",
};

/**
 * The choices for whose computer it is (`machines.setBelongsTo`), in the
 * pod's order, each with its vocabulary mark and what it changes.
 */
export function belongsToChoices(): {
  value: ComputerBelongsTo;
  label: string;
  line: string;
}[] {
  return COMPUTER_BELONGS_TO.map((value) => ({
    value,
    label: resolveComputerBelongsToLabel(value),
    line: BELONGS_TO_LINE[value],
  }));
}

/**
 * Leaving "An agent's" takes back the approvals the computer inherited from
 * its agent (`seedsRevoked`), so it is confirmed first; every other change
 * takes nothing back and applies on the tap.
 */
export function belongsToChangeNeedsConfirm(
  from: ComputerBelongsTo | null | undefined,
  to: ComputerBelongsTo
): boolean {
  return from === "agent" && to !== "agent";
}

/**
 * The confirm for leaving "An agent's". The pod reports how many approvals it
 * took back only once it has (`seedsRevokedLine`, the toast), so the confirm
 * names what is taken back, not a number.
 */
export function leaveAgentsConfirm(
  name: string,
  to: ComputerBelongsTo
): { title: string; consequence: string; confirmLabel: string } {
  return {
    title: `Make ${name} ${resolveComputerBelongsToLabel(to)}?`,
    consequence:
      "It loses every approval it got from its agent. That agent asks again before changing things it could change without asking.",
    confirmLabel: "Take back its approvals",
  };
}

/**
 * What a whose-computer change took back: leaving "an agent's" revokes the
 * approvals the computer had inherited from its agent (`seedsRevoked`). Null
 * when nothing was taken back.
 */
export function seedsRevokedLine(seedsRevoked: number): string | null {
  if (seedsRevoked <= 0) return null;
  return computersT()("model.seedsRevoked", { n: seedsRevoked });
}

/**
 * Whose scripts "Runs scripts" runs, in the reader's words. The computer
 * leases its OWNER's box runs, never the viewer's: an admin on Marie's
 * computer reads "Marie's scripts", Marie reads "your scripts", and an owner
 * the console does not know reads "its owner's".
 */
export function scriptsOwnerWords(
  c: Pick<ComputerLike, "owner">,
  viewerId: string | null
): { whose: string; approves: string } {
  const owner = ownerWords(c, viewerId);
  if (owner === "you") return { whose: "your", approves: "you approve" };
  if (owner) return { whose: `${owner}'s`, approves: `${owner} approves` };
  return { whose: "its owner's", approves: "its owner approves" };
}

/**
 * Whose scripts and tools a computer takes, as a catalog `select`: the
 * viewer's own (`you`), a named owner's, or an owner the console does not
 * know (`other`). The words are the catalog's, in each language.
 */
export function ownerSelect(
  c: Pick<ComputerLike, "owner">,
  viewerId: string | null
): { who: "you" | "named" | "other"; owner: string } {
  const owner = ownerWords(c, viewerId);
  if (owner === "you") return { who: "you", owner: "" };
  if (owner) return { who: "named", owner };
  return { who: "other", owner: "" };
}

/**
 * The header's one sentence: "Runs 3 agents for Antoine. Seen 4m ago." The
 * seen part is the shared rule's (`seenLine`: "Seen …" or "Not seen yet").
 * `relative` is the console's `formatRelative`, injected so this stays pure.
 */
export function computerSummary(
  c: Pick<ComputerLike, "agents" | "lastSeenAt" | "owner">,
  viewerId: string | null,
  relative: (date: Date | string) => string
): string {
  const owner = ownerWords(c, viewerId);
  const n = c.agents.length;
  const runs =
    n === 0
      ? owner
        ? `No agents run on it; it belongs to ${owner}.`
        : "No agents run on it."
      : `${agentsPhrase(n)}${owner ? ` for ${owner}` : ""}.`;
  return `${runs} ${seenLine(c.lastSeenAt, relative)}.`;
}

/** "90 days (pod default)" · "30 days (this computer)". */
export function keyLifetimeLine(
  c: Pick<ComputerLike, "keyTtlDays" | "effectiveKeyTtlDays">
): string {
  return c.keyTtlDays === null
    ? `${days(c.effectiveKeyTtlDays)} (pod default)`
    : `${days(c.keyTtlDays)} (this computer)`;
}

/** A lifetime the pod will take for this computer (whole days, in bounds). */
export function validKeyTtl(
  value: number,
  c: Pick<ComputerLike, "minKeyTtlDays" | "maxKeyTtlDays">
): boolean {
  return (
    Number.isInteger(value) &&
    value >= c.minKeyTtlDays &&
    value <= c.maxKeyTtlDays
  );
}

/** One key the computer carries: its own, or one of its agents'. */
export interface ComputerKeyRow {
  holderId: string;
  holderName: string;
  /** The computer's own key (vs an agent's). */
  own: boolean;
  key: ComputerKeyLike;
}

/** The computer's key first, then each agent's — only principals holding one. */
export function keysOnComputer(c: ComputerLike): ComputerKeyRow[] {
  const rows: ComputerKeyRow[] = [];
  if (c.key)
    rows.push({ holderId: c.id, holderName: c.name, own: true, key: c.key });
  for (const a of c.agents)
    if (a.key)
      rows.push({ holderId: a.id, holderName: a.name, own: false, key: a.key });
  return rows;
}

/**
 * What a revoke cuts: the live keys on the computer (its own and its agents')
 * and the agents it disconnects. `machines.revoke` revokes every live key of
 * the computer and of each agent it hosts (`revokeMachine`); a principal's
 * newest live key is what the roster carries, so `liveKeys` is a floor.
 */
export function revokeImpact(c: ComputerLike): {
  liveKeys: number;
  agents: number;
} {
  return {
    liveKeys: keysOnComputer(c).filter((k) => isLiveKey(k.key)).length,
    agents: c.agents.filter((a) => isLiveKey(a.key)).length,
  };
}

// ─── Activity ────────────────────────────────────────────────────────

/**
 * One activity row in words. The computer's own acts (`machines.*`) carry a
 * `data.kind`; anything else falls back to its event type, humanized.
 * `whose` is `scriptsOwnerWords(…).whose`: the scripts are its owner's.
 */
export function activityLine(
  e: SubjectEventLike,
  humanize: (token: string) => string,
  whose: string
): string {
  const data = (e.data ?? {}) as Record<string, unknown>;
  switch (data.kind) {
    case "machine_rename":
      return typeof data.to === "string"
        ? `Renamed to “${data.to}”`
        : "Renamed";
    case "machine_key_ttl":
      return typeof data.keyTtlDays === "number"
        ? `Key lifetime set to ${days(data.keyTtlDays)}`
        : "Key lifetime back to the pod default";
    case "machine_wakes_agents":
      return data.enabled === true
        ? "Set to start its agents"
        : "Stopped starting its agents";
    case "machine_runs_scripts":
      return data.enabled === true
        ? `Set to run ${whose} scripts`
        : `Stopped running ${whose} scripts`;
    case "machine_hosts_services":
      return data.enabled === true
        ? "Set to install from the pod"
        : "Stopped installing from the pod";
    case "machine_revoke":
      return typeof data.revokedKeys === "number"
        ? `Revoked — ${data.revokedKeys} key${data.revokedKeys === 1 ? "" : "s"} stopped working`
        : "Revoked";
    default:
      return humanize(e.eventType.split(".").slice(0, 2).join(" "));
  }
}

/** "Revokes 4 keys and disconnects 3 agents." — the danger row's line. */
export function revokeLine(c: ComputerLike): string {
  const t = computersT();
  const { liveKeys, agents } = revokeImpact(c);
  if (liveKeys === 0) return t("revoke.line.nothing");
  return agents > 0
    ? t("revoke.line.keysAgents", { keys: liveKeys, agents })
    : t("revoke.line.keys", { keys: liveKeys });
}

// ─── "Starts its agents": the card, and the one command a computer runs ─

/** The CLI package, as every command the console hands over names it. */
const CLI_PACKAGE = AGENT_CONNECT_COMMAND.replace(/^npx /, "").replace(
  / init$/,
  ""
);
/**
 * The ONE command a computer runs, once: installs the CLI globally (a service
 * cannot run from npx's cache, synap-cli `checkSynapEntry`), then installs
 * what starts its agents as a login service (launchd on macOS, a systemd user
 * unit on Linux). A CLI command, copied verbatim: its words are the CLI's.
 */
export const WAKER_INSTALL_COMMAND = `npm install -g ${CLI_PACKAGE} && synap waker install`;
/** Runs it in the foreground: an OS with no service keeps it running itself. */
export const WAKER_RUN_COMMAND = `npx ${CLI_PACKAGE} waker`;
/** Says whether it runs and what the pod answers it. */
export const WAKER_STATUS_COMMAND = "synap waker status";
/** Linux only: a user service stops at logout unless the user lingers (synap-cli prints this). */
export const LINGER_COMMAND = "sudo loginctl enable-linger $USER";

/** What a computer runs, once, so it can start its agents: by its OS. */
export interface SetupCommand {
  command: string;
  /** A line under the command (how to keep it running), when one is owed. */
  note: string | null;
  /** A second command the note names (Linux: keep it running after logout). */
  noteCommand: string | null;
}

/**
 * THE command that lets a computer start its agents, for its OS
 * (`platform` as the computer reports it). macOS and Linux install a login
 * service; any other OS runs it in the foreground and is told to keep it
 * running. The computer page and the agent page both read this one rule.
 */
export function setupCommandFor(
  platform: string | null | undefined
): SetupCommand {
  const t = computersT();
  const os = platformLabel(platform);
  if (os === "macOS")
    return { command: WAKER_INSTALL_COMMAND, note: null, noteCommand: null };
  if (os === "Linux")
    return {
      command: WAKER_INSTALL_COMMAND,
      note: t("start.note.linux"),
      noteCommand: LINGER_COMMAND,
    };
  return {
    command: WAKER_RUN_COMMAND,
    note: os ? t("start.note.noService", { os }) : t("start.note.unknownOs"),
    noteCommand: null,
  };
}

/** The card's state mark: can this computer start its agents now. */
export type StartAgentsMark = "ready" | "off" | "not_running" | "not_set_up";

export interface StartAgentsCard {
  mark: StartAgentsMark;
  /** The mark's word. */
  markLabel: string;
  /** The card's sentence. */
  line: string;
  /** The command to run on the computer, when one is owed. */
  setup: SetupCommand | null;
}

/**
 * The "Starts its agents" card, from the switch and what the start rule
 * reads (`computerWakerOf`): `waker === null` = nothing on it ever asked the
 * pod for work (hand over the setup command for its OS); `online === false`
 * = it was set up and is not answering now (hand over the status command).
 */
export function startAgentsCard(c: ComputerLike): StartAgentsCard {
  const t = computersT();
  const computer = c.name;
  const waker = c.waker ?? null;
  const mark = (
    m: StartAgentsMark
  ): Pick<StartAgentsCard, "mark" | "markLabel"> => ({
    mark: m,
    markLabel: t(
      m === "ready"
        ? "start.mark.ready"
        : m === "off"
          ? "start.mark.off"
          : m === "not_running"
            ? "start.mark.notRunning"
            : "start.mark.notSetUp"
    ),
  });
  if (waker?.online) {
    return c.wakesAgents
      ? { ...mark("ready"), line: t("start.ready", { computer }), setup: null }
      : {
          ...mark("off"),
          line: t("start.readyOff", { computer }),
          setup: null,
        };
  }
  if (waker) {
    return {
      ...mark("not_running"),
      line: t("start.notRunning", { computer }),
      setup: { command: WAKER_STATUS_COMMAND, note: null, noteCommand: null },
    };
  }
  return {
    ...mark("not_set_up"),
    line: t(c.wakesAgents ? "start.setUpOn" : "start.setUp", { computer }),
    setup: setupCommandFor(c.platform),
  };
}

/**
 * Its worker's refusal at the install jobs' door, when it is the current
 * state: the switch is on and the refusal is newer than its last lease (or
 * it never leased). Null otherwise: an older refusal is history.
 */
export function installsKeyRefused(
  c: ComputerLike
): { at: Date; keyHint: string | null } | null {
  if (c.hostsServices !== true || !c.hostRunnerRefusedAt) return null;
  const at = new Date(c.hostRunnerRefusedAt);
  if (Number.isNaN(at.getTime())) return null;
  const seen = c.hostRunnerSeenAt ? new Date(c.hostRunnerSeenAt) : null;
  if (seen && !Number.isNaN(seen.getTime()) && seen >= at) return null;
  return { at, keyHint: c.hostRunnerRefusedKeyHint ?? null };
}

/**
 * The computer page's next move, its header's one primary: reconnect a
 * computer whose key is gone; else set up one whose agents nothing starts
 * (`set_up`: never set up; `check`: set up, not answering); else repair
 * installs that wait because its key lacks the permission (the switch is on,
 * `hostRunnerKey` false, or its worker was refused for the key it sent,
 * `installsKeyRefused`: a broken state never sits silent one tab away);
 * otherwise none (its settings are one step away, never a header button).
 */
export type ComputerNextMove =
  "reconnect" | "set_up" | "check" | "repair_installs" | null;

export function computerNextMove(c: ComputerLike): ComputerNextMove {
  const state = computerKeyState(c);
  if (state === "revoked" || state === "expired") return "reconnect";
  if (c.agents.length > 0 && !c.waker?.online)
    return c.waker ? "check" : "set_up";
  if (
    (c.hostsServices === true && c.hostRunnerKey === false) ||
    installsKeyRefused(c)
  )
    return "repair_installs";
  return null;
}

/** The page's anchors its next move lands on (focused on arrival). */
export const RECONNECT_ANCHOR = "reconnect";
export const INSTALLS_ANCHOR = "installs";

// ─── Takes (decision a47cab7b) ───────────────────────────────────────

/** What it takes, as one choice: all work, one protocol, or (set elsewhere) none. */
export type TakesChoice = "all" | "none" | WorkProtocol;

/** Its `takes` as the one choice it reads as; absent or every protocol = all. */
export function takesChoice(
  takes: readonly WorkProtocol[] | null | undefined
): TakesChoice {
  if (!takes) return "all";
  const named = WORK_PROTOCOLS.filter((p) => takes.includes(p));
  if (named.length === WORK_PROTOCOLS.length) return "all";
  return named[0] ?? "none";
}

/**
 * The choices the card offers: all work, or one protocol only. Never none
 * (`machines.setTakes` takes at least one).
 */
export function takesChoices(): Array<{
  key: "all" | WorkProtocol;
  label: string;
}> {
  const t = computersT();
  return [
    { key: "all", label: t("takes.choice.all") },
    ...WORK_PROTOCOLS.map((p) => ({
      key: p,
      label: sentenceCaseLabel(resolveWorkProtocolLabel(p)),
    })),
  ];
}

/** What `machines.setTakes` is sent for a choice: all work is `null` (the default). */
export function takesInput(
  choice: "all" | WorkProtocol
): WorkProtocol[] | null {
  return choice === "all" ? null : [choice];
}

/** The card's sentence: what it takes, and what that refuses. */
export function takesLine(c: Pick<ComputerLike, "name" | "takes">): string {
  const t = computersT();
  const choice = takesChoice(c.takes);
  if (choice === "all") return t("takes.all", { computer: c.name });
  if (choice === "none") return t("takes.none", { computer: c.name });
  return t("takes.one", {
    computer: c.name,
    work: resolveWorkProtocolLabel(choice),
  });
}

/** The receipt once it is changed. */
export function takesSavedLine(
  name: string,
  takes: readonly WorkProtocol[] | null
): string {
  const t = computersT();
  const choice = takesChoice(takes);
  return choice === "all" || choice === "none"
    ? t("takes.savedAll", { computer: name })
    : t("takes.savedOne", {
        computer: name,
        work: resolveWorkProtocolLabel(choice),
      });
}

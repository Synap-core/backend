/**
 * Updates — the pure shaping of `GET /api/pod-updates` for the page and for
 * Home's "Needs you" row. No React, no fetch: the wire is narrowed here once
 * (a malformed body is `null`, never a guessed default) and every sentence the
 * owner reads is decided here, so the tests pin the words.
 *
 * Wire shape: `apps/api/src/routers/pod-updates.ts` (+ `pod-updates/index.ts`).
 * The engine (`synap update`) writes the outcome; this app only reads it.
 */

import type { StatusKind } from "../../components/status-pill";

/**
 * The Pod updates cards other pages link to by `#id` (`page.tsx` sets them):
 * Building blocks › Renderers sends a person to Auto-update and to Update now.
 */
export const AUTO_UPDATE_ANCHOR = "auto-update";
export const UPDATE_NOW_ANCHOR = "update-now";

export type UpdateChannel = "stable" | "fast";

export const UPDATE_CHANNELS: ReadonlyArray<{
  id: UpdateChannel;
  label: string;
  description: string;
  /** What choosing it means for the pod, in one line. */
  consequence: string;
}> = [
  {
    id: "stable",
    label: "Stable",
    description: "Tagged releases",
    consequence:
      "Gets tagged releases only — fewer updates, each one more settled.",
  },
  {
    id: "fast",
    label: "Fast",
    description: "Every green main build",
    consequence:
      "Gets every green build of main — new things sooner, more often.",
  },
];

export interface UpdateSettings {
  auto: boolean;
  channel: UpdateChannel;
}

/** The engine's own outcome metadata (`PodUpdateOutcome` on the pod). */
export interface UpdateOutcome {
  status: string;
  from: string | null;
  to: string | null;
  at: string | null;
  reason: string | null;
  dbRestored: boolean;
}

export type LastUpdate =
  /** No update has ever been recorded here. */
  | { kind: "none" }
  /** The record exists but could not be read: not the same as "none". */
  | { kind: "unreadable" }
  | { kind: "recorded"; outcome: UpdateOutcome };

/**
 * What the machine hosting the pod says about its own update timer
 * (`updates.host` on the wire, from the host's `state/auto-update.json`).
 * Four different facts, never folded: an older pod that does not send it
 * (`unknown`), a host that has not written it yet (`absent`), a file that could
 * not be read (`unreadable`, its raw detail deliberately dropped), and a report.
 */
export type HostTimer =
  "enabled" | "disabled" | "masked" | "not-installed" | "no-systemd" | "other";

export type HostDecidedBy = "operator" | "pod" | "env" | "default";

export type HostView =
  | { kind: "unknown" }
  | { kind: "absent" }
  | { kind: "unreadable" }
  | {
      kind: "ok";
      timer: HostTimer;
      effective: { auto: boolean; channel: string; window: string };
      source: { auto: HostDecidedBy; channel: HostDecidedBy };
      /** The setting file as the host read it. */
      pod: {
        read: "ok" | "absent" | "invalid";
        auto: boolean | null;
        channel: string | null;
      };
    };

/**
 * A host fault the pod cannot fix itself, as the pod reported it to its
 * operator (`operatorNotices` on the wire, apps/api host-faults): `told` only
 * once the Control Plane answered that a ticket exists.
 */
export type OperatorFaultKind = "update_timer_off" | "host_not_reporting";

export interface PodUpdatesView {
  settings: UpdateSettings;
  /** The owner chose the setting (not the pod's default): the host follows it only then. */
  explicit: boolean;
  canEdit: boolean;
  lastUpdate: LastUpdate;
  host: HostView;
  /** The faults whose operator was told (an older pod sends none: none told). */
  operatorTold: OperatorFaultKind[];
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

const TIMERS: readonly string[] = [
  "enabled",
  "disabled",
  "masked",
  "not-installed",
  "no-systemd",
  "other",
];
const DECIDERS: readonly string[] = ["operator", "pod", "env", "default"];
const FILE_READS: readonly string[] = ["ok", "absent", "invalid"];

/** A missing or unrecognised `host` is `unknown` (an older pod), never "off". */
function parseHost(v: unknown): HostView {
  const h = obj(v);
  if (!h) return { kind: "unknown" };
  if (h.read === "absent") return { kind: "absent" };
  if (h.read === "unreadable") return { kind: "unreadable" };
  if (h.read !== "ok") return { kind: "unknown" };
  const e = obj(h.effective);
  const s = obj(h.source);
  const p = obj(h.pod);
  if (
    !e ||
    !s ||
    !p ||
    typeof h.timer !== "string" ||
    !TIMERS.includes(h.timer) ||
    typeof e.auto !== "boolean" ||
    typeof e.channel !== "string" ||
    typeof e.window !== "string" ||
    typeof s.auto !== "string" ||
    !DECIDERS.includes(s.auto) ||
    typeof s.channel !== "string" ||
    !DECIDERS.includes(s.channel) ||
    typeof p.read !== "string" ||
    !FILE_READS.includes(p.read)
  ) {
    // Present but not the contract: the host did report, we cannot read it.
    return { kind: "unreadable" };
  }
  return {
    kind: "ok",
    timer: h.timer as HostTimer,
    effective: { auto: e.auto, channel: e.channel, window: e.window },
    source: {
      auto: s.auto as HostDecidedBy,
      channel: s.channel as HostDecidedBy,
    },
    pod: {
      read: p.read as "ok" | "absent" | "invalid",
      auto: typeof p.auto === "boolean" ? p.auto : null,
      channel: strOrNull(p.channel),
    },
  };
}

function isChannel(v: unknown): v is UpdateChannel {
  return v === "stable" || v === "fast";
}

/**
 * The page's view from a response body, or null when the body is not the
 * contract (an old pod, a proxy error page). `settings: null` — the pod could
 * not read its own setting — is also null: the default must never be shown as
 * the owner's choice.
 */
export function parsePodUpdates(body: unknown): PodUpdatesView | null {
  const b = obj(body);
  const settings = obj(b?.settings);
  if (!b || !settings) return null;
  if (typeof settings.auto !== "boolean" || !isChannel(settings.channel)) {
    return null;
  }
  const last = obj(b.lastUpdate);
  let lastUpdate: LastUpdate;
  if (last?.read === "ok") {
    const o = obj(last.outcome);
    const status = strOrNull(o?.status);
    if (!o || !status) {
      lastUpdate = { kind: "unreadable" };
    } else {
      lastUpdate = {
        kind: "recorded",
        outcome: {
          status,
          from: strOrNull(o.from),
          to: strOrNull(o.to),
          at: strOrNull(o.at),
          reason: strOrNull(o.reason),
          dbRestored: o.dbRestored === true,
        },
      };
    }
  } else if (last?.read === "absent") {
    lastUpdate = { kind: "none" };
  } else {
    lastUpdate = { kind: "unreadable" };
  }
  return {
    settings: { auto: settings.auto, channel: settings.channel },
    explicit: settings.explicit === true,
    canEdit: b.canEdit === true,
    lastUpdate,
    host: parseHost(b.host),
    operatorTold: parseOperatorTold(b.operatorNotices),
  };
}

const FAULT_KINDS: readonly string[] = [
  "update_timer_off",
  "host_not_reporting",
];

/** Only a notice the pod marks `told`, of a kind this console knows, counts. */
function parseOperatorTold(v: unknown): OperatorFaultKind[] {
  if (!Array.isArray(v)) return [];
  const told = new Set<OperatorFaultKind>();
  for (const n of v) {
    const o = obj(n);
    const kind = o?.kind;
    if (o?.state === "told" && typeof kind === "string") {
      if (FAULT_KINDS.includes(kind)) told.add(kind as OperatorFaultKind);
    }
  }
  return [...told];
}

/** The operator was told about this fault (the pod's own word for it). */
export function operatorTold(
  view: Pick<PodUpdatesView, "operatorTold"> | undefined,
  kind: OperatorFaultKind
): boolean {
  return view?.operatorTold.includes(kind) ?? false;
}

// ─── What the host does about it, in one line ────────────────────────────────

export type HostLineToken =
  | "on"
  | "overrideOn"
  | "overrideOff"
  | "timerOff"
  | "timerOffTold"
  | "timerInactive"
  | "hostOff"
  | "pending"
  | "absent"
  | "unreadable"
  | "unknown";

/**
 * The mark the line wears, named by its WORD (`copy.ts` `auto.host.mark.<mark>`).
 * A failed read, a server that has not reported yet and a server whose own
 * policy decides are three different facts and never share one pill.
 */
export type HostMark =
  | "scheduled"
  | "notRunning"
  | "waiting"
  | "notScheduled"
  | "serverDecides"
  | "notReportedYet"
  | "unreadable";

/** Where the sentence sends the owner, when it does (the Update now card). */
export type HostDoor = "update-now";

export interface HostLine {
  token: HostLineToken;
  /** Null: no pill at all (an old pod: one quiet line). */
  mark: HostMark | null;
  /** The status kind the shared pill draws for the mark. */
  kind: StatusKind;
  /** Arguments of the sentence (`copy.ts` `auto.host.<token>`). */
  params: { channel: string; window: string };
  /** The server's own policy decides: the switch and the channel are not the owner's to change here. */
  overridden: boolean;
  /** A link to the manual update, when that is the next step. */
  door: HostDoor | null;
}

const MARK_KIND: Record<HostMark, StatusKind> = {
  scheduled: "healthy",
  notRunning: "down",
  waiting: "stale",
  notScheduled: "stale",
  // The server decides for good: nothing is waiting and nothing is broken.
  serverDecides: "unknown",
  notReportedYet: "unknown",
  unreadable: "down",
};

/** The channel the server will really use, as a known channel; null when it names another. */
function hostChannel(host: HostView): UpdateChannel | null {
  return host.kind === "ok" && isChannel(host.effective.channel)
    ? host.effective.channel
    : null;
}

/** The server's own policy (operator file) decides the switch or the channel. */
function isOverridden(host: HostView): boolean {
  return (
    host.kind === "ok" &&
    (host.source.auto === "operator" || host.source.channel === "operator")
  );
}

/** What the switch shows: the server's choice when the server decides, else the owner's. */
export function shownAuto(view: PodUpdatesView): boolean {
  return isOverridden(view.host) && view.host.kind === "ok"
    ? view.host.effective.auto
    : view.settings.auto;
}

/** What the channel radios show: the channel really in force, never a setting the server ignores. */
export function shownChannel(view: PodUpdatesView): UpdateChannel {
  return (
    (isOverridden(view.host) && hostChannel(view.host)) || view.settings.channel
  );
}

/**
 * The ONE line the Auto-update card shows about the host, or null when there
 * is nothing to add (the setting is off and the host agrees). First match wins:
 * what the host did not report or we could not read, the host's own policy, a
 * timer that is not running, a setting the host has not picked up, then the
 * healthy case.
 */
export function hostLine(view: PodUpdatesView): HostLine | null {
  const { host, settings, explicit } = view;
  const line = (
    token: HostLineToken,
    mark: HostMark | null,
    extra: {
      params?: Partial<HostLine["params"]>;
      overridden?: boolean;
      door?: HostDoor;
    } = {}
  ): HostLine => ({
    token,
    mark,
    kind: mark ? MARK_KIND[mark] : "unknown",
    params: { channel: "", window: "", ...extra.params },
    overridden: extra.overridden ?? false,
    door: extra.door ?? null,
  });

  if (host.kind === "unknown") return line("unknown", null);
  if (host.kind === "absent") return line("absent", "notReportedYet");
  if (host.kind === "unreadable") {
    return line("unreadable", "unreadable", { door: "update-now" });
  }

  const { timer, effective, pod } = host;
  const channel = hostChannel(host);
  const effectiveParams = {
    // The channel's own label ("Stable"), never the raw token.
    channel: channel
      ? (UPDATE_CHANNELS.find((c) => c.id === channel)?.label ?? channel)
      : effective.channel,
    window: effective.window.trim(),
  };

  if (isOverridden(host)) {
    return effective.auto
      ? line("overrideOn", "serverDecides", {
          params: effectiveParams,
          overridden: true,
        })
      : line("overrideOff", "serverDecides", {
          overridden: true,
          door: "update-now",
        });
  }
  // A settings file the host cannot read is a failed read, not a calm state.
  if (pod.read === "invalid") {
    return line("unreadable", "unreadable", { door: "update-now" });
  }
  // The owner's choice has not reached the host yet: until it has, the
  // timer is not the host's answer to it.
  if (
    explicit &&
    (pod.read === "absent" ||
      (pod.read === "ok" &&
        (pod.auto !== settings.auto || pod.channel !== settings.channel)))
  ) {
    return line("pending", "waiting");
  }
  // Auto on (the owner's choice or the pod's default) and a timer the
  // server's own heal turns on every 2 min (`synap`
  // _heal_auto_update_converge): the host wrote this report AFTER trying, so
  // a timer still off here is one the server could not turn on. Never a
  // command for the owner to run on the server (founder, 21 Dec 2026).
  if (settings.auto && (timer === "disabled" || timer === "not-installed")) {
    return line(
      operatorTold(view, "update_timer_off") ? "timerOffTold" : "timerOff",
      "notRunning",
      { door: "update-now" }
    );
  }
  if (explicit && settings.auto && timer !== "enabled") {
    return line("timerInactive", "notRunning", { door: "update-now" });
  }
  // An untouched pod whose server keeps the timer masked or has no systemd:
  // the server's choice, calm, never a warning.
  if (!explicit && settings.auto && timer !== "enabled") {
    return line("hostOff", "notScheduled", { door: "update-now" });
  }
  if (effective.auto && timer === "enabled") {
    return line("on", "scheduled", { params: effectiveParams });
  }
  if (settings.auto && !effective.auto) {
    return line("hostOff", "notScheduled", { door: "update-now" });
  }
  return null;
}

/** The sentence under the switch; never opposes the host line below it. */
export type AutoSubline = "on" | "off" | "intentOn" | "intentOff" | null;

/**
 * "New releases are installed as they come" is only true when the host says
 * so. Otherwise the sub-line states the owner's setting and nothing about the
 * outcome, and the host line owns the outcome. When the server's own policy
 * decides there is no sub-line: the host sentence is the whole answer.
 */
export function autoSubline(view: PodUpdatesView): AutoSubline {
  const line = hostLine(view);
  if (!line) return view.settings.auto ? "intentOn" : "off";
  if (line.overridden) return null;
  if (line.token === "on") return view.settings.auto ? "on" : null;
  return view.settings.auto ? "intentOn" : "intentOff";
}

/** How often to ask again: only while the host has not picked a change up. */
export const PENDING_REFETCH_MS = 30_000;
/** After this long still pending, the line adds "check the server". */
export const PENDING_STUCK_MS = 180_000;

export function podUpdatesRefetchMs(
  view: PodUpdatesView | undefined
): number | false {
  return view && hostLine(view)?.token === "pending"
    ? PENDING_REFETCH_MS
    : false;
}

// ─── The last outcome, in words ──────────────────────────────────────────────

export type OutcomeToken =
  | "applied"
  | "up_to_date"
  | "rolled_back"
  | "rollback_failed"
  | "failed"
  | "aborted"
  | "other";

export interface OutcomeView {
  token: OutcomeToken;
  kind: StatusKind;
  label: string;
  /** One plain sentence: what happened and where the pod is now. */
  sentence: string;
  /** The recorded reason in plain words, when there is one. */
  reason: string | null;
  /** True when the update did not land — Home raises it. */
  didNotLand: boolean;
}

const REASON_WORDS: ReadonlyArray<[RegExp, string]> = [
  [
    /^manifest fetch failed/,
    "The new release's details couldn't be downloaded.",
  ],
  [/^deploy bundle invalid/, "The new release's files weren't valid."],
  [/^invalid manifest/, "The new release was refused as invalid."],
  [
    /^below minFrom/,
    "This pod has to update to an earlier release first, then to this one.",
  ],
  [/^not enough disk/, "There wasn't enough free disk space."],
  [
    /^compose preflight failed/,
    "The pre-update check of the pod's setup failed.",
  ],
  [/^image pull failed/, "The new release's images couldn't be downloaded."],
  [/^from-source build failed/, "Building the update from source failed."],
  [/^interrupted/, "The update was interrupted part-way."],
  [
    /^installing the release's deploy files failed/,
    "Installing the new release's files failed.",
  ],
  [
    /^writing the release image pins failed/,
    "Setting up the new release's images failed.",
  ],
  [/^pod-agent misconfigured/, "The pod's agent was misconfigured."],
  [
    /^kratos config generation failed/,
    "Setting up sign-in for the new release failed.",
  ],
  [/^Ory database bootstrap failed/, "Preparing the sign-in databases failed."],
  [/migration failed/, "A database change in the new release failed."],
  [
    /failed its canary health check/,
    "The new version didn't pass its health check.",
  ],
  [
    /unhealthy after the swap/,
    "The new version became unhealthy once it took over.",
  ],
  [
    /^some services failed to start/,
    "Some services didn't start on the new release.",
  ],
  [
    /^post-update verification failed/,
    "The final check after the update failed.",
  ],
];

/** The engine's fixed reason string as a sentence; the string itself when unknown. */
export function reasonInWords(reason: string | null): string | null {
  if (!reason) return null;
  for (const [pattern, words] of REASON_WORDS) {
    if (pattern.test(reason)) return words;
  }
  return reason;
}

function route(o: UpdateOutcome): string {
  return o.from && o.to ? ` (${o.from} → ${o.to})` : "";
}

export function outcomeView(o: UpdateOutcome): OutcomeView {
  const reason = reasonInWords(o.reason);
  switch (o.status) {
    case "succeeded":
      return {
        token: "applied",
        kind: "healthy",
        label: "Applied",
        sentence: o.to ? `Updated to ${o.to}.` : "The update was applied.",
        reason: null,
        didNotLand: false,
      };
    case "noop":
      // The engine was asked for the release the pod already runs.
      return {
        token: "up_to_date",
        kind: "healthy",
        label: "Up to date",
        sentence: o.to
          ? `Already on ${o.to}; nothing needed to change.`
          : "Already on the requested release; nothing needed to change.",
        reason: null,
        didNotLand: false,
      };
    case "rolled_back":
      return {
        token: "rolled_back",
        kind: "stale",
        label: "Rolled back",
        sentence:
          `The update${route(o)} didn't work, so the pod went back to ` +
          `${o.from ?? "its previous release"}` +
          (o.dbRestored
            ? " and its database was restored from the pre-update copy."
            : "."),
        reason,
        didNotLand: true,
      };
    case "rollback_failed":
      return {
        token: "rollback_failed",
        kind: "down",
        label: "Needs attention",
        sentence:
          "The update failed and the pod could not go back by itself: the person who runs its server has to look at it.",
        reason,
        didNotLand: true,
      };
    case "failed":
      return {
        token: "failed",
        kind: "down",
        label: "Failed",
        sentence: `The update${route(o)} failed.`,
        reason,
        didNotLand: true,
      };
    case "aborted":
      return {
        token: "aborted",
        kind: "stale",
        label: "Didn't start",
        sentence:
          "The update stopped before changing anything. The pod is still on its previous release.",
        reason,
        // Nothing changed and nothing is broken: a note here, not a task for Home.
        didNotLand: false,
      };
    default:
      return {
        token: "other",
        kind: "unknown",
        label: o.status,
        sentence:
          "The pod recorded an update outcome this console doesn't recognise.",
        reason,
        didNotLand: false,
      };
  }
}

/**
 * The release the pod runs, as far as the last record proves it. An applied
 * update is on `to`; a rolled-back or aborted one is still on `from`. A failed
 * rollback leaves the pod's state unknown — never guessed.
 */
export function currentRelease(last: LastUpdate): string | null {
  if (last.kind !== "recorded") return null;
  const { status, from, to } = last.outcome;
  if (status === "succeeded" || status === "noop") return to;
  if (status === "rolled_back" || status === "aborted") return from;
  return null;
}

// ─── Home's Needs-you row ────────────────────────────────────────────────────

export interface UpdateIssue {
  /** `down` = the pod may be broken; `stale` = it is safe on its old release. */
  kind: Extract<StatusKind, "down" | "stale">;
  headline: string;
  secondary?: string;
}

/** The row Home shows when the last update did not land; null otherwise. */
export function updateIssue(last: LastUpdate): UpdateIssue | null {
  if (last.kind !== "recorded") return null;
  const view = outcomeView(last.outcome);
  if (!view.didNotLand) return null;
  const headline =
    view.token === "rolled_back"
      ? "The last update was rolled back"
      : view.token === "rollback_failed"
        ? "The last update failed and could not roll back"
        : "The last update failed";
  return {
    kind: view.kind === "down" ? "down" : "stale",
    headline,
    secondary: view.reason ?? undefined,
  };
}

// ─── Doing it now ────────────────────────────────────────────────────────────

/** The host action behind "Update now" (`podHealth.requestAction`). */
export const UPDATE_NOW_ACTION = "update-now" as const;

/** The host action door's state, as `podHealth.get` returns it. */
export interface HostActionsView {
  pending: { action: string } | null;
  last:
    | {
        read: "ok";
        result: {
          action: string;
          status: "done" | "refused" | "failed";
          detail: string | null;
          finishedAt: string | null;
        };
      }
    | { read: "absent" | "unreadable" | "not_ready" };
}

export type UpdateNowRefusal =
  | "pinned"
  | "waiting"
  | "channel"
  | "policy"
  | "other";

/** Why the engine refused (`synap` cmd_clean_request, update-now), by its fixed words. */
function refusalOf(detail: string | null): UpdateNowRefusal {
  if (!detail) return "other";
  if (/pinned/.test(detail)) return "pinned";
  if (/already waiting/.test(detail)) return "waiting";
  if (/channel/.test(detail)) return "channel";
  if (/not valid/.test(detail)) return "policy";
  return "other";
}

export type UpdateNowState =
  /** Nothing asked yet (or the last answer was for another action). */
  | { kind: "idle" }
  /** Asked; the server has not taken the request yet. */
  | { kind: "waiting" }
  /** Another host action waits: one request at a time. */
  | { kind: "busy" }
  /** The server started the update at `at`; the outcome shows under Release. */
  | { kind: "started"; at: string | null }
  /** The server refused it; why, from its fixed words (`synap` update-now). */
  | { kind: "refused"; at: string | null; reason: UpdateNowRefusal }
  | { kind: "failed"; at: string | null };

/** What "Update now" shows: the host door's pending request and last answer. */
export function updateNowState(
  actions: HostActionsView | null
): UpdateNowState {
  if (!actions) return { kind: "idle" };
  if (actions.pending) {
    return actions.pending.action === UPDATE_NOW_ACTION
      ? { kind: "waiting" }
      : { kind: "busy" };
  }
  const last = actions.last;
  if (last.read !== "ok" || last.result.action !== UPDATE_NOW_ACTION) {
    return { kind: "idle" };
  }
  const r = last.result;
  if (r.status === "done") return { kind: "started", at: r.finishedAt };
  if (r.status === "refused") {
    return { kind: "refused", at: r.finishedAt, reason: refusalOf(r.detail) };
  }
  return { kind: "failed", at: r.finishedAt };
}

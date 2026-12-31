/**
 * Pod updates — the owner's auto-update SETTING (founder decision U3) and the
 * last update OUTCOME the host-side engine recorded (U4). Pure pieces + the
 * one file read; the Postgres read/write lives in `routers/pod-updates-deps.ts`.
 *
 * ONE TRUTH. The setting lives on the POD (`pod_settings.settings.updates`),
 * never in the Control Plane: the pod is the owner's, a self-hosted pod has no
 * CP at all, and the CP only ever READS it (through `GET /api/provision/status`,
 * which its health poll already calls) to decide whether to push a release.
 * The CP's `data_pods.update_policy` column is a mirror of this value, written
 * only by that poll.
 *
 * The engine itself (`synap update`) never decides WHEN to run — that is this
 * setting's job, through whichever caller runs it: the CP rolling update, and
 * the host's own nightly timer (founder, 11 Dec 2026, options A+C). The host
 * reads the setting from a FILE this backend writes in its own folder
 * (`state/update-setting/updates.json`, below), and follows it when the
 * owner chose it (`explicit`); a pod nobody configured follows the default,
 * auto on (heal turns the timer on; founder, 21 Dec 2026). What the host then does comes back in `state/auto-update.json`
 * (`readHostAutoUpdate`). `SYNAP_UPDATE_CHANNEL` in deploy/.env stays the
 * default for an operator typing a bare `synap update`. A lab pod's default
 * channel is fast (founder, 23 Dec 2026).
 */

import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isLabPod } from "@synap/shared-utils";

// ── U3: the setting ──────────────────────────────────────────────────────────

export const UPDATE_CHANNELS = ["stable", "fast"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export interface PodUpdateSettings {
  /** Apply new releases automatically. Founder default (U3): ON. */
  auto: boolean;
  /** `stable` = tagged v* releases; `fast` = every green main push. */
  channel: UpdateChannel;
}

export const DEFAULT_POD_UPDATE_SETTINGS: Readonly<PodUpdateSettings> =
  Object.freeze({ auto: true, channel: "stable" });

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return (
    typeof value === "string" &&
    (UPDATE_CHANNELS as readonly string[]).includes(value)
  );
}

/**
 * The effective setting from the raw `pod_settings.settings.updates` value.
 * `explicit` says whether the OWNER chose it (a stored, valid value) or it is
 * the default — the CP uses it to log when it overwrites a legacy CP-side
 * choice with a pod default. A malformed stored field falls back per field.
 * `lab` (default `isLabPod()`, read at call time) only moves the default
 * channel to fast; tests pass it.
 */
export function resolvePodUpdateSettings(
  raw: unknown,
  { lab = isLabPod() }: { lab?: boolean } = {}
): PodUpdateSettings & { explicit: boolean } {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const hasAuto = typeof obj.auto === "boolean";
  const hasChannel = isUpdateChannel(obj.channel);
  return {
    auto: hasAuto ? (obj.auto as boolean) : DEFAULT_POD_UPDATE_SETTINGS.auto,
    channel: hasChannel
      ? (obj.channel as UpdateChannel)
      : lab
        ? "fast"
        : DEFAULT_POD_UPDATE_SETTINGS.channel,
    explicit: hasAuto || hasChannel,
  };
}

/** Validates a PUT body: a partial `{ auto?, channel? }`, at least one field. */
export function parseUpdateSettingsPatch(
  body: unknown
): Partial<PodUpdateSettings> | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const patch: Partial<PodUpdateSettings> = {};
  if (b.auto !== undefined) {
    if (typeof b.auto !== "boolean") return null;
    patch.auto = b.auto;
  }
  if (b.channel !== undefined) {
    if (!isUpdateChannel(b.channel)) return null;
    patch.channel = b.channel;
  }
  for (const key of Object.keys(b)) {
    if (key !== "auto" && key !== "channel") return null;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

// ── The setting on the host (founder, 11 Dec 2026, options A+C) ─────────────

/**
 * The backend's own writable folder for the setting (compose: a nested rw
 * mount on the `backend` service only; heal keeps it owned by uid 10001).
 * Never `state/update-policy.json`: that file is the host operator's.
 */
export const UPDATE_SETTING_DIR =
  process.env.SYNAP_UPDATE_SETTING_DIR ||
  "/opt/synap/deploy/state/update-setting";
export const UPDATE_SETTING_FILE = "updates.json";

/** `state/update-setting/updates.json` — exactly these five keys. */
export interface HostUpdateSettingFile {
  version: 1;
  auto: boolean;
  channel: UpdateChannel;
  /** The owner chose it: the host follows the file only then. */
  explicit: boolean;
  updatedAt: string;
}

export function renderHostUpdateSetting(
  setting: PodUpdateSettings & { explicit: boolean },
  now: Date = new Date()
): HostUpdateSettingFile {
  return {
    version: 1,
    auto: setting.auto,
    channel: setting.channel,
    explicit: setting.explicit,
    updatedAt: now.toISOString(),
  };
}

/** True when the host file already says what the DB says (`updatedAt` aside). */
export function hostUpdateSettingMatches(
  text: string | null,
  setting: PodUpdateSettings & { explicit: boolean }
): boolean {
  if (text === null) return false;
  try {
    const f = JSON.parse(text) as Record<string, unknown> | null;
    return (
      !!f &&
      f.version === 1 &&
      f.auto === setting.auto &&
      f.channel === setting.channel &&
      f.explicit === setting.explicit
    );
  } catch {
    return false;
  }
}

export interface HostSettingFs {
  read(p: string): Promise<string>;
  write(p: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(p: string): Promise<void>;
}

const hostSettingFs: HostSettingFs = {
  read: (p) => readFile(p, "utf-8"),
  // 0644: root (heal, the update engine) and `synap doctor` read it; no secret.
  write: (p, text) => writeFile(p, text, { mode: 0o644 }),
  rename: (from, to) => rename(from, to),
  unlink: (p) => unlink(p),
};

/**
 * Writes the setting file (tmp + rename inside the folder). Throws on failure;
 * never creates the folder (it is the mount: absent = this pod has no host
 * door for it, ENOENT).
 */
export async function writeHostUpdateSetting(
  setting: PodUpdateSettings & { explicit: boolean },
  opts: { dir?: string; fs?: HostSettingFs; now?: Date } = {}
): Promise<void> {
  const dir = opts.dir ?? UPDATE_SETTING_DIR;
  const fs = opts.fs ?? hostSettingFs;
  const path = join(dir, UPDATE_SETTING_FILE);
  const tmp = join(dir, `.${UPDATE_SETTING_FILE}.${randomUUID()}.tmp`);
  const text = `${JSON.stringify(renderHostUpdateSetting(setting, opts.now))}\n`;
  try {
    await fs.write(tmp, text);
    await fs.rename(tmp, path);
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/**
 * The self-heal of a missed write (a failed PUT write, a pod restored from a
 * backup, a folder heal only just gave to the backend): writes the file only
 * when it differs from what the DB says. Throws when the DB read or the write
 * fails; an unreadable file is rewritten.
 */
export async function reconcileHostUpdateSetting(deps: {
  readSettingsRaw: () => Promise<unknown>;
  dir?: string;
  fs?: HostSettingFs;
  now?: Date;
}): Promise<"written" | "unchanged"> {
  const setting = resolvePodUpdateSettings(await deps.readSettingsRaw());
  const dir = deps.dir ?? UPDATE_SETTING_DIR;
  const fs = deps.fs ?? hostSettingFs;
  const current = await fs
    .read(join(dir, UPDATE_SETTING_FILE))
    .catch(() => null);
  if (hostUpdateSettingMatches(current, setting)) return "unchanged";
  await writeHostUpdateSetting(setting, { dir, fs, now: deps.now });
  return "written";
}

// ── What the host does about it: state/auto-update.json ─────────────────────

/** Written by every heal tick (`synap` `_ue_auto_update_status_write`). */
export const AUTO_UPDATE_STATUS_PATH =
  process.env.SYNAP_AUTO_UPDATE_STATUS_PATH ||
  "/opt/synap/deploy/state/auto-update.json";

const TIMER_STATES = [
  "enabled",
  "disabled",
  "masked",
  "not-installed",
  "no-systemd",
  "other",
] as const;
const DECIDED_BY = ["operator", "pod", "env", "default"] as const;
const FILE_READS = ["ok", "absent", "invalid"] as const;

export type HostDecidedBy = (typeof DECIDED_BY)[number];

export interface HostAutoUpdate {
  checkedAt: string;
  /** synap-update.timer as systemd has it. */
  timer: (typeof TIMER_STATES)[number];
  /** What the next nightly run would use. `invalid`: the operator's value is not valid. */
  effective: {
    auto: boolean;
    channel: "stable" | "fast" | "source" | "invalid";
    window: string;
    pinned: boolean;
  };
  /** Where each effective value came from. */
  source: {
    auto: HostDecidedBy;
    channel: HostDecidedBy;
    window: HostDecidedBy;
    pinned: HostDecidedBy;
  };
  /** The operator's state/update-policy.json. */
  operator: (typeof FILE_READS)[number];
  /** The setting file as the host read it. */
  pod: {
    read: (typeof FILE_READS)[number];
    auto: boolean | null;
    channel: UpdateChannel | null;
    explicit: boolean | null;
  };
}

/** `absent` (no heal tick wrote it yet) and `unreadable` are different facts. */
export type HostAutoUpdateRead =
  | ({ read: "ok" } & HostAutoUpdate)
  | { read: "absent" }
  | { read: "unreadable"; detail: string };

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);

const EFFECTIVE_CHANNELS = ["stable", "fast", "source", "invalid"] as const;

/**
 * The enums of state/auto-update.json. Each must equal what the shell writer
 * (`synap` `_ue_update_timer_state`, `_ue_policy_effective`,
 * `_ue_pod_setting_read`, `_ue_auto_update_status_write`) can write: pinned by
 * pod-updates.test.ts, which reads both sides.
 */
export const HOST_AUTO_UPDATE_ENUMS = {
  timer: TIMER_STATES,
  decidedBy: DECIDED_BY,
  fileRead: FILE_READS,
  effectiveChannel: EFFECTIVE_CHANNELS,
} as const;

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : null;

/** A version-1 status, or null. Strict: a value outside its enum is not one. */
export function parseHostAutoUpdate(raw: unknown): HostAutoUpdate | null {
  const r = record(raw);
  const e = record(r?.effective);
  const s = record(r?.source);
  const p = record(r?.pod);
  if (!r || !e || !s || !p || r.version !== 1) return null;
  const { checkedAt, timer, operator } = r;
  const { auto, channel, window, pinned } = e;
  const { read } = p;
  const src = [s.auto, s.channel, s.window, s.pinned];
  if (
    typeof checkedAt !== "string" ||
    !oneOf(TIMER_STATES, timer) ||
    typeof auto !== "boolean" ||
    !oneOf(EFFECTIVE_CHANNELS, channel) ||
    typeof window !== "string" ||
    typeof pinned !== "boolean" ||
    !oneOf(FILE_READS, operator) ||
    !oneOf(FILE_READS, read)
  ) {
    return null;
  }
  const [sa, sc, sw, sp] = src;
  if (
    !oneOf(DECIDED_BY, sa) ||
    !oneOf(DECIDED_BY, sc) ||
    !oneOf(DECIDED_BY, sw) ||
    !oneOf(DECIDED_BY, sp)
  ) {
    return null;
  }
  const ok = read === "ok";
  const { auto: podAuto, channel: podChannel, explicit: podExplicit } = p;
  return {
    checkedAt: checkedAt.slice(0, 40),
    timer,
    effective: { auto, channel, window: window.slice(0, 20), pinned },
    source: { auto: sa, channel: sc, window: sw, pinned: sp },
    operator,
    pod: {
      read,
      auto: ok && typeof podAuto === "boolean" ? podAuto : null,
      channel: ok && isUpdateChannel(podChannel) ? podChannel : null,
      explicit: ok && typeof podExplicit === "boolean" ? podExplicit : null,
    },
  };
}

export async function readHostAutoUpdate(
  path: string = AUTO_UPDATE_STATUS_PATH,
  read: (p: string) => Promise<string> = (p) => readFile(p, "utf-8")
): Promise<HostAutoUpdateRead> {
  let text: string;
  try {
    text = await read(path);
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    if (code === "ENOENT") return { read: "absent" };
    return {
      read: "unreadable",
      detail: typeof code === "string" ? code : "read failed",
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { read: "unreadable", detail: "not JSON" };
  }
  const status = parseHostAutoUpdate(raw);
  return status
    ? { read: "ok", ...status }
    : { read: "unreadable", detail: "not a version-1 status" };
}

// ── U4: the last outcome ─────────────────────────────────────────────────────

/**
 * Where the engine writes its outcome (`synap` `_ue_record`): deploy/state/
 * last-update.json on the host, mounted read-only into the backend at
 * /opt/synap/deploy (compose `backend.volumes`).
 */
export const LAST_UPDATE_PATH =
  process.env.SYNAP_LAST_UPDATE_PATH ||
  "/opt/synap/deploy/state/last-update.json";

/** Outcomes the owner must hear about: the update did not land. */
export const NOTIFY_UPDATE_STATUSES = [
  "rolled_back",
  "rollback_failed",
  "failed",
] as const;
export type NotifyUpdateStatus = (typeof NOTIFY_UPDATE_STATUSES)[number];

export function isNotifyUpdateStatus(s: string): s is NotifyUpdateStatus {
  return (NOTIFY_UPDATE_STATUSES as readonly string[]).includes(s);
}

/**
 * The METADATA of one engine outcome — what leaves the pod. Deliberately not
 * the raw record: `backup` (a host file path) and `pod` (already known) are
 * dropped, and `reason` is one of the engine's fixed strings, capped.
 */
export interface PodUpdateOutcome {
  /** Stable id: the record's own `id`, else a hash of (ts, from, to, status). */
  updateId: string;
  status: string;
  from: string | null;
  to: string | null;
  at: string | null;
  reason: string | null;
  dbRestored: boolean;
}

/**
 * `ok` = a record was read; `absent` = no update has ever been recorded here
 * (or the deploy dir is not mounted); `failed` = the file exists but could not
 * be read or parsed. `absent` and `failed` are different facts — a consumer
 * must never treat a failed read as "nothing happened".
 */
export type LastUpdateRead =
  | { read: "ok"; outcome: PodUpdateOutcome }
  | { read: "absent" }
  | { read: "failed"; error: string };

function str(v: unknown, max = 200): string | null {
  return typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
}

/** Projects a parsed record to its metadata. Null when it is not a record. */
export function projectUpdateOutcome(raw: unknown): PodUpdateOutcome | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const status = str(r.status, 40);
  if (!status) return null;
  const at = str(r.ts, 40);
  const from = str(r.from, 120);
  const to = str(r.to, 120);
  const updateId =
    str(r.id, 120) ??
    createHash("sha256")
      .update(`${at ?? ""}|${from ?? ""}|${to ?? ""}|${status}`)
      .digest("hex")
      .slice(0, 24);
  return {
    updateId,
    status,
    from,
    to,
    at,
    reason: str(r.reason, 200),
    dbRestored: r.dbRestored === true,
  };
}

export async function readLastUpdate(
  path: string = LAST_UPDATE_PATH,
  read: (p: string) => Promise<string> = (p) => readFile(p, "utf-8")
): Promise<LastUpdateRead> {
  let text: string;
  try {
    text = await read(path);
  } catch (err) {
    if ((err as { code?: unknown })?.code === "ENOENT")
      return { read: "absent" };
    return {
      read: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
  try {
    const outcome = projectUpdateOutcome(JSON.parse(text));
    return outcome
      ? { read: "ok", outcome }
      : { read: "failed", error: "last-update.json is not an update record" };
  } catch (err) {
    return {
      read: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── The status section the CP reads ──────────────────────────────────────────

export interface PodUpdatesStatus {
  /** null ⇔ the settings read FAILED (never folded into the default). */
  settings: (PodUpdateSettings & { explicit: boolean }) | null;
  settingsRead: "ok" | "failed";
  lastUpdate: LastUpdateRead;
  /** What the host does about automatic updates (`state/auto-update.json`). */
  host: HostAutoUpdateRead;
  /** This pod is a lab (`isLabPod()`): pod admin shows its one-card Updates page. */
  lab: boolean;
  /**
   * Whether a person chose the channel (`chosen`) or it is the default
   * (`default`: stable, or fast on a lab). A failed settings read is `default`
   * here; `settings: null` already says the read failed.
   */
  channelSource: "chosen" | "default";
}

/**
 * `updates` on `GET /api/provision/status`. Never throws: each part degrades to
 * its own failed state. Contains no secret — the setting, outcome metadata and
 * the host's auto-update state.
 */
export async function buildPodUpdatesStatus(deps: {
  readSettingsRaw: () => Promise<unknown>;
  readLastUpdate: () => Promise<LastUpdateRead>;
  readHostAutoUpdate: () => Promise<HostAutoUpdateRead>;
}): Promise<PodUpdatesStatus> {
  const [settingsResult, lastUpdate, host] = await Promise.all([
    deps.readSettingsRaw().then(
      (raw) => ({ ok: true as const, raw }),
      () => ({ ok: false as const })
    ),
    deps.readLastUpdate().catch((err): LastUpdateRead => ({
      read: "failed",
      error: err instanceof Error ? err.message : String(err),
    })),
    deps.readHostAutoUpdate().catch((): HostAutoUpdateRead => ({
      read: "unreadable",
      detail: "read failed",
    })),
  ]);
  return {
    settings: settingsResult.ok
      ? resolvePodUpdateSettings(settingsResult.raw)
      : null,
    settingsRead: settingsResult.ok ? "ok" : "failed",
    lastUpdate,
    host,
    lab: isLabPod(),
    channelSource:
      settingsResult.ok &&
      settingsResult.raw !== null &&
      typeof settingsResult.raw === "object" &&
      isUpdateChannel((settingsResult.raw as Record<string, unknown>).channel)
        ? "chosen"
        : "default",
  };
}

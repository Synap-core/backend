/**
 * The ask for a capability on one of the person's computers: ONE rule, two
 * doors (Hub REST `POST /installations/request` and MCP
 * `synap_request_installation`). Reconciliation f75fbb48 §3.4, founder
 * 2026-11-07 and 2026-11-08 ("an AI can ask to add a capability from the
 * marketplace and choose which computer to install it on, and the person
 * accepts, closing the loop").
 *
 *   requestInstallation   install, update, verify or remove one capability on
 *                         one computer. A person's ask applies; an agent's
 *                         install, update or removal is ONE proposal
 *                         (`installation/request`). With `fromCatalog`, a
 *                         capability the pod does not have yet is checked
 *                         against Synap's catalog definition, and the same
 *                         proposal adds it on approval: one card, "add X and
 *                         install it on Mac".
 *   requestPodInstall     the pod itself as the target: a capability that
 *                         runs on the pod is added from the catalog through
 *                         the one marketplace door (`runMarketInstall`: an
 *                         agent proposes `capability.install`).
 *   loadCatalogCapability where a catalog capability runs (pod, computer,
 *                         which systems) and its licence, from its definition.
 *   computerChoices       each of the person's computers, and whether this
 *                         capability can go on it (and why not).
 *
 * A refusal is an answer with a code and a reason the caller can act on, never
 * a throw: a computer whose system it does not support, a computer without
 * "Installs from the pod" (or with it on and no live key carrying it), a pod capability sent to a computer, or the
 * reverse.
 */

import { TRPCError } from "@trpc/server";
import { db, eq } from "@synap/database";
import { capabilities } from "@synap/database/schema";
import {
  asLocation,
  CapabilityComputerSpecSchema,
  ComputerBlockError,
  DURATION_UNIT_SECONDS,
  DURATION_UNITS,
  SIZE_UNIT_BYTES,
  SIZE_UNITS,
  installKind,
  loginItemFor,
  loginItemName,
  pickComputerSpec,
  resolveSettingsFor,
  settingRefs,
  settingsDeclarationOf,
  type SettingsDeclaration,
  type SettingsProblem,
} from "@synap-core/types/capability-manifest";
import { platformLabel } from "@synap-core/types/computers";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import { listMachines } from "../machine-roster.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { deepEqual } from "../capabilities/market-source.js";
import {
  applyInstallationRequest,
  computerRefOf,
  InstallationRequestError,
  installRefusal,
  loadInstallableCapability,
  loadLiveInstallation,
  reconcileInstallation,
  repairKindFor,
  requestNeedsApproval,
  definitionChange,
  readRecipeNamesOf,
  type DefinitionChange,
  type ComputerRef,
  type InstallableCapability,
  type InstallationRequestAction,
} from "./installations.js";

// ── Where a capability runs ─────────────────────────────────────────────────

/** A capability in Synap's catalog, as far as where it runs is concerned. */
export interface CatalogCapability {
  capabilityKey: string;
  name: string;
  version: string | null;
  /** Where it runs: `["pod"]` when it declares no placement. */
  runsOn: Array<"pod" | "computer">;
  /** The systems it installs on (`process.platform` values), when it runs on a computer. */
  platforms: string[];
  licence: string | null;
  /** Its computer blocks and kind, when it can be installed on a computer. */
  installable: {
    manifest: Record<string, unknown>;
    kind: "service" | "tool";
  } | null;
}

function runsOnOf(
  spec: Record<string, unknown> | null
): Array<"pod" | "computer"> {
  const runsOn = (spec?.placement as { runsOn?: unknown } | undefined)?.runsOn;
  if (!Array.isArray(runsOn)) return ["pod"];
  const out = runsOn.filter(
    (r): r is "pod" | "computer" => r === "pod" || r === "computer"
  );
  return out.length > 0 ? out : ["pod"];
}

function platformsOf(spec: Record<string, unknown> | null): string[] {
  const platforms = (spec?.placement as { platforms?: unknown } | undefined)
    ?.platforms;
  if (!Array.isArray(platforms)) return [];
  return [
    ...new Set(
      platforms
        .map((p) => (p as { os?: unknown })?.os)
        .filter((os): os is string => typeof os === "string")
    ),
  ];
}

/**
 * Where a capability DEFINITION runs, and what it would install on a
 * computer. Pure; the catalog read and the search projection share it.
 */
export function describePlacement(
  capabilityKey: string,
  definition: Record<string, unknown>,
  version: string | null
): CatalogCapability {
  const spec = pickComputerSpec(definition);
  let installable: CatalogCapability["installable"] = null;
  if (spec) {
    const parsed = CapabilityComputerSpecSchema.safeParse(spec);
    const kind = parsed.success ? installKind(parsed.data) : null;
    if (kind) installable = { manifest: spec, kind };
  }
  return {
    capabilityKey,
    name: typeof definition.name === "string" ? definition.name : capabilityKey,
    version:
      version ??
      (typeof definition.version === "string" ? definition.version : null),
    runsOn: runsOnOf(spec),
    platforms: platformsOf(spec),
    licence: typeof spec?.licence === "string" ? spec.licence : null,
    installable,
  };
}

/**
 * A capability of Synap's own catalog by key, read from its definition (the
 * cached row, else the Control Plane by key, signature-checked: the same
 * resolution an install applies). Null when the catalog has no such
 * capability.
 */
export async function loadCatalogCapability(
  capabilityKey: string
): Promise<CatalogCapability | null> {
  const { lookupCatalogEntry, resolveCatalogDefinition } =
    await import("../capabilities/marketplace-install.js");
  const { capabilityElementOf } =
    await import("../capabilities/package-element.js");
  const entry = await lookupCatalogEntry("capability", capabilityKey, null);
  const definition = await resolveCatalogDefinition(
    "capability",
    capabilityKey,
    entry
  );
  if (!definition) return null;
  return describePlacement(
    capabilityKey,
    capabilityElementOf(definition) as Record<string, unknown>,
    entry?.version ?? null
  );
}

/**
 * Does the pod's copy of the marketplace list a capability by this key? Read
 * from the cached catalog only (no Control Plane call): it words a refusal,
 * it decides nothing. A retired entry is not offered, so it does not count.
 */
async function inCatalogCache(capabilityKey: string): Promise<boolean> {
  const { lookupCatalogEntry } =
    await import("../capabilities/marketplace-install.js");
  try {
    return !!(await lookupCatalogEntry("capability", capabilityKey, null));
  } catch (err) {
    if (err instanceof TRPCError && err.code === "PRECONDITION_FAILED")
      return false;
    throw err;
  }
}

/** Is a capability with this catalog key on the pod (whatever it runs on)? */
async function capabilityOnPod(capabilityKey: string): Promise<boolean> {
  const [row] = await db
    .select({ id: capabilities.id })
    .from(capabilities)
    .where(eq(capabilities.templateKey, capabilityKey))
    .limit(1);
  return !!row;
}

// ── The person's computers ──────────────────────────────────────────────────

/**
 * The person's computers, by name, read through the ONE roster
 * (`machine-roster.ts` `listMachines`, what pod admin and `machines.list`
 * show), as the doors name a computer.
 */
export async function listPersonsComputers(
  personId: string
): Promise<ComputerRef[]> {
  return (await listMachines(personId))
    .map((m) => computerRefOf(personId, m))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What a computer is called in words a person says: any case, no `.local`. */
function plainName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
}

/** The words of a name: "MacBook-Pro-de-Antoine" → macbook, pro, de, antoine. */
function wordsOf(name: string): string[] {
  return plainName(name)
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** A system as a person names it ("my Mac") → `process.platform`. */
const SYSTEM_ALIASES: Record<string, string> = {
  mac: "darwin",
  macos: "darwin",
  linux: "linux",
  windows: "win32",
};

export type ComputerMatch =
  | { status: "found"; computer: ComputerRef }
  | { status: "ambiguous"; candidates: ComputerRef[] }
  | { status: "not_found" };

/**
 * Which of these computers a caller means by `ref`, the way a person names
 * one ("install it on my Mac"). The first rung that matches decides:
 *
 *   1. its id;
 *   2. its exact name;
 *   3. its name in any case, a trailing `.local` ignored on both sides (the
 *      Mac calls itself `MacBook-Pro.local`, the CLI `MacBook-Pro`);
 *   4. a prefix of its name, or each word of `ref` starting a word of its
 *      name ("macbook", "pro");
 *   5. a system: "mac" / "macos", "linux", "windows" → the person's only
 *      computer on it.
 *
 * Two computers on the deciding rung answer `ambiguous` with both: it never
 * guesses between them. Pure.
 */
export function matchComputer(
  computers: readonly ComputerRef[],
  ref: string
): ComputerMatch {
  const raw = ref.trim();
  const wanted = plainName(raw);
  const words = wordsOf(raw);
  const rungs: Array<(c: ComputerRef) => boolean> = [
    (c) => c.id === raw,
    (c) => c.name === raw,
    (c) => plainName(c.name) === wanted,
    (c) => {
      const own = wordsOf(c.name);
      return (
        plainName(c.name).startsWith(wanted) ||
        (words.length > 0 &&
          words.every((w) => own.some((o) => o.startsWith(w))))
      );
    },
    (c) => !!SYSTEM_ALIASES[wanted] && c.os === SYSTEM_ALIASES[wanted],
  ];
  if (!wanted) return { status: "not_found" };
  for (const rung of rungs) {
    const hits = computers.filter(rung);
    if (hits.length === 1) return { status: "found", computer: hits[0]! };
    if (hits.length > 1) return { status: "ambiguous", candidates: hits };
  }
  return { status: "not_found" };
}

/**
 * One of the person's computers as a caller names it (`matchComputer`), with
 * all of them for a refusal to choose again from.
 */
export async function findPersonsComputer(
  personId: string,
  ref: string
): Promise<ComputerMatch & { computers: ComputerRef[] }> {
  const computers = await listPersonsComputers(personId);
  return { ...matchComputer(computers, ref), computers };
}

/** A computer as an agent chooses among them. */
export interface ComputerChoice {
  id: string;
  name: string;
  /** Its system as a person reads it ("macOS"). */
  system: string | null;
  /** Its system as `process.platform` ("darwin"): what install steps are keyed by. */
  os: string | null;
  arch: string | null;
  installsFromPod: boolean;
  /** Can this capability go on it? Absent when no capability is in question. */
  canInstall?: boolean;
  /** Why not, in words. */
  why?: string;
}

/** Why this capability cannot go on this computer, with a code; null when it can. */
export function computerRefusal(
  manifest: Record<string, unknown>,
  computer: ComputerRef
): { reason: CannotInstallReason; error: string } | null {
  const error = installRefusal({ manifest }, computer);
  if (!error) return null;
  if (!computer.installsFromPod)
    return { reason: "INSTALLS_FROM_POD_OFF", error };
  if (!computer.hostRunnerKey) return { reason: "INSTALLS_KEY_MISSING", error };
  if (!runsOnOf(manifest).includes("computer"))
    return { reason: "RUNS_ON_POD", error };
  return { reason: "UNSUPPORTED_COMPUTER", error };
}

/**
 * The computer has not reported its processor, and this capability runs only
 * on some processors of its system: allowed (the computer's runner checks
 * it before any step runs), with the why saying so.
 */
function archUnknownMatters(
  manifest: Record<string, unknown>,
  computer: ComputerRef
): boolean {
  if (computer.arch || !computer.os) return false;
  const platforms = (manifest.placement as { platforms?: unknown } | undefined)
    ?.platforms;
  if (!Array.isArray(platforms)) return false;
  return platforms.some(
    (p: { os?: unknown; arch?: unknown }) =>
      p?.os === computer.os && Array.isArray(p.arch) && p.arch.length > 0
  );
}

/** The person's computers, each with whether this capability fits it. */
export function computerChoices(
  computers: ComputerRef[],
  manifest?: Record<string, unknown> | null
): ComputerChoice[] {
  return computers.map((c) => {
    const base: ComputerChoice = {
      id: c.id,
      name: c.name,
      system: platformLabel(c.os),
      os: c.os,
      arch: c.arch,
      installsFromPod: c.installsFromPod,
    };
    if (manifest === undefined) return base;
    const refusal = manifest ? computerRefusal(manifest, c) : null;
    return manifest && !refusal
      ? {
          ...base,
          canInstall: true,
          ...(archUnknownMatters(manifest, c)
            ? {
                why: "Its processor is not known yet: it runs only on some processors, and the computer checks that before it installs.",
              }
            : {}),
        }
      : {
          ...base,
          canInstall: false,
          why: refusal?.error ?? "It runs on the pod, not on a computer.",
        };
  });
}

/** Where a catalog capability runs, as both catalog reads show it. */
export interface CatalogPlacement {
  /** Absent for an entry that is not a capability, or carries no definition. */
  runsOn?: Array<"pod" | "computer">;
  systems?: string[];
  licence?: string | null;
  computers?: ComputerChoice[];
  /**
   * The settings a person (or an agent's ask) gives when it installs
   * (`manifest.settings`): each field's key, label, type, default and
   * choices. Absent when it declares none. A `choicesFrom` field's choices
   * come from the computer once the tool is installed: on a first install it
   * takes a typed value or its default.
   */
  settings?: SettingsDeclaration;
  /**
   * The capability's `settings` block does not pass the computer contract:
   * why (it cannot be installed until its definition is fixed). Never read
   * as "it declares none".
   */
  settingsProblem?: string;
}

/**
 * The ONE placement projection of a catalog capability for one person: what
 * `market.search` and `synap_find`'s marketplace arm add to each capability
 * entry, so the two reads can never disagree. A capability that runs on a
 * computer adds its systems, its licence and the person's computers, each
 * with `canInstall` or `why` not (`computerChoices`), and the settings it
 * asks for (`settings`). The person's computers
 * are read once per reader, only when an entry runs on a computer.
 */
export function catalogPlacementReader(
  personId: string
): (entry: {
  kind: string;
  slug: string;
  version: string | null;
  definition: Record<string, unknown> | null;
}) => Promise<CatalogPlacement> {
  let computers: Promise<ComputerRef[]> | null = null;
  return async (entry) => {
    if (entry.kind !== "capability" || !entry.definition) return {};
    const { capabilityElementOf } =
      await import("../capabilities/package-element.js");
    const p = describePlacement(
      entry.slug,
      capabilityElementOf(entry.definition) as Record<string, unknown>,
      entry.version
    );
    if (!p.runsOn.includes("computer")) return { runsOn: p.runsOn };
    computers ??= listPersonsComputers(personId);
    let settings: SettingsDeclaration | null = null;
    let settingsProblem: string | null = null;
    try {
      settings = settingsDeclarationOf(p.installable?.manifest ?? null);
    } catch (err) {
      if (!(err instanceof ComputerBlockError)) throw err;
      settingsProblem = `${entry.slug}: ${err.message}`;
    }
    return {
      runsOn: p.runsOn,
      systems: p.platforms,
      licence: p.licence,
      ...(settings ? { settings } : {}),
      ...(settingsProblem ? { settingsProblem } : {}),
      computers: computerChoices(
        await computers,
        p.installable?.manifest ?? null
      ),
    };
  };
}

// ── The ask ─────────────────────────────────────────────────────────────────

export type CannotInstallReason =
  | "INSTALLS_FROM_POD_OFF"
  /** The switch is on, but no live key of the computer carries `host.runner`. */
  | "INSTALLS_KEY_MISSING"
  | "UNSUPPORTED_COMPUTER"
  | "RUNS_ON_POD"
  | "RUNS_ON_COMPUTER";

export type InstallationAsk =
  | {
      status: "approved";
      installationId: string;
      jobId: string | null;
    }
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl?: string;
      message: string;
    }
  | {
      status: "refused";
      code:
        | "NOT_INSTALLABLE"
        | "NOT_IN_CATALOG"
        | "NOT_INSTALLED"
        | "CANNOT_INSTALL"
        | "INVALID_SETTINGS"
        | "BROKEN_DEFINITION"
        | "DENIED";
      /** For CANNOT_INSTALL: which check refused it. */
      reason?: CannotInstallReason;
      error: string;
      httpStatus: 400 | 403 | 404 | 409;
      /** For INVALID_SETTINGS: each problem, by setting key. */
      problems?: SettingsProblem[];
      /** The computer blocks it was checked against, for `computerChoices`. */
      manifest?: Record<string, unknown>;
    };

type Refused = Extract<InstallationAsk, { status: "refused" }>;

function refused(
  httpStatus: 400 | 403 | 404 | 409,
  code: Refused["code"],
  error: string,
  reason?: CannotInstallReason,
  manifest?: Record<string, unknown>
): Refused {
  return {
    status: "refused",
    code,
    error,
    httpStatus,
    ...(reason ? { reason } : {}),
    ...(manifest ? { manifest } : {}),
  };
}

export interface InstallationAskInput {
  userId: string;
  agentUserId: string | null;
  computer: ComputerRef;
  capabilityKey: string;
  action: InstallationRequestAction;
  version?: string | null;
  sessionId?: string;
  /** The asker's own WHY, appended to the card's sentence. */
  reasoning?: string;
  /**
   * Settings for this tool on this computer (`manifest.settings`), for an
   * install or an update: merged over the ones kept, then the defaults, and
   * checked strictly (`resolveSettings`). Absent: the ones kept, else the
   * defaults. A key `null` clears it.
   */
  settings?: Record<string, unknown>;
  /**
   * The pod does not have the capability yet: check it against Synap's
   * catalog definition, and add it from the catalog when the install is
   * approved (one proposal). Off for the computer's own REST ask.
   */
  fromCatalog?: boolean;
  /**
   * The POD files this ask on its own (self-heal: "try again" once its
   * retries stopped, or a prerequisite nobody approved): always ONE proposal
   * for the person, one tap, even for a repair that would otherwise ask
   * nobody; authored by `author`, with this sentence on the card.
   */
  filedByPod?: { author: `system:${string}`; reasoning: string };
}

/** What the proposal carries to add a catalog capability on approval. */
export interface CatalogAddition {
  slug: string;
  name: string;
  version: string | null;
  licence: string | null;
}

/**
 * A version a person can read. A catalog capability's version is the Control
 * Plane's content hash (`h-<12 hex>`): it pins what the approval installs
 * (`catalog.version`, checked again on approval) but means nothing to a
 * person, so the sentence leaves it out.
 */
function readableVersion(version: string | null): string | null {
  return version && !version.startsWith("h-") ? version : null;
}

/**
 * The card's word on the recipes that will run WITHOUT the person's approval
 * once this is approved (`effect: "read"` recipes an agent may run at once,
 * `recipeReadVerdict`): approving the install is approving that, so it is
 * said, never implied.
 */
function readsClause(reads: readonly string[]): string {
  if (reads.length === 0) return "";
  return ` ${reads.length === 1 ? "Its read-only recipe" : "Its read-only recipes"} ${reads.join(", ")} will run when an agent asks, without asking you.`;
}

/** Text values longer than this are cut on the card, with how much more there is. */
const SHOWN_TEXT_MAX = 120;

/**
 * A setting's value as the card shows it, never a raw object: a folder in
 * full (what the tool may write to is never cut), a choice by its option's
 * label, a long text cut with the count of what is not shown.
 */
function shownValue(
  field: SettingsDeclaration["fields"][number],
  value: unknown,
  computerNames: ReadonlyMap<string, string> = new Map()
): string {
  const labelOf = (v: unknown) => {
    const opt = field.options?.find((o) => o.value === v);
    return opt?.label ? `${opt.label} (${String(v)})` : String(v);
  };
  if (Array.isArray(value))
    return value
      .map((v) => (typeof v === "string" ? labelOf(v) : JSON.stringify(v)))
      .join(", ");
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (field.type === "folder") return String(value);
  if (field.type === "choice" || field.type === "app") return labelOf(value);
  // A location in full, by its computer's name (what holds the data is never cut).
  const location = field.type === "location" ? asLocation(value) : null;
  if (location)
    return `${computerNames.get(location.computerId) ?? "a computer of yours"}:${location.path}`;
  // A size or a duration in the largest unit it fills at least once: 500 MB
  // reads "500 MB", never "0.5 GB"; 90 seconds reads "1.5 minutes".
  if (field.type === "size" && typeof value === "number") {
    const unit =
      [...SIZE_UNITS].reverse().find((u) => value >= SIZE_UNIT_BYTES[u]) ??
      "MB";
    return `${+(value / SIZE_UNIT_BYTES[unit]).toFixed(2)} ${unit}`;
  }
  if (field.type === "duration" && typeof value === "number") {
    const unit =
      [...DURATION_UNITS]
        .reverse()
        .find((u) => value >= DURATION_UNIT_SECONDS[u]) ?? "seconds";
    return `${+(value / DURATION_UNIT_SECONDS[unit]).toFixed(2)} ${unit}`;
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > SHOWN_TEXT_MAX
    ? `${text.slice(0, SHOWN_TEXT_MAX - 1)}… (${text.length - SHOWN_TEXT_MAX + 1} more characters)`
    : text;
}

/**
 * What the tool may do in the folder a setting names, from
 * `permissions.filesystem` (`{setting:<key>}` in a path): read and write,
 * read, or nothing declared.
 */
function folderAccess(
  manifest: Record<string, unknown> | null,
  key: string
): "rw" | "r" | null {
  const fs = (manifest?.permissions as { filesystem?: unknown } | undefined)
    ?.filesystem;
  let access: "rw" | "r" | null = null;
  for (const entry of Array.isArray(fs) ? fs : []) {
    const e = entry as { path?: unknown; access?: unknown };
    if (typeof e.path !== "string" || !settingRefs(e.path).includes(key))
      continue;
    if (e.access === "rw") return "rw";
    access = "r";
  }
  return access;
}

/**
 * The card's word on the settings this ask applies: every value of a first
 * install, the changed ones of an update. Approving them is approving what
 * the tool will do (which apps it records, where it stores), so they are
 * said, never implied: a folder in full, with what the tool may do there.
 */
export function settingsClause(
  decl: SettingsDeclaration | null,
  values: Record<string, unknown> | null,
  previous: Record<string, unknown> | null,
  manifest: Record<string, unknown> | null = null,
  computerNames: ReadonlyMap<string, string> = new Map()
): string {
  if (!decl || !values) return "";
  const lines: string[] = [];
  for (const f of decl.fields) {
    const now = values[f.key];
    const before = previous?.[f.key];
    if (previous && deepEqual(now ?? null, before ?? null)) continue;
    if (now === undefined && before === undefined) continue;
    const access = f.type === "folder" ? folderAccess(manifest, f.key) : null;
    const where =
      now === undefined || !access
        ? ""
        : access === "rw"
          ? " (the tool may read and write there)"
          : " (the tool may read there)";
    lines.push(
      previous && before !== undefined
        ? `${f.label}: ${shownValue(f, before, computerNames)} → ${now === undefined ? "none" : shownValue(f, now, computerNames)}${where}`
        : `${f.label}: ${now === undefined ? "none" : shownValue(f, now, computerNames)}${where}`
    );
  }
  if (lines.length === 0) return "";
  return ` ${previous ? "Settings change" : "Settings"}: ${lines.join("; ")}.`;
}

/**
 * The card's word on a login item this ask adds (`loginItem.<os>`), by its
 * name (`live.synap.tool.<capabilityKey>`): a program that starts at every
 * sign-in is named in the consent (design a634cc30 D3), never implied.
 * Throws `ComputerBlockError` on a block that does not pass the contract.
 */
export function loginItemClause(
  manifest: Record<string, unknown>,
  before: Record<string, unknown> | null,
  os: string | null,
  capabilityKey: string
): string {
  if (!loginItemFor(manifest, os)) return "";
  // Already on the computer with the approved snapshot: not announced again.
  let had = false;
  try {
    had = !!loginItemFor(before, os);
  } catch (err) {
    if (!(err instanceof ComputerBlockError)) throw err;
  }
  if (had) return "";
  const name = loginItemName(capabilityKey);
  return ` It adds a login item, ${name}: a program of yours that starts when you sign in (never as administrator).`;
}

/** The sentence the approval card shows. */
function reasoningFor(
  input: InstallationAskInput,
  live: boolean,
  addition: CatalogAddition | null,
  change: DefinitionChange | null = null,
  reads: readonly string[] = [],
  extra = ""
): string {
  return (
    reasoningSentence(input, live, addition, change) +
    (input.action === "remove" ? "" : readsClause(reads) + extra)
  );
}

function reasoningSentence(
  input: InstallationAskInput,
  live: boolean,
  addition: CatalogAddition | null,
  change: DefinitionChange | null
): string {
  const { capabilityKey: key, computer } = input;
  if (input.action === "remove")
    return `Remove ${key} from ${computer.name}: its removal steps run on that computer.`;
  if (addition) {
    const what = [
      readableVersion(addition.version) ? `version ${addition.version}` : null,
      addition.licence ? `licence ${addition.licence}` : null,
    ].filter(Boolean);
    return `Add "${addition.name}" (${key}${what.length ? `, ${what.join(", ")}` : ""}) from the marketplace to the pod, then install it on ${computer.name}: its install steps run on that computer, then it is checked.`;
  }
  if (live && change) {
    const what = [
      change.recipesAdded.length
        ? `adds ${change.recipesAdded.length === 1 ? "recipe" : "recipes"}: ${change.recipesAdded.join(", ")}`
        : null,
      change.recipesRemoved.length
        ? `removes ${change.recipesRemoved.length === 1 ? "recipe" : "recipes"}: ${change.recipesRemoved.join(", ")}`
        : null,
    ].filter(Boolean);
    return `Update ${key} on ${computer.name} to the pod's current definition${what.length ? ` (${what.join("; ")})` : ""}: its install steps run again on that computer, then it is checked.`;
  }
  return live
    ? `Change ${key} on ${computer.name} to version ${input.version ?? "latest"}: its install steps run again on that computer.`
    : `Install ${key} on ${computer.name}: its install steps run on that computer, then it is checked.`;
}

/**
 * Add a catalog capability to the pod as the person who approved an agent's
 * ask (the `installation/request` executor, which declares
 * `widensCredential`), through the one marketplace applier, and read it back
 * with its computer blocks.
 */
export async function addCatalogCapability(
  addition: CatalogAddition,
  approverId: string
): Promise<InstallableCapability | null> {
  const { applyMarketInstall, assertApproverMayInstall } =
    await import("../capabilities/marketplace-install.js");
  // Added for the whole pod (no space): only a pod admin approves it
  // (finding 15f4851e; the install rung admits no one else to decide it).
  await assertApproverMayInstall({
    userId: approverId,
    kind: "capability",
    slug: addition.slug,
    version: addition.version,
    workspaceId: null,
  });
  await applyMarketInstall({
    kind: "capability",
    slug: addition.slug,
    version: addition.version,
    params: {},
    userId: approverId,
    workspaceId: null,
    // The person approved an agent's ask: their approval is the presence for
    // its READS only (founder 13 Dec 2026, card tools-on-by-default on
    // session 97983dfa); writes stay off.
    enableOnInstall: "reads",
  });
  return loadInstallableCapability(addition.slug);
}

/**
 * Ask for a capability on one of the person's computers. Approval is once
 * per (capability, computer): a verify, or an install of the version already
 * approved (a repair), asks nobody. The computer must have "Installs from
 * the pod" on and the capability's placement must allow it.
 */
export async function requestInstallation(
  input: InstallationAskInput
): Promise<InstallationAsk> {
  const { computer, capabilityKey: key } = input;
  const capability = await loadInstallableCapability(key);
  let addition: CatalogAddition | null = null;
  let manifest: Record<string, unknown>;
  let kind: "service" | "tool";

  if (capability) {
    manifest = capability.manifest;
    kind = capability.kind;
  } else {
    if (!input.fromCatalog)
      return refused(
        404,
        "NOT_INSTALLABLE",
        (await inCatalogCache(key))
          ? `${key} is in the marketplace but not on this pod yet: add it with \`synap market install ${key}\`, or ask an agent to install it on this computer.`
          : `${key} is not a capability this pod can install on a computer.`
      );
    if (await capabilityOnPod(key))
      return refused(
        409,
        "CANNOT_INSTALL",
        `${key} runs on the pod, not on a computer, and it is already on the pod.`,
        "RUNS_ON_POD"
      );
    const catalog = await loadCatalogCapability(key);
    if (!catalog)
      return refused(
        404,
        "NOT_IN_CATALOG",
        `${key} is not in Synap's marketplace. Search it with market.search (synap_run_capability) and use the slug it returns.`
      );
    if (!catalog.installable)
      return refused(
        409,
        "CANNOT_INSTALL",
        `${key} runs on the pod, not on a computer: ask again with computer "pod".`,
        "RUNS_ON_POD"
      );
    if (input.action !== "install")
      return refused(
        409,
        "NOT_INSTALLED",
        `${key} is not on the pod yet, so nothing is installed to ${input.action}: ask to install it.`
      );
    manifest = catalog.installable.manifest;
    kind = catalog.installable.kind;
    addition = {
      slug: key,
      name: catalog.name,
      version: catalog.version,
      licence: catalog.licence,
    };
  }

  const live = capability ? await loadLiveInstallation(computer.id, key) : null;

  // Settings change with an install or an update; a check or a removal
  // takes none.
  let decl: SettingsDeclaration | null = null;
  let settings: Record<string, unknown> | undefined;
  // What the card adds to its sentence: the settings this ask applies, and a
  // login item it starts.
  let extra = "";
  if (input.action === "verify" || input.action === "remove") {
    if (input.settings && Object.keys(input.settings).length > 0)
      return refused(
        400,
        "INVALID_SETTINGS",
        `Settings change with an install or an update, not a ${input.action === "verify" ? "check" : "removal"}.`
      );
  } else {
    try {
      decl = settingsDeclarationOf(manifest);
      const resolved = resolveSettingsFor(
        manifest,
        input.settings ?? null,
        live?.settings ?? null
      );
      if (!resolved.ok)
        return {
          ...refused(
            400,
            "INVALID_SETTINGS",
            input.filedByPod
              ? // The pod files for the person, who has not given them yet:
                // say what to fill, so the refusal can reach them.
                `${key} needs settings before it can be installed on ${computer.name}: ${resolved.problems.map((p) => p.message).join("; ")}. Install it from ${computer.name}'s page with its settings.`
              : `The settings for ${key} are not valid: ${resolved.problems.map((p) => p.message).join("; ")}.`
          ),
          problems: resolved.problems,
        };
      // A location names one of THIS person's computers and a folder it can
      // hold (`locations.ts`); another's computer is not found, as the
      // install door says of it.
      const { locationSettingsProblems, locationLibraryClause } =
        await import("./locations.js");
      const located = await locationSettingsProblems({
        personId: input.userId,
        decl,
        values: resolved.values,
        installedOn: computer,
      });
      if (located.problems.length > 0)
        return {
          ...refused(
            located.notYours ? 404 : 400,
            "INVALID_SETTINGS",
            `The settings for ${key} are not valid: ${located.problems.map((p) => p.message).join("; ")}.`
          ),
          problems: located.problems,
        };
      settings = resolved.values;
      // A location is shown by its computer's name: read only when one is declared.
      const names = new Map<string, string>(
        decl?.fields.some((f) => f.type === "location")
          ? (await listPersonsComputers(input.userId)).map(
              (c): [string, string] => [c.id, c.name]
            )
          : []
      );
      extra =
        settingsClause(
          decl,
          resolved.values,
          live ? (live.settings ?? {}) : null,
          manifest,
          names
        ) +
        (await locationLibraryClause({
          personId: input.userId,
          decl,
          values: resolved.values,
          capabilityKey: key,
          computerNames: names,
        })) +
        loginItemClause(manifest, live?.manifest ?? null, computer.os, key);
    } catch (err) {
      if (!(err instanceof ComputerBlockError)) throw err;
      // A stored block that no longer passes the contract is a refusal,
      // never read as "no settings" (which would wipe the person's).
      return refused(
        409,
        "BROKEN_DEFINITION",
        `${key} cannot be installed or updated: ${err.message}.`,
        undefined,
        manifest
      );
    }
    if (manifest.loginItem && loginItemName(key) === null)
      return refused(
        409,
        "BROKEN_DEFINITION",
        `${key} cannot be installed: its key cannot name a login item (${key}).`,
        undefined,
        manifest
      );
  }

  if (input.action === "verify") {
    if (!live || live.status !== "installed")
      return refused(
        409,
        "NOT_INSTALLED",
        `${key} is not installed on ${computer.name}.`
      );
    const jobId = await reconcileInstallation(live, { kind: "verify" });
    // A check also tries again what its locations still lack.
    const { ensureLocations } = await import("./locations.js");
    await ensureLocations(live);
    return { status: "approved", installationId: live.id, jobId };
  }
  if (input.action === "remove" && !live)
    return refused(
      409,
      "NOT_INSTALLED",
      `${key} is not installed on ${computer.name}.`
    );
  if (input.action !== "remove") {
    const refusal = computerRefusal(manifest, computer);
    if (refusal)
      return refused(
        409,
        "CANNOT_INSTALL",
        refusal.error,
        refusal.reason,
        manifest
      );
  }

  // An update moves the snapshot to the pod's CURRENT definition: what it
  // changes is said on the card, and approving checks it is still that one.
  const change =
    live && capability && input.action === "update" && !input.version
      ? definitionChange(live.manifest ?? {}, capability.manifest)
      : null;

  // The recipes that start running without asking once this is approved:
  // reads the computer's approved copy does not have as reads yet.
  const readBefore = new Set(readRecipeNamesOf(live?.manifest ?? {}));
  const newReads = readRecipeNamesOf(manifest).filter(
    (n) => !readBefore.has(n)
  );

  // Approved once for this pair at this definition: a repair asks nobody.
  if (
    live &&
    !input.filedByPod &&
    !requestNeedsApproval(
      live,
      { action: input.action, version: input.version, settings },
      capability?.manifest
    )
  ) {
    const jobId = await reconcileInstallation(live, {
      kind: repairKindFor(live),
    });
    // A repair also tries again what its locations still lack.
    const { ensureLocations } = await import("./locations.js");
    await ensureLocations(live);
    return { status: "approved", installationId: live.id, jobId };
  }

  // Adding it from the catalog lands it pod-wide (`addCatalogCapability`),
  // which only a pod admin may approve (the install rung, finding 15f4851e).
  // The approval also runs on this person's computer, which a pod admin
  // cannot act on, so a member's ask that needs the addition could never be
  // approved: say so instead of filing it (after every refusal about the
  // computer itself, which says more).
  if (addition && !(await isPodAdmin(input.userId)))
    return refused(
      403,
      "DENIED",
      `${key} is not on the pod yet, and adding it to the pod is a pod admin's to decide. Ask to install it from the Marketplace first, then ask again for your computer.`
    );

  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId: input.agentUserId ?? undefined,
    workspaceId: null,
    subjectType: "installation",
    action: "request",
    // Filed for the person even when the agent's key grant does not name
    // it: approval is the person's, and an agent always proposes
    // (reconciliation f75fbb48 §3.4.1, founder 2026-11-07; decision 168f34db
    // §2). The AI preset excludes installation.request, so without this an
    // agent's ask would be refused, never filed.
    proposeBeyondGrant: true,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    // An agent never installs by itself (decision c78d8bcf): its ask is a
    // proposal whatever rule or grant would widen it, so approving it runs
    // the executor and its fresh sign-in (`widensCredential`); a grant here
    // would apply it below with neither (ticket 370ee329).
    ...(input.agentUserId || input.filedByPod ? { forcePropose: true } : {}),
    ...(input.filedByPod ? { machineAuthor: input.filedByPod.author } : {}),
    // The pod's own sentence; a marketplace addition still says so.
    reasoning: input.filedByPod
      ? addition
        ? `${input.filedByPod.reasoning} ${reasoningFor(input, !!live, addition, change, newReads, extra)}`
        : input.filedByPod.reasoning +
          (input.action === "remove" ? "" : readsClause(newReads) + extra)
      : input.reasoning
        ? `${reasoningFor(input, !!live, addition, change, newReads, extra)} Why: ${input.reasoning}`
        : reasoningFor(input, !!live, addition, change, newReads, extra),
    data: {
      id: computer.id,
      computerId: computer.id,
      computerName: computer.name,
      capabilityKey: key,
      kind,
      action: input.action,
      ...(input.version ? { version: input.version } : {}),
      // The settings THIS ask changes (the keys it was given, as given) and
      // the installation's settings it was made against. Approving refuses
      // when the person changed one of those keys since, re-checks them
      // against the definition it applies, and applies only these keys over
      // the live settings, so a change the person made meanwhile to another
      // key is kept.
      ...(settings !== undefined
        ? {
            settingsAsked: input.settings ?? {},
            settingsBase: live?.settings ?? {},
          }
        : {}),
      // The definition the card showed: approving refuses another one.
      ...(change && capability
        ? {
            definition: {
              from: live?.capabilityVersion ?? null,
              to: capability.version,
              recipesAdded: change.recipesAdded,
              recipesRemoved: change.recipesRemoved,
              recipesNowRead: change.recipesNowRead,
            },
          }
        : {}),
      // Approving adds it from the catalog first (the executor re-reads the
      // catalog definition and checks the computer again).
      ...(addition ? { catalog: addition } : {}),
    },
  });
  if ("denied" in perm && perm.denied)
    return refused(403, "DENIED", perm.reason ?? "Not permitted");
  if ("proposalId" in perm && perm.proposalId)
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      ...(perm.reviewUrl ? { reviewUrl: perm.reviewUrl } : {}),
      message: proposedMessageFor(
        perm.proposalType,
        addition
          ? "Proposed: once the person approves it, the pod adds it from the marketplace and the computer installs it."
          : "Proposed: the computer acts on it once the person approves it."
      ),
    };

  // The person's own ask, applied. Adding from the catalog is done only by
  // approving an agent's proposal (the executor declares
  // `widensCredential`: an install may grant a secret or enrol an agent): a
  // person adds it from the Marketplace, which asks for that sign-in.
  if (!capability)
    return refused(
      409,
      "NOT_INSTALLABLE",
      `${key} is not on the pod yet: add it from the Marketplace first, then ask again.`
    );
  try {
    const out = await applyInstallationRequest({
      computer,
      capability,
      action: input.action,
      version: input.version ?? null,
      approverId: input.userId,
      ...(settings !== undefined ? { settings } : {}),
    });
    return {
      status: "approved",
      installationId: out.installation.id,
      jobId: out.jobId,
    };
  } catch (err) {
    if (err instanceof InstallationRequestError)
      return refused(409, err.code, "Nothing is installed to remove.");
    throw err;
  }
}

// ── The pod as the target ──────────────────────────────────────────────────

export type PodInstallAsk =
  | { status: "already_on_pod"; capabilityKey: string }
  | { status: "installed"; result: Record<string, unknown> }
  | { status: "proposed"; proposalId: string; reviewUrl: string }
  | Refused;

/**
 * Add a capability that runs on the pod, from Synap's catalog, through the
 * one marketplace door (an agent proposes `capability.install`). A
 * capability that runs only on a computer is refused with the computers
 * that can take it named by the caller.
 */
export async function requestPodInstall(input: {
  userId: string;
  agentUserId: string | null;
  capabilityKey: string;
}): Promise<PodInstallAsk> {
  const key = input.capabilityKey;
  const onPod = await loadInstallableCapability(key);
  if (onPod && !runsOnOf(onPod.manifest).includes("pod"))
    return refused(
      409,
      "CANNOT_INSTALL",
      `${key} runs on a computer, not on the pod: name one of the person's computers.`,
      "RUNS_ON_COMPUTER",
      onPod.manifest
    );
  if (await capabilityOnPod(key))
    return { status: "already_on_pod", capabilityKey: key };
  const catalog = await loadCatalogCapability(key);
  if (!catalog)
    return refused(
      404,
      "NOT_IN_CATALOG",
      `${key} is not in Synap's marketplace. Search it with market.search (synap_run_capability) and use the slug it returns.`
    );
  if (!catalog.runsOn.includes("pod"))
    return refused(
      409,
      "CANNOT_INSTALL",
      `${key} runs on a computer, not on the pod: name one of the person's computers.`,
      "RUNS_ON_COMPUTER",
      catalog.installable?.manifest
    );
  const { runMarketInstall } =
    await import("../capabilities/marketplace-install.js");
  return runMarketInstall({
    slug: key,
    kind: "capability",
    userId: input.userId,
    workspaceId: null,
    agentUserId: input.agentUserId,
  });
}

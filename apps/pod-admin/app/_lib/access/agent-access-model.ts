/**
 * The ONE way a person sets what an AI may do (founder, 19 Dec 2026: "one way
 * for all agents, base defaults, override by exception, no clicking every
 * box"), the pure half of `AgentAccessChooser`. Framework-free, so every rule
 * of the screen is tested without a browser.
 *
 * A choice is three things:
 *  - THE ROLE (founder, 22 Dec 2026): a built-in one or one of the pod's own.
 *    Full access is never offered to an AI. Normal is pre-selected on a first
 *    connect. The pod builds the grant (`access.change {kind: 'role'}`).
 *  - WHERE: every space, or the spaces chosen. A role that names its spaces
 *    keeps them.
 *  - HOW ITS WRITES LAND: a setting of its own (the agent's posture), which
 *    Read & suggest pre-sets to asking first.
 * Each is sent only when it changed.
 *
 * What always asks is not a choice: it is read from the pod's mode and its
 * floors (`alwaysAsks`), so the chooser can never promise less than the pod
 * enforces.
 */

import {
  AGENT_ACCESS_PRESETS,
  AI_PRESET_ALWAYS_ASKS,
  DEFAULT_AGENT_ACCESS_PRESET,
  agentAccessPreset,
  areaLevelsOfPermissions,
  isFullAccess,
  levelAbove,
  normalizeGrantPermissions,
  parsePlace,
  PlaceError,
  withoutAlwaysAsks,
  type AccessAreaId,
  type AgentAccessPresetId,
  type AreaLevel,
  type GrantRole,
  type Place,
} from "@synap-core/types/grants";
import type { PodGovernanceMode } from "@synap-core/types/governance-rules";
import { isBuiltInRole, type HeldRole } from "./roles";

/** A posture as the pod stores it (`applyAgentPosture`): none follows the pod's mode. */
export type PostureChoice = "ask-first" | "create-with-undo" | null;

/** One live scope of the key, as `synapAi.status` / `apiKeys.list` serve it. */
export interface LiveGrant {
  readonly permissions: readonly string[];
  readonly workspaceIds?: readonly string[] | null;
  readonly projectIds?: readonly string[] | null;
  readonly entityIds?: readonly string[] | null;
}

/** Where it may act: every space, or the spaces chosen (never none). */
export type AccessWhere =
  | { readonly kind: "all" }
  | { readonly kind: "spaces"; readonly ids: readonly string[] };

export const ALL_SPACES: AccessWhere = { kind: "all" };

/** The role a new AI starts on: the declared default, never the first listed. */
const DEFAULT_ROLE_ID = agentAccessPreset(DEFAULT_AGENT_ACCESS_PRESET).roleId;

/** The chooser's state: the role picked, how its writes land and where. */
export interface AccessDraft {
  /**
   * The role it has or will have. Null when what it holds is no role as it
   * stands (changed under Customise, or set by hand): Save keeps that until
   * a role is picked.
   */
  readonly role: string | null;
  readonly posture: PostureChoice;
  /** The person set how its writes land themself: a role pick keeps it. */
  readonly postureSet: boolean;
  readonly where: AccessWhere;
}

export type ChooserStart = AccessDraft & { readonly firstConnect: boolean };

/**
 * The roles an AI may be given: every built-in and custom one that gives
 * something, never one with Full access (founder, 19 Dec 2026; the pod
 * refuses it too).
 */
export function aiRoles(roles: readonly GrantRole[]): GrantRole[] {
  return roles.filter(
    (r) => r.grant.permissions.length > 0 && !isFullAccess(r.grant)
  );
}

/** The spaces a role names (they are kept, so Where is locked), or null. */
export function roleSpaces(role: GrantRole | undefined): string[] | null {
  const ids = role?.grant.workspaceIds;
  return ids && ids.length > 0 ? [...ids] : null;
}

/** The posture a role pre-sets (Read & suggest asks first); undefined = none. */
function presetPosture(roleId: string): PostureChoice | undefined {
  return (
    AGENT_ACCESS_PRESETS.find(
      (p) => p.roleId === roleId && p.id !== "ask-first"
    )?.posture ?? undefined
  );
}

/** Picking a role: it, and the posture it pre-sets if it pre-sets one. */
export function pickRole(
  draft: AccessDraft,
  start: ChooserStart,
  roleId: string
): AccessDraft {
  return {
    ...draft,
    role: roleId,
    posture:
      presetPosture(roleId) ??
      (draft.postureSet ? draft.posture : start.posture),
  };
}

/**
 * Where a live scope acts, read through THE reach parse (`parsePlace`, as a
 * key's: no space = every space), or null when the chooser cannot say it (a
 * project or record pin, or a reach that is no place).
 */
function whereOf(scope: LiveGrant): AccessWhere | null {
  if ((scope.entityIds?.length ?? 0) > 0) return null;
  let place: Place;
  try {
    place = parsePlace(scope, "key");
  } catch (e) {
    if (!(e instanceof PlaceError)) throw e;
    return null;
  }
  if (place.kind === "spaces") return { kind: "spaces", ids: [...place.ids] };
  if (place.kind === "unbounded") return ALL_SPACES;
  return null;
}

/**
 * Where the chooser starts. No live grant (a first connect): Normal in every
 * space, with the posture the person already chose for it, if any. Otherwise
 * the role the pod says it HOLDS (`grantRoles.holders`; never matched here),
 * none when it was changed since, and where it acts now.
 */
export function chooserStart(
  live: readonly LiveGrant[],
  posture: PostureChoice,
  held: HeldRole | undefined
): ChooserStart {
  if (live.length === 0)
    return {
      role: DEFAULT_ROLE_ID,
      posture,
      postureSet: false,
      where: ALL_SPACES,
      firstConnect: true,
    };
  const where = live.length === 1 ? whereOf(live[0]!) : null;
  return {
    role: held?.state === "holds" ? held.roleId : null,
    posture,
    postureSet: false,
    where: where ?? ALL_SPACES,
    firstConnect: false,
  };
}

function sameWhere(a: AccessWhere, b: AccessWhere): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "all" || b.kind === "all") return true;
  const x = new Set(a.ids);
  const y = new Set(b.ids);
  return x.size === y.size && [...x].every((id) => y.has(id));
}

/** What Save would change: the role (or its place), the posture or nothing. */
export interface ChooserChange {
  readonly role: boolean;
  readonly posture: boolean;
  readonly changed: boolean;
}

export function chooserChange(
  start: ChooserStart,
  draft: AccessDraft,
  picked: GrantRole | undefined
): ChooserChange {
  // A first connect saves even the pre-selected default: it HAS no grant.
  const role =
    picked !== undefined &&
    (start.firstConnect ||
      draft.role !== start.role ||
      (!roleSpaces(picked) && !sameWhere(start.where, draft.where)));
  const posture = (start.posture ?? null) !== (draft.posture ?? null);
  return { role, posture, changed: role || posture };
}

/** A role as `access.change {kind: 'role'}` takes it. */
export interface RoleWrite {
  readonly presetId?: string;
  readonly roleId?: string;
  readonly where?: string[];
}

export interface ChooserWrites {
  readonly role: RoleWrite | null;
  readonly posture: { readonly value: PostureChoice } | null;
}

/**
 * What Save sends, each part only when it changed: the role by its id (the
 * pod builds the grant; `where` only for a role that names no space) and the
 * posture.
 */
export function chooserWrites(
  start: ChooserStart,
  draft: AccessDraft,
  picked: GrantRole | undefined
): ChooserWrites {
  const change = chooserChange(start, draft, picked);
  return {
    role:
      change.role && picked
        ? {
            ...(isBuiltInRole(picked)
              ? { presetId: picked.id }
              : { roleId: picked.id }),
            ...(!roleSpaces(picked) && draft.where.kind === "spaces"
              ? { where: [...draft.where.ids] }
              : {}),
          }
        : null,
    posture: change.posture ? { value: draft.posture } : null,
  };
}

// ─── What always asks you ───────────────────────────────────────────────

/** The kinds of act an AI holds only to ask, as the chooser names them. */
export type AlwaysAskKind =
  "connect" | "sharing" | "members" | "personalities" | "credentials";

/**
 * Which kind an always-ask act is (`AI_PRESET_ALWAYS_ASKS`, keyed
 * `<subject>.<action>`): connecting the pod to an app or a service, sharing a
 * record or a kind, a membership, a personality (how an agent behaves,
 * decision 689e87e9), or a credential on a tool. Null for an act no kind
 * names: a test fails on it, so a new always-ask act gets its words before it
 * ships.
 */
export function alwaysAskKindOf(act: string): AlwaysAskKind | null {
  const subject = act.split(".")[0] ?? "";
  if (subject === "app" || subject === "channel") return "connect";
  if (subject === "share" || subject === "relation" || subject === "profile")
    return "sharing";
  if (subject.endsWith("_member")) return "members";
  if (subject === "personality") return "personalities";
  // Only its credentials: no other act on a tool always asks.
  if (act === "tool.bind_credential" || act === "tool.unbind_credential")
    return "credentials";
  return null;
}

/**
 * What asks the person in every mode, from the ONE source: the acts the AI
 * preset holds only so they ask (`AI_PRESET_ALWAYS_ASKS`, founder decision
 * 2: connect, share and member acts are a proposal the person approves,
 * pinned by the api tripwire `ai-preset.tripwire`), by kind, in the order
 * they come. Never "keys" (an AI is refused keys, it never asks) and never
 * deleting for good (a refusal until the purge-as-proposal verb lands).
 */
export const ALWAYS_ASKS: readonly AlwaysAskKind[] = [
  ...new Set(
    Object.keys(AI_PRESET_ALWAYS_ASKS).flatMap((act) => {
      const kind = alwaysAskKindOf(act);
      return kind ? [kind] : [];
    })
  ),
];
export type AlwaysAskId = AlwaysAskKind | "every-change" | "structure";

/**
 * What always asks you, then what this AI's own posture or the pod's
 * Careful mode adds.
 */
export function alwaysAsks(args: {
  posture: PostureChoice;
  /** The pod's mode; null while it is unread or failed (the floors still hold). */
  podMode: PodGovernanceMode | null;
}): AlwaysAskId[] {
  const out: AlwaysAskId[] = [...ALWAYS_ASKS];
  if (args.posture === "ask-first") out.push("every-change");
  else if (args.podMode === "careful") out.push("structure");
  return out;
}

// ─── The one sentence above Save ────────────────────────────────────────

/**
 * What Save will do, as ONE sentence's key and its slots (the component
 * words it): nothing; the role it will have and where; or, when only how its
 * writes land changed, that.
 */
export type ChooserSentence =
  | { readonly kind: "none" }
  | { readonly kind: "role"; readonly where: AccessWhere }
  | { readonly kind: "posture"; readonly posture: PostureChoice };

export function chooserSentence(
  start: ChooserStart,
  draft: AccessDraft,
  picked: GrantRole | undefined
): ChooserSentence {
  const change = chooserChange(start, draft, picked);
  if (!change.changed) return { kind: "none" };
  if (!change.role) return { kind: "posture", posture: draft.posture };
  const spaces = roleSpaces(picked);
  return {
    kind: "role",
    where: spaces ? { kind: "spaces", ids: spaces } : draft.where,
  };
}

/**
 * Where it acts, in words: "all spaces", the spaces by name, or counted when
 * a name cannot be read (never an id).
 */
export function whereWords(
  where: AccessWhere,
  words: {
    all: string;
    count: (n: number) => string;
    and: (items: string[]) => string;
  },
  spaceName: (id: string) => string | undefined
): string {
  if (where.kind === "all") return words.all;
  const names = where.ids.flatMap((id) => {
    const n = spaceName(id);
    return n ? [n] : [];
  });
  return names.length === where.ids.length
    ? words.and(names)
    : words.count(where.ids.length);
}

/**
 * The Where menu's next value from the keys it now has selected: picking
 * "All spaces" (or unpicking the last space) is every space; otherwise the
 * spaces picked. Never "no space": an empty list would widen to every space
 * at the store and narrow to none at the check (`GrantInputSchema`).
 */
export function whereOfSelection(
  before: AccessWhere,
  selected: readonly string[],
  allKey: string
): AccessWhere {
  const spaces = selected.filter((k) => k !== allKey);
  const pickedAll = selected.includes(allKey) && before.kind !== "all";
  if (pickedAll || spaces.length === 0) return ALL_SPACES;
  return { kind: "spaces", ids: spaces };
}

/**
 * The grant a one-tap connect gives (the Permissions banner's "Connect with
 * Normal"): the default role in every space, with its lineage, so the tap and
 * the chooser leave the same thing behind.
 */
export function defaultConnectGrants(): {
  permissions: string[];
  presetId: string;
}[] {
  return [
    {
      permissions: normalizeGrantPermissions(
        agentAccessPreset(DEFAULT_AGENT_ACCESS_PRESET).role.grant.permissions
      ),
      presetId: DEFAULT_ROLE_ID,
    },
  ];
}

// ─── The same presets on every other screen ─────────────────────────────
//
// Each screen offers ONLY the presets it can store (founder, 19 Dec 2026:
// one way for every AI): a device approval stores how each agent's writes
// land, not its grant; an access request's "Allow less" stores area levels,
// not a posture; an app stores a grant, never a posture. A preset a screen
// cannot store whole is not offered there, never offered and half-saved.

/** A key's or an agent's live keys, as `apiKeys.list` serves them. */
export interface ListedKey {
  readonly holderUserId: string;
  readonly isActive: boolean;
  readonly revokedAt?: string | Date | null;
  readonly expiresAt?: string | Date | null;
  readonly access?: string;
  readonly grants: readonly LiveGrant[];
}

/**
 * What an agent holds now, for the chooser: the live grants of its live keys
 * (`apiKeys.list`, which lists the keys of the agents acting for the
 * viewer). Null when the viewer's list holds no live key of it (another
 * member's agent, read by a pod admin; an agent not connected yet): the
 * chooser cannot start from what it has, so the screen keeps its area
 * editor rather than guess a first connect.
 */
export function agentLiveGrants(
  keys: readonly ListedKey[],
  agentUserId: string,
  now: number
): LiveGrant[] | null {
  const live = keys.filter(
    (k) =>
      k.holderUserId === agentUserId &&
      k.isActive &&
      !k.revokedAt &&
      (!k.expiresAt || new Date(k.expiresAt).getTime() > now)
  );
  if (live.length === 0) return null;
  return live.flatMap((k) => [...k.grants]);
}

/** Is this failure the pod saying it cannot set an AI by preset yet? */
export function isPresetRefusal(err: unknown): boolean {
  const e = err as { data?: { code?: string | null } | null } | null;
  return e?.data?.code === "BAD_REQUEST";
}

// Device approval: one preset per agent row, stored as its write mode.

/** A write mode as the device approval sends it. */
export type DeviceWriteMode = "pod-default" | "create-with-undo" | "ask-first";

/**
 * The presets a device approval can store for an agent: those whose grant
 * IS the grant the terminal asked for (`accessName`), since the approval
 * stores only how its writes land. A request for Normal's grant offers
 * Normal and Ask first; for Read & suggest's, Read & suggest; for any other
 * access, none (the row keeps its write-mode choice).
 */
export function devicePicks(
  accessRoleId: string | null | undefined
): AgentAccessPresetId[] {
  if (!accessRoleId) return [];
  return AGENT_ACCESS_PRESETS.filter((p) => p.roleId === accessRoleId).map(
    (p) => p.id
  );
}

/** The write mode a preset is stored as on a device approval. */
export function writeModeOfPick(pick: AgentAccessPresetId): DeviceWriteMode {
  return agentAccessPreset(pick).posture ?? "pod-default";
}

/** The preset among these that a write mode stands for, or null (custom). */
export function pickOfWriteMode(
  picks: readonly AgentAccessPresetId[],
  mode: DeviceWriteMode
): AgentAccessPresetId | null {
  const posture = mode === "pod-default" ? null : mode;
  return (
    picks.find((p) => (agentAccessPreset(p).posture ?? null) === posture) ??
    null
  );
}

/**
 * Read & suggest's grant as a key that is no agent's may hold it: without
 * the acts that always ask (`withoutAlwaysAsks`). They ask only because
 * governance floors an AGENT's write into a proposal; an app's or a person's
 * key would RUN them (#2225 review). Used where the holder may be no agent:
 * an app's consent, an access request's "Allow less".
 */
function readSuggestGrant(): readonly string[] {
  return withoutAlwaysAsks(
    agentAccessPreset("read-suggest").role.grant.permissions
  );
}

// "Allow less" on an access request: area levels, capped by what Allow gives.

/**
 * Read & suggest as area levels, never above what Allow would give: each
 * area at the lower of the two (an "Allow less" is never more).
 */
export function readSuggestLevels(
  allow: Readonly<Record<AccessAreaId, AreaLevel>>
): Record<AccessAreaId, AreaLevel> {
  const rs = areaLevelsOfPermissions([...readSuggestGrant()]);
  const out = {} as Record<AccessAreaId, AreaLevel>;
  for (const id of Object.keys(allow) as AccessAreaId[]) {
    const a = allow[id];
    const r = rs[id] ?? "none";
    out[id] = levelAbove(a, r) ? r : a;
  }
  return out;
}

/** Do two level maps say the same thing? */
export function sameLevels(
  a: Readonly<Partial<Record<AccessAreaId, AreaLevel>>>,
  b: Readonly<Partial<Record<AccessAreaId, AreaLevel>>>
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every(
    (k) => (a[k as AccessAreaId] ?? "none") === (b[k as AccessAreaId] ?? "none")
  );
}

/**
 * Where the pod says an AI acts (`access.forHolder`'s `where`), in the shape
 * `chooserStart` takes, for an agent whose keys this viewer's list does not
 * hold: its role is still given (the pod writes its keys, no list needed),
 * and Where starts on its spaces, never a wider guess. Its permissions are
 * not read from this: the role held is `grantRoles.holders`' answer.
 */
export function reachAsGrants(
  spaces: readonly { readonly id: string }[]
): LiveGrant[] {
  return [
    {
      permissions: [],
      workspaceIds: spaces.length > 0 ? spaces.map((s) => s.id) : null,
    },
  ];
}

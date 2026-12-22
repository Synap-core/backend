/**
 * The ONE way a person sets what an AI may do (founder, 19 Dec 2026: "one way
 * for all agents, base defaults, override by exception, no clicking every
 * box"), the pure half of `AgentAccessChooser`. Framework-free, so every rule
 * of the screen is tested without a browser.
 *
 * A choice is three things:
 *  - HOW MUCH: a preset (`AGENT_ACCESS_PRESETS`, `@synap-core/types/grants`):
 *    Normal (pre-selected, the declared AI default), Ask first, Read &
 *    suggest. Each is a built-in role's grant plus a posture. Full access is
 *    offered only for a person's own key, never for an AI.
 *  - WHERE: every space, or the spaces chosen.
 *  - HOW ITS WRITES LAND: the preset's posture, unless Customise set another.
 * Saved as the key's grant (the single limit of the AI, `apiKeys.setGrants`)
 * and the agent's posture (`agentUsers.setPosture`), each only when it
 * changed: nothing is sent that would not change anything.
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
  agentAccessPresetOf,
  areaLevelsOfPermissions,
  levelAbove,
  normalizeGrantPermissions,
  parsePlace,
  PlaceError,
  withoutAlwaysAsks,
  type AccessAreaId,
  type AgentAccessPresetId,
  type AreaLevel,
  type Place,
} from "@synap-core/types/grants";
import type { PodGovernanceMode } from "@synap-core/types/governance-rules";

/** Full access, offered for a person's own key only. */
export const FULL_ACCESS_PICK = "full-access" as const;

/** One choice of the "How much" radio. */
export type AccessPick = AgentAccessPresetId | typeof FULL_ACCESS_PICK;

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

/** The chooser's state: the permissions it gives, its posture and where. */
export interface AccessDraft {
  /** The grant's permissions (a preset's, or the key's own when custom). */
  readonly permissions: readonly string[];
  readonly posture: PostureChoice;
  readonly where: AccessWhere;
  /**
   * True when the key's live access is something no preset says (several
   * scopes, a project or record limit, a hand-picked list): Save would
   * replace it, so the chooser keeps it until a preset is picked.
   */
  readonly custom: boolean;
}

/** Who the chooser is for. */
export interface ChooserHolder {
  /** A person's own key (Full access may be offered); false for any AI. */
  readonly personKey: boolean;
}

/**
 * The presets offered, in the order a person meets them: the AI presets, and
 * Full access only for a person's own key (founder decision 1: never offered
 * to an AI on first connect, nor anywhere an AI's access is chosen).
 */
export function chooserPicks(holder: ChooserHolder): AccessPick[] {
  const picks: AccessPick[] = AGENT_ACCESS_PRESETS.map((p) => p.id);
  return holder.personKey ? [...picks, FULL_ACCESS_PICK] : picks;
}

/** The draft a pick gives, keeping where it acts. */
export function draftOfPick(pick: AccessPick, where: AccessWhere): AccessDraft {
  if (pick === FULL_ACCESS_PICK)
    return { permissions: ["*"], posture: null, where, custom: false };
  const preset = agentAccessPreset(pick);
  return {
    permissions: normalizeGrantPermissions(preset.role.grant.permissions),
    posture: preset.posture,
    where,
    custom: false,
  };
}

/**
 * Where a live scope acts, read through THE reach parse (`parsePlace`, as a
 * key's: no space = every space), or null when no preset can say it (a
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
 * Where the chooser starts. No live grant (a first connect): the declared AI
 * default, Normal, in every space: a declared default, never the first
 * listed (ui-composition §12), with the posture the person already chose
 * for it, if any (so an agent already set to ask first starts on Ask
 * first). Otherwise what it has now, read as a preset when one says exactly
 * that, else kept as custom.
 */
export function chooserStart(
  live: readonly LiveGrant[],
  posture: PostureChoice
): AccessDraft & { readonly firstConnect: boolean } {
  if (live.length === 0)
    return {
      ...draftOfPick(DEFAULT_AGENT_ACCESS_PRESET, ALL_SPACES),
      posture,
      firstConnect: true,
    };
  const where = live.length === 1 ? whereOf(live[0]!) : null;
  return {
    permissions: normalizeGrantPermissions(
      live.flatMap((g) => [...g.permissions])
    ),
    posture,
    where: where ?? ALL_SPACES,
    custom: where === null,
    firstConnect: false,
  };
}

/**
 * Which radio is on for a draft: the preset whose grant AND posture it
 * holds, Full access for `*`, else none (custom: it was set under
 * Customise, and the radio says so by having nothing on).
 */
export function pickOf(draft: AccessDraft): AccessPick | null {
  if (draft.custom) return null;
  if (draft.permissions.length === 1 && draft.permissions[0] === "*")
    return FULL_ACCESS_PICK;
  return agentAccessPresetOf(draft.permissions, draft.posture);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(normalizeGrantPermissions(a));
  const y = new Set(normalizeGrantPermissions(b));
  return x.size === y.size && [...x].every((p) => y.has(p));
}

function sameWhere(a: AccessWhere, b: AccessWhere): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "all" || b.kind === "all") return true;
  return sameSet(a.ids, b.ids);
}

/** What Save would change: the grant, the posture, both or nothing. */
export interface ChooserChange {
  readonly grant: boolean;
  readonly posture: boolean;
  readonly changed: boolean;
}

export function chooserChange(
  start: AccessDraft & { readonly firstConnect: boolean },
  draft: AccessDraft
): ChooserChange {
  // A first connect saves even the pre-selected default: it HAS no grant.
  const grant =
    start.firstConnect ||
    (!draft.custom &&
      (start.custom ||
        !sameSet(start.permissions, draft.permissions) ||
        !sameWhere(start.where, draft.where)));
  const posture = (start.posture ?? null) !== (draft.posture ?? null);
  return { grant, posture, changed: grant || posture };
}

/** What Save sends: the grant (when it changed) and the posture (when it changed). */
export interface ChooserWrites {
  readonly grants: { permissions: string[]; workspaceIds?: string[] }[] | null;
  readonly posture: { readonly value: PostureChoice } | null;
}

export function chooserWrites(
  start: AccessDraft & { readonly firstConnect: boolean },
  draft: AccessDraft
): ChooserWrites {
  const change = chooserChange(start, draft);
  return {
    grants: change.grant
      ? [
          {
            permissions: [...draft.permissions],
            ...(draft.where.kind === "spaces"
              ? { workspaceIds: [...draft.where.ids] }
              : {}),
          },
        ]
      : null,
    posture: change.posture ? { value: draft.posture } : null,
  };
}

// ─── What always asks you ───────────────────────────────────────────────

/** The kinds of act an AI holds only to ask, as the chooser names them. */
export type AlwaysAskKind = "connect" | "sharing" | "members" | "personalities";

/**
 * Which kind an always-ask act is (`AI_PRESET_ALWAYS_ASKS`, keyed
 * `<subject>.<action>`): connecting the pod to an app or a service, sharing a
 * record or a kind, a membership, or a personality (how an agent behaves,
 * decision 689e87e9). Null for an act no kind names: a test
 * fails on it, so a new always-ask act gets its words before it ships.
 */
export function alwaysAskKindOf(act: string): AlwaysAskKind | null {
  const subject = act.split(".")[0] ?? "";
  if (subject === "app" || subject === "channel") return "connect";
  if (subject === "share" || subject === "relation" || subject === "profile")
    return "sharing";
  if (subject.endsWith("_member")) return "members";
  if (subject === "personality") return "personalities";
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
 * words it): nothing; the end state as a preset ("Synap AI will have Normal
 * access in all spaces"); the access set under Customise; or, when only how
 * its writes land changed on a custom grant, that.
 */
export type ChooserSentence =
  | { readonly kind: "none" }
  | {
      readonly kind: "preset";
      readonly pick: AccessPick;
      readonly where: AccessWhere;
    }
  | { readonly kind: "custom"; readonly where: AccessWhere }
  | { readonly kind: "posture"; readonly posture: PostureChoice };

export function chooserSentence(
  start: AccessDraft & { readonly firstConnect: boolean },
  draft: AccessDraft
): ChooserSentence {
  const change = chooserChange(start, draft);
  if (!change.changed) return { kind: "none" };
  const pick = pickOf(draft);
  if (pick) return { kind: "preset", pick, where: draft.where };
  if (!change.grant) return { kind: "posture", posture: draft.posture };
  return { kind: "custom", where: draft.where };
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
 * Normal"): the declared AI default in every space, the same draft the
 * chooser pre-selects, so the tap and the chooser can never differ.
 */
export function defaultConnectGrants(): {
  permissions: string[];
  workspaceIds?: string[];
}[] {
  const start = chooserStart([], null);
  return chooserWrites(start, start).grants!;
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

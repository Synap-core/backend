/**
 * Roles as pod admin draws them — the pure half (Permissions, founder 10–11
 * Dec 2026, variant A: roles first). A role is the shared `GrantRole`
 * (`@synap-core/types/grants`): the built-in ones are `GRANT_PRESETS`, a
 * custom one is stored (`grantRoles.*`). Every rule about what a role allows
 * is the shared model's (`areaLevelsOfPermissions`, `memberRolePermissions`);
 * this file only names
 * and orders them for the console, and says who holds each one where
 * today's data proves it.
 *
 * Who holds a role: the pod's own answer, `grantRoles.holders` (pod-wide
 * roles, lane W5b): per role, the agents, computers, apps and people's keys
 * whose live grant came from it, each by lineage ("made from": a custom
 * role, or a built-in one since 0561) or, for a grant that records none, by
 * equal permissions with a built-in role ("same access as"), and HOW it
 * holds it now (T2: holds, customised, narrowed under its computer). Each
 * holder opens its own page. `roleOfAgent` / `heldRoles` read the same
 * answer for one agent (its role chip): the console never matches
 * permissions itself, so it cannot drift from the pod.
 * People are listed under their pod role (`access.list`'s `role`); roles in a
 * space are a separate system, shown read-only with what each allows.
 */

import {
  ACCESS_AREAS,
  AI_READ_PROPOSE_ROLE_ID,
  AI_READ_SUGGEST_ROLE_ID,
  GRANT_PRESETS,
  MEMBER_ROLES,
  areaLevelsOfPermissions,
  levelAbove,
  memberRolePermissions,
  parsePlace,
  PlaceError,
  type AccessAreaId,
  type AreaLevel,
  type GrantRole,
  type Place,
  type PlaceScopeLike,
} from "@synap-core/types/grants";
import type { ActionRunMode } from "@synap-core/types/governance-rules";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import {
  resolveMemberRoleLabel,
  resolvePlaceLabel,
} from "@synap-core/types/vocabulary";
import { navHref } from "../../../lib/console-nav";
import { approvalMode } from "../../../lib/governance-rules/approvals-model";
import type { en } from "./roles-copy";

export type RolesT = TFunction<typeof en>;

/** The role every new agent starts with, called Normal (Standard until 19 Dec 2026). */
export const STANDARD_ROLE_ID = AI_READ_PROPOSE_ROLE_ID;

/** The built-in roles, in the order a person meets them: Normal first. */
const BUILT_IN_ORDER: readonly string[] = [
  STANDARD_ROLE_ID,
  AI_READ_SUGGEST_ROLE_ID,
  "read-only-site",
  "full-access",
];

export function builtInRoles(): GrantRole[] {
  return [...GRANT_PRESETS].sort(
    (a, b) => rank(BUILT_IN_ORDER, a.id) - rank(BUILT_IN_ORDER, b.id)
  );
}

function rank(order: readonly string[], id: string): number {
  const i = order.indexOf(id);
  return i === -1 ? order.length : i;
}

/** Is it one of the pod's built-in roles (fixed: duplicated, never edited)? */
export function isBuiltInRole(role: Pick<GrantRole, "id" | "stored">): boolean {
  return !role.stored && GRANT_PRESETS.some((p) => p.id === role.id);
}

const PRESET_WORDS = new Set(BUILT_IN_ORDER);

/** A role's name: a built-in one's product word, a custom one's as written. */
export function roleName(
  t: RolesT,
  role: Pick<GrantRole, "id" | "name" | "stored">
): string {
  if (!role.stored && PRESET_WORDS.has(role.id))
    return t(`role.preset.${role.id as PresetId}.name`);
  return role.name;
}

type PresetId =
  | "agent-read-propose"
  | "agent-read-suggest"
  | "read-only-site"
  | "full-access";

/** What a role allows, area by area (None · See · Change · Full). */
export function roleLevels(
  role: Pick<GrantRole, "grant">
): Record<AccessAreaId, AreaLevel> {
  return areaLevelsOfPermissions(role.grant.permissions);
}

/**
 * One line of what a role allows, readable at a glance: a built-in role's
 * own words, a custom role's description, else its levels in words
 * ("Changes Records and Content · Sees Activity").
 */
export function roleLine(
  t: RolesT,
  role: Pick<GrantRole, "id" | "description" | "grant" | "stored">,
  words: {
    area: (id: AccessAreaId) => string;
    and: (items: string[]) => string;
  }
): string {
  if (!role.stored && PRESET_WORDS.has(role.id))
    return t(`role.preset.${role.id as PresetId}.line`);
  const own = role.description?.trim();
  if (own) return own;
  return levelsSummary(t, roleLevels(role), words);
}

/** Levels in words, highest first; areas at None are left out. */
export function levelsSummary(
  t: RolesT,
  levels: Readonly<Record<AccessAreaId, AreaLevel>>,
  words: {
    area: (id: AccessAreaId) => string;
    and: (items: string[]) => string;
  }
): string {
  const at = (level: AreaLevel) =>
    ACCESS_AREAS.filter((a) => levels[a.id] === level).map((a) =>
      words.area(a.id)
    );
  if (ACCESS_AREAS.every((a) => levels[a.id] === "full"))
    return t("role.summary.everything");
  const parts: string[] = [];
  const full = at("full");
  const change = at("change");
  const see = at("see");
  if (full.length)
    parts.push(t("role.summary.full", { areas: words.and(full) }));
  if (change.length)
    parts.push(t("role.summary.change", { areas: words.and(change) }));
  if (see.length) parts.push(t("role.summary.see", { areas: words.and(see) }));
  if (parts.length === 0) return t("role.summary.nothing");
  return parts.reduce((head, tail) => t("role.summary.join", { head, tail }));
}

/**
 * Where a role applies, in words, read through the ONE grant-reach parse
 * (`parsePlace`; a role is given to agents and keys, so its holder reads
 * "no space" as unbounded): "Everywhere", its spaces by name ("Brand"),
 * counted when a name cannot be read (never an id), or its projects
 * counted. `chip` only when it is limited ("Brand only": mark the
 * exception), else null.
 */
export function roleWhere(
  t: RolesT,
  and: (items: string[]) => string,
  grant: PlaceScopeLike,
  spaceName: (id: string) => string | undefined
): { words: string; chip: string | null } {
  let place: Place;
  try {
    place = parsePlace(grant, "key");
  } catch (e) {
    // A stored reach that is no place (an empty list): it reaches nowhere.
    if (!(e instanceof PlaceError)) throw e;
    const words = t("role.where.count", { n: 0 });
    return { words, chip: words };
  }
  if (place.kind === "pod" || place.kind === "unbounded")
    return { words: t("role.where.everywhere"), chip: null };
  if (place.kind === "podPlace")
    return { words: resolvePlaceLabel(place), chip: null };
  const words =
    place.kind === "projects"
      ? t("role.where.projects", { n: place.ids.length })
      : (() => {
          const names = place.ids.flatMap((id) => {
            const name = spaceName(id);
            return name ? [name] : [];
          });
          return names.length === place.ids.length
            ? and(names)
            : t("role.where.count", { n: place.ids.length });
        })();
  return { words, chip: t("role.where.only", { spaces: words }) };
}

/**
 * Whether a role changes anything (Change or Full in some area). One that
 * only sees has no writes, so its page says nothing about how writes ask.
 */
export function roleChangesAnything(
  levels: Readonly<Record<AccessAreaId, AreaLevel>>
): boolean {
  return ACCESS_AREAS.some(
    (a) => levels[a.id] === "change" || levels[a.id] === "full"
  );
}

/**
 * What a role never DOES, from its levels: deleting and approving where it
 * changes or sees but is not Full (Full is the level that deletes and
 * approves). Behaviours only: an area it does not reach is already its None
 * row in "What it allows", so it is never repeated here.
 */
export function roleNever(
  t: RolesT,
  levels: Readonly<Record<AccessAreaId, AreaLevel>>,
  words: {
    area: (id: AccessAreaId) => string;
    and: (items: string[]) => string;
  }
): string[] {
  const reached = ACCESS_AREAS.filter((a) => levels[a.id] !== "none");
  const belowFull = reached.filter((a) => levelAbove("full", levels[a.id]));
  const out: string[] = [];
  if (belowFull.length > 0)
    out.push(
      belowFull.length === reached.length
        ? t("role.never.deleteApprove")
        : t("role.never.deleteApproveIn", {
            areas: words.and(belowFull.map((a) => words.area(a.id))),
          })
    );
  return out;
}

/**
 * How a holder holds its role now, as the pod derives it: `holds` (equal to
 * the role), `customised` (changed since it was given), `narrowed` (cut down
 * under its computer's limit).
 */
export type RoleHoldState = "holds" | "customised" | "narrowed";

/** One holder of a role, as `grantRoles.holders` returns it. */
export interface RoleHolderLike {
  readonly kind: "agent" | "computer" | "app" | "key";
  readonly id: string;
  readonly name: string | null;
  /** `lineage`: given from the role; `value`: the same access as it. */
  readonly match: "lineage" | "value";
  readonly state: RoleHoldState;
}

/** One role's holders, as `grantRoles.holders` returns them. */
export interface RoleHoldersLike<H extends RoleHolderLike = RoleHolderLike> {
  readonly roleId: string;
  /** `lineage`: every holder was given from the role; `value`: one has the same access as it. */
  readonly match: "lineage" | "value";
  readonly holders: readonly H[];
}

/** The role one holder holds, as the pod derives it. */
export interface HeldRole {
  readonly roleId: string;
  /** `lineage`: given from the role; `value`: the same access as it ("Same access as"). */
  readonly match: "lineage" | "value";
  readonly state: RoleHoldState;
}

/**
 * Each holder's role, by `<kind>:<id>`, read from `grantRoles.holders`: the
 * ONE derivation, the pod's (lineage first, then equal access with a
 * built-in one, else none), with how the holder holds it. The console never
 * matches permissions itself. A holder the read lists under two roles keeps
 * the first (the read lists built-in roles first).
 */
export function heldRoles(
  roles: readonly RoleHoldersLike[]
): Map<string, HeldRole> {
  const out = new Map<string, HeldRole>();
  for (const r of roles)
    for (const h of r.holders) {
      const key = `${h.kind}:${h.id}`;
      if (!out.has(key))
        out.set(key, { roleId: r.roleId, match: h.match, state: h.state });
    }
  return out;
}

/** An agent's role from the pod's holders read; undefined = none (custom). */
export function roleOfAgent(
  roles: readonly RoleHoldersLike[],
  agentId: string
): HeldRole | undefined {
  return heldRoles(roles).get(`agent:${agentId}`);
}

/**
 * What a holder's role chip says: the role's name ("Normal"), with how it
 * holds it when it no longer equals it ("Normal · customised", "Normal ·
 * narrowed"): a role it was given keeps its name, never "Custom". A
 * built-in role held by value (a grant with no lineage) is simply holding
 * it: its name. A custom role held only by the same access says "Same access
 * as <role>" (never named as if it were made from it).
 */
export function heldRoleLabel(
  t: RolesT,
  held: HeldRole,
  role: Pick<GrantRole, "id" | "name" | "stored">
): string {
  const name = roleName(t, role);
  if (held.match === "value" && !isBuiltInRole(role))
    return t("role.holders.sameAccess", { role: name });
  if (held.state === "customised")
    return t("role.held.customised", { role: name });
  if (held.state === "narrowed") return t("role.held.narrowed", { role: name });
  return name;
}

/** The holders read, by role id; a role the read does not name holds none. */
export function holdersByRole<H extends RoleHolderLike>(
  roles: readonly RoleHoldersLike<H>[]
): Map<string, RoleHoldersLike<H>> {
  return new Map(roles.map((r) => [r.roleId, r]));
}

const HOLDER_KIND_ORDER: readonly RoleHolderLike["kind"][] = [
  "agent",
  "computer",
  "app",
  "key",
];

/** "3 agents · 1 key": how many of each kind, in one order; "" for none. */
export function holdersCountLabel(
  t: RolesT,
  holders: readonly Pick<RoleHolderLike, "kind">[]
): string {
  const parts = HOLDER_KIND_ORDER.flatMap((kind) => {
    const n = holders.filter((h) => h.kind === kind).length;
    return n > 0 ? [t(`role.holders.kind.${kind}`, { n })] : [];
  });
  if (parts.length === 0) return "";
  return parts.reduce((head, tail) => t("role.holders.join", { head, tail }));
}

/** A role's own page. */
export function roleHref(id: string): string {
  return `${navHref("permRoles")}/${encodeURIComponent(id)}`;
}

/** Built-in roles first (Standard leading), then custom ones by name. */
export function orderedRoles(stored: readonly GrantRole[]): GrantRole[] {
  return [
    ...builtInRoles(),
    ...[...stored].sort((a, b) => a.name.localeCompare(b.name)),
  ];
}

/**
 * The name a new role takes: "New role", else "New role 2", 3… — the first
 * one no role already has (names are compared as written).
 */
export function nextRoleName(t: RolesT, taken: readonly string[]): string {
  const names = new Set(taken.map((n) => n.trim()));
  const first = t("role.newName");
  if (!names.has(first)) return first;
  for (let n = 2; ; n++) {
    const next = t("role.newNameN", { n });
    if (!names.has(next)) return next;
  }
}

// ─── People's roles (a separate system, read-only) ──────────────────────

/**
 * A person's role over the whole pod, as `access.list` names it (`role
 * {source:'pod'}`); a role in one space is another thing.
 */
export const POD_ROLES = ["owner", "admin", "member"] as const;
export type PodRole = (typeof POD_ROLES)[number];

/**
 * What a pod role allows: the owner and admins hold everything; a member's
 * access comes from their spaces, so there is no one set of levels (null).
 */
export function podRoleLevels(
  role: string
): Record<AccessAreaId, AreaLevel> | null {
  return role === "owner" || role === "admin"
    ? areaLevelsOfPermissions(["*"])
    : null;
}

/** A pod role's word: Owner and Admin are the vocabulary's. */
export function podRoleName(t: RolesT, role: string, locale?: Locale): string {
  return role === "member"
    ? t("role.pod.member.name")
    : resolveMemberRoleLabel(role, locale);
}

/** The slice of an `access.list` member row this file reads. */
export interface PodRoleHolderLike {
  readonly id: string;
  readonly name: string;
  readonly role: { readonly source: string; readonly role?: string } | null;
}

/** Each pod role with who holds it, highest first. */
export function podRoleViews<H extends PodRoleHolderLike>(
  holders: readonly H[]
) {
  return POD_ROLES.map((role) => ({
    role,
    levels: podRoleLevels(role),
    holders: holders.filter(
      (h) => h.role?.source === "pod" && h.role.role === role
    ),
  }));
}

/** What each role in a space allows, highest first. */
export function spaceRoleViews() {
  return MEMBER_ROLES.map((role) => ({
    role,
    levels: areaLevelsOfPermissions(memberRolePermissions(role)),
  }));
}

// ─── Exceptions, counted ─────────────────────────────────────────────────

/**
 * How many exceptions of each kind (Never · Asks first · Goes ahead), each
 * row read as a run mode by the one rule the list draws with (`approvalMode`).
 */
export function exceptionCounts(
  rules: readonly { readonly verdict: string }[]
): Record<ActionRunMode, number> {
  const out: Record<ActionRunMode, number> = { never: 0, ask: 0, auto: 0 };
  for (const r of rules) out[approvalMode(r.verdict)]++;
  return out;
}

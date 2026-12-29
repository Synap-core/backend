/**
 * "Who can do what" — the pure half of the global Access page (Access in pod
 * admin P4, design 8a6437cb §4, variant 4A). Every rule about access is the
 * shared model (`@synap-core/types/grants`: `accessMatrix`, `whoCan`,
 * `accessLevelMark`) read from `access.list`; this file only shapes it for
 * the console: the grid's rows (groups that fold, hosted agents under their
 * computer), each cell's mark and words, the Type and Space chips' values,
 * the doors, and the Who can… question read from the address. A space
 * chosen keeps the holders whose access reaches it, each cell at its level
 * there (`withinSpace`).
 */

import type { ReactNode } from "react";
import {
  ACCESS_AREAS,
  MATRIX_HOLDER_ORDER,
  accessLevelMark,
  accessMatrix,
  areaLevelLabel,
  MEMBER_ROLES,
  whoCan,
  withinSpace,
  type AccessAreaId,
  type AccessLevelMark,
  type AccessMatrixCell,
  type AccessMatrixHolder,
  type AreaLevel,
  type GrantRole,
  type HolderKind,
  type WhoCanQuery,
  type WhoCanRow,
} from "@synap-core/types/grants";
import {
  resolveMemberRoleLabel,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import {
  agentHref,
  computerHref,
  navHref,
  personHref,
} from "../../../../lib/console-nav";
import {
  podRoleLevels,
  podRoleName,
  spaceRoleViews,
  roleHref,
  roleLevels,
  roleName,
  type RoleHoldState,
  type RolesT,
} from "../../../_lib/access/roles";
import { appHref } from "../../applications/_lib/app-inventory";
import type { en } from "./copy";

export type WhoCanT = TFunction<typeof en>;

/** The page's two views (`?view=`): the grid, and Who can… */
export type AccessPageView = "grid" | "who";
export const ACCESS_VIEWS: readonly AccessPageView[] = ["grid", "who"];
export const VIEW_PARAM = "view";
export const TYPE_PARAM = "type";
export const LEVEL_PARAM = "level";
export const ASK_PARAM = "ask";
export const SPACE_PARAM = "space";
export const GROUP_PARAM = "group";

/** How the grid's rows are grouped (`?group=role`; Type is the default). */
export type GroupBy = "type" | "role";

export function groupByOf(raw: string | null): GroupBy {
  return raw === "role" ? "role" : "type";
}

/** Groups that open folded (design 4A: Keys and Members start folded). */
export const FOLDED_AT_START: readonly HolderKind[] = ["key", "member"];

/**
 * A holder's type, in the Type chip's words. People and Connected apps are the
 * vocabulary's nouns (founder, 22 Dec 2026), the rest the page's catalog.
 */
export function kindWord(
  t: WhoCanT,
  kind: HolderKind,
  locale: Locale = "en"
): string {
  if (kind === "member") return resolveObjectNounPlural("person", locale);
  if (kind === "app") return resolveObjectNounPlural("application", locale);
  return t(`kind.${kind}`);
}

/** The type in the address, or null (All). */
export function typeOf(raw: string | null): HolderKind | null {
  return MATRIX_HOLDER_ORDER.find((k) => k === raw) ?? null;
}

/**
 * The Type chip's values: only the types the pod has, each counted among
 * `counted` (the holders the Space chip leaves; default all of them).
 */
export function typeOptions(
  t: WhoCanT,
  holders: readonly AccessMatrixHolder[],
  counted: readonly AccessMatrixHolder[] = holders,
  locale?: Locale
): { id: HolderKind; label: string; count: number }[] {
  return MATRIX_HOLDER_ORDER.filter((kind) =>
    holders.some((h) => h.kind === kind)
  ).map((kind) => ({
    id: kind,
    label: kindWord(t, kind, locale),
    count: counted.filter((h) => h.kind === kind).length,
  }));
}

/** The space in the address, or null (every space; an unknown id too). */
export function spaceOf(
  raw: string | null,
  spaces: readonly { readonly id: string }[]
): string | null {
  return spaces.find((s) => s.id === raw)?.id ?? null;
}

/**
 * The Space chip's values: every space of the pod (names are content, as
 * written), by name, each counted by the holders whose access reaches it
 * ("in every space" reaches each one).
 */
export function spaceOptions(
  spaces: readonly { readonly id: string; readonly name: string }[],
  holders: readonly AccessMatrixHolder[]
): { id: string; label: string; count: number }[] {
  return [...spaces]
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((s) => ({
      id: s.id,
      label: s.name,
      count: withinSpace(holders, s.id).length,
    }));
}

/**
 * The holders a type shows. All: every holder, a device whose computer is
 * listed folded into that computer (the same machine, read once). A type:
 * every holder of it, and a hosted agent keeps its row under no computer.
 * A space: only those whose access reaches it, at their level there.
 */
export function shownHolders<H extends AccessMatrixHolder>(
  holders: readonly H[],
  type: HolderKind | null,
  spaceId: string | null = null
): H[] {
  return withinSpace(ofType(holders, type), spaceId);
}

function ofType<H extends AccessMatrixHolder>(
  holders: readonly H[],
  type: HolderKind | null
): H[] {
  if (type) return holders.filter((h) => h.kind === type);
  const computers = new Set(
    holders.filter((h) => h.kind === "computer").map((h) => h.id)
  );
  return holders.filter(
    (h) => !(h.kind === "device" && h.computerId && computers.has(h.computerId))
  );
}

/** Where a holder's own page is (everything named is a door); null = none. */
export function holderHref(h: {
  kind: HolderKind;
  id: string;
  computerId?: string | null;
}): string | null {
  switch (h.kind) {
    case "agent":
      return agentHref(h.id);
    case "computer":
      return computerHref(h.id);
    case "device":
      return h.computerId ? computerHref(h.computerId) : null;
    case "key":
      return navHref("keys", { focus: h.id });
    case "app":
      return appHref("key", h.id);
    case "member":
      return personHref(h.id);
  }
}

// ─── The grid ────────────────────────────────────────────────────────────

export interface AccessGridRow {
  readonly key: string;
  readonly isGroup: boolean;
  readonly expanded?: boolean;
  /** 1 = a group, 2 = a holder or a role, 3 = an agent under its computer. */
  readonly level: 1 | 2 | 3;
  /** The holder's type; null on a role's row. */
  readonly kind: HolderKind | null;
  /** The group's words, or the holder's name (content, as written). */
  readonly label: string;
  /** Groups: how many holders it holds. */
  readonly count: number;
  readonly holder: AccessMatrixHolder | null;
  readonly cells: Readonly<Record<AccessAreaId, AccessMatrixCell>> | null;
  /** A role's row: what the role allows, drawn in its cells, and its door. */
  readonly role?: RoleLine | null;
  /** A section's note, drawn whole in place of a name (a row of its own). */
  readonly note?: ReactNode;
  /**
   * A holder that moved from its role: how, and the areas whose cell differs
   * from the role's (empty = the difference is where it applies).
   */
  readonly differs?: {
    readonly state: Exclude<RoleHoldState, "holds">;
    readonly areas: readonly AccessAreaId[];
  } | null;
}

export interface RoleLine {
  /** Null = the role's levels are not one set (or could not be read). */
  readonly levels: Readonly<Record<AccessAreaId, AreaLevel>> | null;
  /** The role's page, or People for a person's role; null = none. */
  readonly href: string | null;
  readonly line?: string;
  readonly tag?: string | null;
}

export const groupKey = (kind: HolderKind) => `group:${kind}`;

/**
 * The visible rows: one group per type the holders have (an empty type is
 * absent), each followed, when open, by its holders, a computer's hosted
 * agents under it.
 */
export function gridRows(
  t: WhoCanT,
  holders: readonly AccessMatrixHolder[],
  folded: ReadonlySet<HolderKind>,
  locale?: Locale
): AccessGridRow[] {
  const rows: AccessGridRow[] = [];
  for (const g of accessMatrix(holders).groups) {
    const open = !folded.has(g.kind);
    rows.push({
      key: groupKey(g.kind),
      isGroup: true,
      expanded: open,
      level: 1,
      kind: g.kind,
      label: kindWord(t, g.kind, locale),
      count: g.count,
      holder: null,
      cells: null,
    });
    if (!open) continue;
    for (const r of g.rows)
      rows.push({
        key: `${r.holder.kind}:${r.holder.id}`,
        isGroup: false,
        level: r.depth === 1 ? 3 : 2,
        kind: r.holder.kind,
        label: r.holder.name,
        count: 0,
        holder: r.holder,
        cells: r.cells,
      });
  }
  return rows;
}

export function toggleFolded<K>(folded: ReadonlySet<K>, key: K): Set<K> {
  const next = new Set(folded);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

// ─── Grouped by role ─────────────────────────────────────────────────────

/** The role `access.list` names beside a holder (never derived here). */
export type HolderRole =
  | {
      readonly source: "grant";
      readonly id: string;
      readonly name: string;
      readonly state: RoleHoldState;
    }
  | { readonly source: "pod"; readonly role: string }
  | { readonly source: "space"; readonly role: string };

export type RoledHolder = AccessMatrixHolder & {
  readonly role?: HolderRole | null;
};

export interface RoleGroup<
  H extends RoledHolder = RoledHolder,
> extends RoleLine {
  readonly key: string;
  readonly label: string;
  readonly holders: readonly H[];
}

const NO_ROLE_KEY = "role:none";

/** A person's role, highest first (the pod's own, then a space's). */
const PEOPLE_ORDER: readonly string[] = [
  "pod:owner",
  "pod:admin",
  ...MEMBER_ROLES.map((r) => `space:${r}`),
  "pod:member",
];

function personRoleLevels(role: {
  source: "pod" | "space";
  role: string;
}): Record<AccessAreaId, AreaLevel> | null {
  if (role.source === "pod") return podRoleLevels(role.role);
  return spaceRoleViews().find((v) => v.role === role.role)?.levels ?? null;
}

function personRoleWord(
  t: WhoCanT,
  tr: RolesT,
  role: { source: "pod" | "space"; role: string },
  spaceChosen: boolean,
  locale?: Locale
): string {
  if (role.source === "space") return resolveMemberRoleLabel(role.role, locale);
  const word = podRoleName(tr, role.role, locale);
  // With a space chosen, "Owner" alone would read as the space's owner.
  return spaceChosen && role.role !== "member"
    ? t("role.ofPod", { role: word })
    : word;
}

/**
 * The holders under the role each one holds: grant roles first (in `roles`'
 * order: built-in, then custom), then people's roles, then "No role". Only
 * roles someone here holds.
 */
export function roleGroups<H extends RoledHolder>(
  t: WhoCanT,
  tr: RolesT,
  holders: readonly H[],
  roles: readonly GrantRole[],
  opts: { readonly spaceChosen: boolean; readonly locale?: Locale }
): RoleGroup<H>[] {
  const groups = new Map<string, RoleGroup<H> & { holders: H[] }>();
  const rank = new Map<string, number>();
  for (const h of holders) {
    const role = h.role ?? null;
    const key = !role
      ? NO_ROLE_KEY
      : role.source === "grant"
        ? `role:grant:${role.id}`
        : `role:${role.source}:${role.role}`;
    let group = groups.get(key);
    if (!group) {
      if (!role) {
        group = {
          key,
          label: t("role.none"),
          levels: null,
          href: null,
          holders: [],
        };
        rank.set(key, 3);
      } else if (role.source === "grant") {
        const at = roles.findIndex((r) => r.id === role.id);
        const def = at === -1 ? null : roles[at]!;
        group = {
          key,
          label: def ? roleName(tr, def) : role.name,
          levels: def ? roleLevels(def) : null,
          href: def ? roleHref(def.id) : null,
          holders: [],
        };
        rank.set(key, def ? at / (roles.length + 1) : 1);
      } else {
        group = {
          key,
          label: personRoleWord(t, tr, role, opts.spaceChosen, opts.locale),
          levels: personRoleLevels(role),
          href: navHref("members"),
          holders: [],
        };
        const at = PEOPLE_ORDER.indexOf(`${role.source}:${role.role}`);
        rank.set(key, 2 + (at === -1 ? 0.99 : at / 100));
      }
      groups.set(key, group);
    }
    group.holders.push(h);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        rank.get(a.key)! - rank.get(b.key)! || a.label.localeCompare(b.label)
    )
    .map((g) => ({
      ...g,
      holders: g.holders.sort(
        (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
      ),
    }));
}

function differsFrom(
  h: RoledHolder,
  cells: Record<AccessAreaId, AccessMatrixCell>,
  levels: RoleLine["levels"]
): AccessGridRow["differs"] {
  if (h.role?.source !== "grant" || h.role.state === "holds") return null;
  return {
    state: h.role.state,
    areas: levels
      ? ACCESS_AREAS.map((a) => a.id).filter((id) => {
          const cell = cells[id];
          return !cell.unread && cell.level !== levels[id];
        })
      : [],
  };
}

/** Role mode's rows: a role's row carrying its levels, its holders under it. */
export function roleRows(
  groups: readonly RoleGroup[],
  folded: ReadonlySet<string>
): AccessGridRow[] {
  const rows: AccessGridRow[] = [];
  for (const g of groups) {
    const open = !folded.has(g.key);
    rows.push({
      key: g.key,
      isGroup: true,
      expanded: open,
      level: 1,
      kind: null,
      label: g.label,
      count: g.holders.length,
      holder: null,
      cells: null,
      role: { levels: g.levels, href: g.href },
    });
    if (!open) continue;
    // The shared matrix's cells (an unread area stays unread).
    const cellsOf = new Map(
      accessMatrix(g.holders)
        .groups.flatMap((k) => k.rows)
        .map((r) => [r.holder, r.cells] as const)
    );
    for (const h of g.holders) {
      const cells = cellsOf.get(h)!;
      rows.push({
        key: `${h.kind}:${h.id}`,
        isGroup: false,
        level: 2,
        kind: h.kind,
        label: h.name,
        count: 0,
        holder: h,
        cells,
        differs: differsFrom(h, cells, g.levels),
      });
    }
  }
  return rows;
}

/** A section of the Roles page: its roles, one row each. */
export interface RoleSection {
  readonly key: string;
  readonly label: string;
  /**
   * What the section says in place of, or after, its roles (a read that is
   * loading or failed, an invitation): drawn under ITS head, never apart.
   */
  readonly note?: ReactNode;
  readonly roles: readonly (RoleLine & {
    readonly key: string;
    readonly name: string;
  })[];
}

/** The Roles page's rows: the same grid, role rows only, under its sections. */
export function roleOnlyRows(
  sections: readonly RoleSection[],
  folded: ReadonlySet<string>
): AccessGridRow[] {
  return sections.flatMap((s): AccessGridRow[] => {
    if (s.roles.length === 0 && !s.note) return [];
    const open = !folded.has(s.key);
    const head: AccessGridRow = {
      key: s.key,
      isGroup: true,
      expanded: open,
      level: 1,
      kind: null,
      label: s.label,
      count: s.roles.length,
      holder: null,
      cells: null,
    };
    return [
      head,
      ...(open ? s.roles : []).map(({ key, name, ...role }): AccessGridRow => ({
        key,
        isGroup: false,
        level: 2,
        kind: null,
        label: name,
        count: 0,
        holder: null,
        cells: null,
        role,
      })),
      ...(open && s.note
        ? [
            {
              key: `${s.key}:note`,
              isGroup: false,
              level: 2 as const,
              kind: null,
              label: "",
              count: 0,
              holder: null,
              cells: null,
              note: s.note,
            },
          ]
        : []),
    ];
  });
}

/** An area's name (the panel's catalog), passed in by the page. */
export type AreaWord = (area: AccessAreaId) => string;

export interface CellView {
  readonly mark: AccessLevelMark;
  /** "Change", "Full"; null when the cell could not be read. */
  readonly word: string | null;
  readonly partial: boolean;
  /** A computer holds it below what its own sources allow. */
  readonly held: boolean;
  readonly ariaLabel: string;
}

/** One cell as a mark (state as a mark) and the words a screen reader hears. */
export function cellView(
  t: WhoCanT,
  holder: AccessMatrixHolder,
  cell: AccessMatrixCell,
  areaWord: AreaWord,
  locale?: Locale
): CellView {
  const area = areaWord(cell.area);
  if (cell.unread)
    return {
      mark: accessLevelMark("unread"),
      word: null,
      partial: false,
      held: false,
      ariaLabel: t("grid.cell.unread", { holder: holder.name, area }),
    };
  const level = areaLevelLabel(cell.level, locale);
  const held = cell.clippedBy !== null;
  const ariaLabel = held
    ? t("grid.cell.held", {
        holder: holder.name,
        area,
        level,
        source: cell.clippedBy!.source.name,
      })
    : cell.partial
      ? t("grid.cell.partial", { holder: holder.name, area, level })
      : t("grid.cell", { holder: holder.name, area, level });
  return {
    mark: accessLevelMark(cell.level),
    word: level,
    partial: cell.partial,
    held,
    ariaLabel,
  };
}

// ─── Who can … ? ─────────────────────────────────────────────────────────

/** The levels the question offers (None is never a question). */
export const ASKED_LEVELS: readonly Exclude<AreaLevel, "none">[] = [
  "see",
  "change",
  "full",
];

/** What the question asks about: an area, or one of the pod's kinds. */
export type WhoCanAsk =
  | { readonly kind: "area"; readonly area: AccessAreaId }
  | { readonly kind: "kind"; readonly slug: string };

/** The ask's value in the address: `area:records`, `kind:task`. */
export function askValue(ask: WhoCanAsk): string {
  return ask.kind === "area" ? `area:${ask.area}` : `kind:${ask.slug}`;
}

/**
 * The question in the address (`?level=change&ask=kind:task`), defaults
 * "change" and Records. A kind the pod no longer has falls back to Records;
 * `kinds` null = not read yet, a kind is taken as asked.
 */
export function readQuestion(
  level: string | null,
  ask: string | null,
  kinds: readonly string[] | null
): { level: Exclude<AreaLevel, "none">; ask: WhoCanAsk } {
  const lv = ASKED_LEVELS.find((l) => l === level) ?? "change";
  const [type, value] = (ask ?? "").split(":", 2);
  if (type === "kind" && value && (kinds === null || kinds.includes(value)))
    return { level: lv, ask: { kind: "kind", slug: value } };
  const area = ACCESS_AREAS.find((a) => a.id === value)?.id;
  return {
    level: lv,
    ask: { kind: "area", area: type === "area" && area ? area : "records" },
  };
}

/** The shared model's query for a question. */
export function whoCanQuery(q: {
  level: Exclude<AreaLevel, "none">;
  ask: WhoCanAsk;
}): WhoCanQuery {
  return q.ask.kind === "area"
    ? { level: q.level, area: q.ask.area }
    : { level: q.level, subject: `entity.${q.ask.slug}` };
}

/** The answer: who reaches it, widest first (`whoCan`). */
export function whoCanRows(
  holders: readonly AccessMatrixHolder[],
  q: { level: Exclude<AreaLevel, "none">; ask: WhoCanAsk }
): WhoCanRow[] {
  return whoCan(holders, whoCanQuery(q));
}

/**
 * Access AREAS at four levels, each with WHERE IT COMES FROM — the reading
 * pod admin's "What it can do" panel and its Change dialog render (Access in
 * pod admin P1, design 8a6437cb, founder decisions of 29 Nov 2026).
 *
 *   Records · Content · Work · Activity · Schema · Agents and tools · Secrets
 *   None · See · Change · Full
 *
 * - An area is a subject group (`GRANT_SUBJECT_GROUPS`), kept to the subjects
 *   an agent or a key can be given (`AGENT_GRANT_CATALOG`), plus Secrets (the
 *   vault). A subject added to a group joins its area by existing.
 * - "Full" folds approving in (accepted default 2): changing, deleting and
 *   every gate verb of the area (`KEY_POWERFUL_ACTIONS`: approve, merge,
 *   archive, purge; the vault's redeem and grant). "Change" is every write
 *   but delete. The red "Full access" chip stays for `*` alone.
 * - A level is computed EXACTLY from patterns by the grant algebra (`covers`,
 *   `meetPermission`): "all of it" = a pattern covers the cell; "some of it"
 *   = a pattern meets it (a kind, a family). Never a guess from labels.
 * - Every area carries its SOURCE (decision 1: one reading over the existing
 *   stores, every line says where it comes from): its own key, its agent
 *   limits, its computer's limit, the app's ask, a role. When a computer's
 *   limit holds an agent below what its own sources allow, the area says
 *   both (`clippedBy`), so the door to widen is the computer.
 *
 * Words: area labels are the sections' labels; level words come from the
 * vocabulary (`resolveAccessLevelLabel`). Pure: no I/O.
 */

import { resolveAccessLevelLabel } from "../vocabulary/index.js";
import type { Locale } from "../i18n/locale.js";
import { AGENT_GRANT_CATALOG } from "./agent.js";
import { covers, meetPermission, meetPermissions } from "./algebra.js";
import {
  isQualifiedGrantSubject,
  type GrantAction,
  type GrantSubjectSpec,
} from "./catalog.js";
import { normalizeGrantPermissions } from "./draft.js";
import { GRANT_ACTIONS, parsePermission } from "./grammar.js";
import { KEY_POWERFUL_ACTIONS } from "./key-draft.js";
import {
  meetPlaces,
  parsePlace,
  placeKey,
  type Place,
  type PlaceHolder,
  type PlaceScopeLike,
} from "./reach.js";
import { GRANT_SUBJECT_GROUPS } from "./sections.js";

// ─── Levels ──────────────────────────────────────────────────────────────

/** How much a holder may do in one area. */
export type AreaLevel = "none" | "see" | "change" | "full";

/** The levels, lowest first. */
export const AREA_LEVELS: readonly AreaLevel[] = [
  "none",
  "see",
  "change",
  "full",
];

const rank = (l: AreaLevel) => AREA_LEVELS.indexOf(l);

/** The lower of two levels. */
export function minLevel(a: AreaLevel, b: AreaLevel): AreaLevel {
  return rank(a) <= rank(b) ? a : b;
}

/** The higher of two levels. */
export function maxLevel(a: AreaLevel, b: AreaLevel): AreaLevel {
  return rank(a) >= rank(b) ? a : b;
}

/** Is `a` strictly above `b`? */
export function levelAbove(a: AreaLevel, b: AreaLevel): boolean {
  return rank(a) > rank(b);
}

/** A level's one word ("None", "See", "Change", "Full"), from the vocabulary. */
export function areaLevelLabel(level: AreaLevel, locale?: Locale): string {
  return resolveAccessLevelLabel(level, locale);
}

/**
 * A level as a MARK (state as a mark, derived once): a shape that reads
 * without colour, and a tone. Only Full wears a tone (danger), as `*` does;
 * a level that could not be read is its own mark, never "None".
 */
export interface AccessLevelMark {
  readonly glyph: "○" | "◔" | "◑" | "●" | "◌";
  readonly tone: "neutral" | "danger" | "muted";
}

export function accessLevelMark(level: AreaLevel | "unread"): AccessLevelMark {
  switch (level) {
    case "none":
      return { glyph: "○", tone: "muted" };
    case "see":
      return { glyph: "◔", tone: "neutral" };
    case "change":
      return { glyph: "◑", tone: "neutral" };
    case "full":
      return { glyph: "●", tone: "danger" };
    case "unread":
      return { glyph: "◌", tone: "muted" };
  }
}

// ─── Areas ───────────────────────────────────────────────────────────────

export type AccessAreaId =
  "records" | "content" | "work" | "activity" | "schema" | "agents" | "secrets";

export interface AccessArea {
  readonly id: AccessAreaId;
  /** English label (the sections' label); a surface words it from its catalog. */
  readonly label: string;
  /** The subjects it sets, with the actions each one offers. */
  readonly subjects: readonly GrantSubjectSpec[];
  /** Gate verbs held only by name, folded into Full (`proposal.approve`). */
  readonly gates: readonly string[];
}

/**
 * The secrets a person keeps in the vault (`vault`, a GRANT_READ_SPECS
 * subject). Never offered by the key editor's checkboxes (`catalog.ts`): it
 * is an area so a holder that holds any of it SAYS so, and so the Change
 * dialog can give it on purpose.
 */
const SECRETS: GrantSubjectSpec = {
  subject: "vault",
  actions: GRANT_ACTIONS,
};

const AREA_ORDER: readonly Exclude<AccessAreaId, "secrets">[] = [
  "records",
  "content",
  "work",
  "activity",
  "schema",
  "agents",
];

const specOf = (subject: string): GrantSubjectSpec | undefined =>
  AGENT_GRANT_CATALOG.find((s) => s.subject === subject);

const gatesOf = (subjects: readonly string[]): string[] =>
  KEY_POWERFUL_ACTIONS.filter((a) => subjects.includes(a.subject)).map(
    (a) => a.pattern
  );

/** The areas, in order. Derived from the sections and the agent catalog. */
export const ACCESS_AREAS: readonly AccessArea[] = [
  ...AREA_ORDER.map((id): AccessArea => {
    const group = GRANT_SUBJECT_GROUPS.find((g) => g.id === id)!;
    const subjects = group.subjects
      .map(specOf)
      .filter((s): s is GrantSubjectSpec => !!s);
    return {
      id,
      label: group.label,
      subjects,
      gates: gatesOf(subjects.map((s) => s.subject)),
    };
  }),
  {
    id: "secrets",
    label: "Secrets",
    subjects: [SECRETS],
    gates: ["vault.redeem", "vault.grant"],
  },
];

export function accessArea(id: AccessAreaId): AccessArea {
  return ACCESS_AREAS.find((a) => a.id === id)!;
}

/** The area a subject belongs to, or null (a subject no area names). */
export function areaOfSubject(subject: string): AccessAreaId | null {
  return (
    ACCESS_AREAS.find((a) => a.subjects.some((s) => s.subject === subject))
      ?.id ?? null
  );
}

/** The pattern of one cell, every kind or family. */
function cellPattern(subject: string, action: string): string {
  return isQualifiedGrantSubject(subject)
    ? `${subject}.*.${action}`
    : `${subject}.${action}`;
}

/** The cells a level needs on an area, as patterns. */
function cellsAt(area: AccessArea, level: AreaLevel): string[] {
  if (level === "none") return [];
  const out: string[] = [];
  for (const s of area.subjects) {
    const actions: readonly GrantAction[] =
      level === "see"
        ? s.actions.filter((a) => a === "read")
        : level === "change"
          ? s.actions.filter((a) => a !== "delete")
          : s.actions;
    for (const a of actions) out.push(cellPattern(s.subject, a));
  }
  if (level === "full") out.push(...area.gates);
  return out;
}

/** The writes of an area (every action but read), as patterns. */
function writeCells(area: AccessArea): string[] {
  const out: string[] = [];
  for (const s of area.subjects)
    for (const a of s.actions)
      if (a !== "read") out.push(cellPattern(s.subject, a));
  return out;
}

/** The read patterns an "always reads" holder (an agent) gets on every area. */
function readsOf(actions: readonly GrantAction[]): string[] {
  if (!actions.includes("read")) return [];
  return ACCESS_AREAS.flatMap((a) => cellsAt(a, "see"));
}

const holdsAll = (perms: readonly string[], cell: string) =>
  perms.some((p) => {
    try {
      return covers(p, cell);
    } catch {
      return false;
    }
  });

const holdsSome = (perms: readonly string[], cell: string) =>
  perms.some((p) => {
    try {
      return meetPermission(p, cell) !== null;
    } catch {
      return false;
    }
  });

/** One area's level from a permission list (read as the union of its patterns). */
export interface AreaLevelOf {
  readonly level: AreaLevel;
  /** Some subjects, kinds or families of the area are below the level. */
  readonly partial: boolean;
}

/**
 * The level a permission list reaches on one area. `alwaysAllowed` = actions
 * the holder is never refused (an agent reads what its person reads).
 */
export function areaLevelOf(
  permissions: readonly string[],
  area: AccessArea,
  opts: { readonly alwaysAllowed?: readonly GrantAction[] } = {}
): AreaLevelOf {
  const perms = [...permissions, ...readsOf(opts.alwaysAllowed ?? [])];
  const full = cellsAt(area, "full");
  if (full.length > 0 && full.every((c) => holdsAll(perms, c)))
    return { level: "full", partial: false };
  const writes = writeCells(area);
  if (writes.some((c) => holdsSome(perms, c))) {
    const change = cellsAt(area, "change");
    return {
      level: "change",
      partial: !change.every((c) => holdsAll(perms, c)),
    };
  }
  const reads = cellsAt(area, "see");
  if (reads.some((c) => holdsSome(perms, c)))
    return { level: "see", partial: !reads.every((c) => holdsAll(perms, c)) };
  return { level: "none", partial: false };
}

/** Every area's level from one permission list. */
export function areaLevelsOfPermissions(
  permissions: readonly string[],
  opts: { readonly alwaysAllowed?: readonly GrantAction[] } = {}
): Record<AccessAreaId, AreaLevel> {
  const out = {} as Record<AccessAreaId, AreaLevel>;
  for (const a of ACCESS_AREAS)
    out[a.id] = areaLevelOf(permissions, a, opts).level;
  return out;
}

/** Is a pattern one this area sets (any action on one of its subjects)? */
function ownedBy(area: AccessArea, p: string): boolean {
  let segs: string[];
  try {
    segs = parsePermission(p);
  } catch {
    return false;
  }
  return area.subjects.some((s) => s.subject === segs[0]);
}

/**
 * Set one area to a level: every pattern on its subjects is replaced by the
 * level's cells (every kind, every family). Other areas are untouched. From
 * full access, `*` is broken into every area at Full first: a NARROWING,
 * never a widening (what `*` covers beyond the areas is not kept).
 */
export function setAreaLevel(
  permissions: readonly string[],
  areaId: AccessAreaId,
  level: AreaLevel
): string[] {
  const area = accessArea(areaId);
  let base = permissions.filter((p) => p.trim() !== "*");
  if (permissions.some((p) => p.trim() === "*"))
    for (const a of ACCESS_AREAS)
      if (a.id !== areaId) base = [...base, ...cellsAt(a, "full")];
  const kept = base.filter((p) => !ownedBy(area, p));
  return normalizeGrantPermissions([...kept, ...cellsAt(area, level)]);
}

/** Set several areas at once (`setAreaLevel` per area, in area order). */
export function setAreaLevels(
  permissions: readonly string[],
  levels: Partial<Record<AccessAreaId, AreaLevel>>
): string[] {
  let out = [...permissions];
  for (const a of ACCESS_AREAS) {
    const level = levels[a.id];
    if (level !== undefined) out = setAreaLevel(out, a.id, level);
  }
  return out;
}

/**
 * Raise areas to AT LEAST a level, never lowering one (a computer's limit
 * rising so an agent can have what it was given, accepted default 3).
 */
export function raiseAreaLevels(
  permissions: readonly string[],
  levels: Partial<Record<AccessAreaId, AreaLevel>>
): string[] {
  const now = areaLevelsOfPermissions(permissions);
  const raise: Partial<Record<AccessAreaId, AreaLevel>> = {};
  for (const [id, level] of Object.entries(levels) as [
    AccessAreaId,
    AreaLevel,
  ][])
    if (levelAbove(level, now[id])) raise[id] = level;
  return Object.keys(raise).length === 0
    ? [...permissions]
    : setAreaLevels(permissions, raise);
}

// ─── Sources ─────────────────────────────────────────────────────────────

/**
 * Where a holder's access comes from. Every source is a door: a surface
 * opens the key, the agent, the computer, the app or the member it names.
 */
export type AccessSource =
  | { readonly kind: "key"; readonly id: string; readonly name: string }
  /** An agent's own limits (its capabilities): what its writes may touch. */
  | { readonly kind: "limits"; readonly id: string; readonly name: string }
  /** A computer's limit on the agents it hosts (its own keys' reach). */
  | { readonly kind: "computer"; readonly id: string; readonly name: string }
  /** What an app asked for and was given. */
  | { readonly kind: "app"; readonly id: string; readonly name: string }
  /** A member's role on the pod or in a space. */
  | {
      readonly kind: "role";
      readonly role: string;
      readonly id: string | null;
      readonly name: string;
    };

/** One grant scope, and the source it comes from when not its layer's. */
export interface AccessScope extends PlaceScopeLike {
  readonly source?: AccessSource;
}

/**
 * One layer of a holder's access: the union of its scopes. A holder's access
 * is the MEET of its layers (an agent: its limits ∩ its keys ∩ its computer).
 * `scopes: []` = the layer lets nothing through.
 */
export interface AccessLayer {
  readonly source: AccessSource;
  readonly scopes: readonly AccessScope[];
  /** Actions this layer never refuses (an agent's limits: read). */
  readonly alwaysAllowed?: readonly GrantAction[];
}

/** One place an area holds in, at the level the scopes reaching it give. */
export interface AreaPlaceLevel {
  readonly place: Place;
  readonly level: AreaLevel;
  readonly partial: boolean;
}

/** One area of a holder's access, with where it comes from. */
export interface AreaAccess {
  readonly area: AccessAreaId;
  readonly label: string;
  readonly level: AreaLevel;
  readonly partial: boolean;
  /** Where it holds (each place a contributing scope reaches); [] at None. */
  readonly places: readonly Place[];
  /**
   * The level it holds in each of `places` (same order): the union of the
   * scopes that reach that place. What one space shows (`areaInSpace`).
   * Absent on a reading made before it existed: every place then reads at
   * `level`.
   */
  readonly placeLevels?: readonly AreaPlaceLevel[];
  /** The source that gives (or holds) this level; null when nothing gives any. */
  readonly source: AccessSource | null;
  /**
   * Set when a CEILING (a computer's limit) holds it below what its own
   * sources allow: the level they would give, and the ceiling's source.
   */
  readonly clippedBy: {
    readonly source: AccessSource;
    readonly wanted: AreaLevel;
  } | null;
}

/** A scope's permissions with the layer's always-allowed reads folded in. */
function permsOf(layer: AccessLayer, scope: AccessScope): string[] {
  return [...scope.permissions, ...readsOf(layer.alwaysAllowed ?? [])];
}

/** The scope's place for this holder ("no space" means what it means for it). */
function placeOf(scope: PlaceScopeLike, holder: PlaceHolder): Place | null {
  try {
    return parsePlace(scope, holder);
  } catch {
    return null;
  }
}

interface MetScope {
  readonly permissions: string[];
  readonly place: Place;
  /** The source of each layer's scope that made it, in layer order. */
  readonly sources: readonly AccessSource[];
}

/** The meet of the layers: one scope per combination that still overlaps. */
function meetLayers(
  layers: readonly AccessLayer[],
  holder: PlaceHolder
): MetScope[] {
  let acc: MetScope[] | null = null;
  for (const layer of layers) {
    const next: MetScope[] = [];
    for (const scope of layer.scopes) {
      const place = placeOf(scope, holder);
      if (!place) continue;
      const perms = permsOf(layer, scope);
      const source = scope.source ?? layer.source;
      if (acc === null) {
        next.push({ permissions: perms, place, sources: [source] });
        continue;
      }
      for (const m of acc) {
        const p = meetPlaces(m.place, place);
        if (!p) continue;
        const met = meetPermissions(m.permissions, perms);
        if (met.length === 0) continue;
        next.push({
          permissions: met,
          place: p,
          sources: [...m.sources, source],
        });
      }
    }
    acc = next;
  }
  return acc ?? [];
}

/** A layer's best level on an area, and the scope source that gives it. */
function layerLevel(
  layer: AccessLayer,
  area: AccessArea
): { level: AreaLevel; source: AccessSource } {
  let best: AreaLevel = "none";
  let source: AccessSource = layer.source;
  for (const s of layer.scopes) {
    const l = areaLevelOf(permsOf(layer, s), area).level;
    if (levelAbove(l, best)) {
      best = l;
      source = s.source ?? layer.source;
    }
  }
  return { level: best, source };
}

function dedupePlaces(places: readonly Place[]): Place[] {
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const p of places) {
    const k = placeKey(p);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

export interface AreaLevelsInput {
  /** Who holds it: decides what a scope with no space means (`parsePlace`). */
  readonly holder: PlaceHolder;
  /** Its own layers, met together (an agent: its limits, then its keys). */
  readonly layers: readonly AccessLayer[];
  /** A computer's limit on a hosted agent or its key; null/absent = none. */
  readonly ceiling?: AccessLayer | null;
}

/**
 * Per area: the level the holder has (the meet of its layers and its
 * ceiling), where, from which source, and whether a ceiling holds it.
 *
 * The source of an area is the layer that binds it: the lowest of its own
 * layers (ties: the first, its own key or limits). When the ceiling is lower
 * than every own layer, the ceiling is the source and `clippedBy` says what
 * its own layers would give.
 */
export function areaLevels(input: AreaLevelsInput): AreaAccess[] {
  const metOwn = meetLayers(input.layers, input.holder);
  const met = input.ceiling
    ? meetLayers([...input.layers, input.ceiling], input.holder)
    : metOwn;
  const ownPerms = metOwn.flatMap((m) => m.permissions);
  const perms = met.flatMap((m) => m.permissions);
  return ACCESS_AREAS.map((area): AreaAccess => {
    // The effective level: the union of the met scopes.
    const { level, partial } = areaLevelOf(perms, area);
    const reaching =
      level === "none"
        ? []
        : met.filter((m) => areaLevelOf(m.permissions, area).level !== "none");
    const places = dedupePlaces(reaching.map((m) => m.place));
    // Per place: the union of the scopes that reach exactly that place.
    const placeLevels = places.map((place): AreaPlaceLevel => {
      const k = placeKey(place);
      const of = areaLevelOf(
        reaching
          .filter((m) => placeKey(m.place) === k)
          .flatMap((m) => m.permissions),
        area
      );
      return { place, level: of.level, partial: of.partial };
    });
    // What its own layers give, before any ceiling.
    const ownLevel = areaLevelOf(ownPerms, area).level;
    const perLayer = input.layers.map((l) => layerLevel(l, area));
    const lowest = perLayer.reduce<AreaLevel>(
      (lo, l) => minLevel(lo, l.level),
      "full"
    );
    let source: AccessSource | null =
      perLayer.find((l) => l.level === lowest)?.source ?? null;
    let clippedBy: AreaAccess["clippedBy"] = null;
    if (input.ceiling && levelAbove(ownLevel, level)) {
      clippedBy = { source: input.ceiling.source, wanted: ownLevel };
      source = input.ceiling.source;
    } else if (level === "none") source = null;
    return {
      area: area.id,
      label: area.label,
      level,
      partial,
      places,
      placeLevels,
      source,
      clippedBy,
    };
  });
}

/**
 * A holder's own scopes cut to a ceiling (a hosted agent's key to its
 * computer's reach): the met scopes, and the areas where the ceiling took
 * something away — the pure twin of the pod's write-time clip
 * (`clipHostedAgentGrants`), said per area.
 */
export function clipToCeiling(
  own: readonly AccessScope[],
  ceiling: readonly AccessScope[],
  holder: PlaceHolder
): { effective: AccessScope[]; clipped: AccessAreaId[] } {
  const effective: AccessScope[] = [];
  for (const o of own) {
    const op = placeOf(o, holder);
    if (!op) continue;
    for (const c of ceiling) {
      const cp = placeOf(c, holder);
      if (!cp || !meetPlaces(op, cp)) continue;
      const met = meetPermissions(o.permissions, c.permissions);
      if (met.length === 0) continue;
      effective.push({
        permissions: met,
        workspaceIds: narrower(o.workspaceIds, c.workspaceIds),
        projectIds: narrower(o.projectIds, c.projectIds),
        entityIds: narrower(o.entityIds, c.entityIds),
        ...(o.source ? { source: o.source } : {}),
      });
    }
  }
  const before = own.flatMap((s) => [...s.permissions]);
  const after = effective.flatMap((s) => [...s.permissions]);
  const clipped = ACCESS_AREAS.filter((a) =>
    levelAbove(areaLevelOf(before, a).level, areaLevelOf(after, a).level)
  ).map((a) => a.id);
  return { effective, clipped };
}

/** The narrower of two pinnings (null = unpinned); both pinned → their common ids. */
function narrower(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined
): string[] | null {
  const an = a && a.length > 0 ? [...a] : null;
  const bn = b && b.length > 0 ? [...b] : null;
  if (!an) return bn;
  if (!bn) return an;
  const common = an.filter((id) => bn.includes(id));
  return common.length > 0 ? common : an;
}

// ─── What a change does, in words ────────────────────────────────────────

/**
 * One line of the sentence above Save, as a catalog KEY and its params (a
 * surface words it; `areas` are area ids it names through its own catalog).
 * Keys are the design's `access.editor.change.*` keys.
 */
export type AccessChangeLine =
  | { readonly key: "none" }
  | {
      readonly key:
        | "addSee"
        | "addChange"
        | "addFull"
        | "loseSee"
        | "loseChange"
        | "loseFull";
      readonly areas: readonly AccessAreaId[];
    }
  | {
      readonly key: "ceiling";
      /** The computer whose limit rises. */
      readonly computer: AccessSource;
      readonly level: AreaLevel;
      readonly areas: readonly AccessAreaId[];
    }
  | { readonly key: "where" }
  | { readonly key: "sameKey" };

export type AreaLevelMap = Readonly<Partial<Record<AccessAreaId, AreaLevel>>>;

/**
 * What saving would change, area by area: what it will also do (by the level
 * it reaches), what it will no longer do (by the level it loses), the
 * computer's limit rising with it, and "same key, nothing else changes".
 * Nothing changed → one `none` line ("Nothing changes yet."). The pure half
 * of the key editor's `describeEdit`, at the altitude of areas.
 */
export function describeAccessChange(
  before: AreaLevelMap,
  after: AreaLevelMap,
  opts: {
    /** A computer's limit that rises in the same save (accepted default 3). */
    readonly ceilingRaise?: {
      readonly computer: AccessSource;
      readonly levels: AreaLevelMap;
    } | null;
    /** Where it acts changed too. */
    readonly whereChanged?: boolean;
    /** The holder keeps its key: say so ("Same key, nothing else changes"). */
    readonly sameKey?: boolean;
  } = {}
): AccessChangeLine[] {
  const add: Record<"see" | "change" | "full", AccessAreaId[]> = {
    see: [],
    change: [],
    full: [],
  };
  const lose: Record<"see" | "change" | "full", AccessAreaId[]> = {
    see: [],
    change: [],
    full: [],
  };
  for (const a of ACCESS_AREAS) {
    const b = before[a.id] ?? "none";
    const n = after[a.id] ?? b;
    if (n === b) continue;
    if (levelAbove(n, b)) add[n as "see" | "change" | "full"].push(a.id);
    else
      lose[(b === "none" ? "see" : b) as "see" | "change" | "full"].push(a.id);
  }
  const lines: AccessChangeLine[] = [];
  if (add.see.length) lines.push({ key: "addSee", areas: add.see });
  if (add.change.length) lines.push({ key: "addChange", areas: add.change });
  if (add.full.length) lines.push({ key: "addFull", areas: add.full });
  if (lose.full.length) lines.push({ key: "loseFull", areas: lose.full });
  if (lose.change.length) lines.push({ key: "loseChange", areas: lose.change });
  if (lose.see.length) lines.push({ key: "loseSee", areas: lose.see });
  if (opts.whereChanged) lines.push({ key: "where" });
  const raise = opts.ceilingRaise;
  if (raise) {
    const byLevel = new Map<AreaLevel, AccessAreaId[]>();
    for (const a of ACCESS_AREAS) {
      const l = raise.levels[a.id];
      if (!l || l === "none") continue;
      byLevel.set(l, [...(byLevel.get(l) ?? []), a.id]);
    }
    for (const [level, areas] of byLevel)
      lines.push({ key: "ceiling", computer: raise.computer, level, areas });
  }
  if (lines.length === 0) return [{ key: "none" }];
  if (opts.sameKey) lines.push({ key: "sameKey" });
  return lines;
}

/**
 * The areas a holder would need its computer to raise for `wanted` to hold:
 * each area where `wanted` is above the computer's level, at the wanted
 * level. Empty = the computer's limit already allows it.
 */
export function ceilingRaiseFor(
  wanted: AreaLevelMap,
  ceiling: AreaLevelMap
): Partial<Record<AccessAreaId, AreaLevel>> {
  const out: Partial<Record<AccessAreaId, AreaLevel>> = {};
  for (const a of ACCESS_AREAS) {
    const w = wanted[a.id];
    if (!w) continue;
    if (levelAbove(w, ceiling[a.id] ?? "none")) out[a.id] = w;
  }
  return out;
}

/** The level map of a set of area accesses. */
export function levelMapOf(
  areas: readonly Pick<AreaAccess, "area" | "level">[]
): Record<AccessAreaId, AreaLevel> {
  const out = {} as Record<AccessAreaId, AreaLevel>;
  for (const a of ACCESS_AREAS) out[a.id] = "none";
  for (const a of areas) out[a.area] = a.level;
  return out;
}

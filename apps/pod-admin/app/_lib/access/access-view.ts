/**
 * "What it can do" as the console draws it — the pure half (Access in pod
 * admin P1, design 8a6437cb: 1A AccessSummary, 2A AccessPanel, 3A
 * AccessEditor). Every rule about access is the shared model
 * (`@synap-core/types/grants`: `areaLevels`, `describeAccessChange`,
 * `accessLevelMark`, `ceilingRaiseFor`) read by the pod (`access.forHolder`);
 * this file only words it from the catalog and names each source's door.
 */

import {
  ACCESS_AREAS,
  accessLevelMark,
  areaLevelLabel,
  ceilingRaiseFor,
  describeAccessChange,
  levelAbove,
  type AccessAreaId,
  type AccessChangeLine,
  type AccessLevelMark,
  type AccessSource,
  type AreaLevel,
  type Place,
} from "@synap-core/types/grants";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { resolvePlacePhrase } from "@synap-core/types/vocabulary";
import {
  agentHref,
  computerHref,
  navHref,
  personHref,
} from "../../../lib/console-nav";
import { appHref } from "../../(admin)/applications/_lib/app-inventory";
import type { StatusKind } from "../../(admin)/components/status-pill";
import type { en } from "./copy";

export type AccessT = TFunction<typeof en>;

/** One area as `access.forHolder` returns it. */
export interface AreaAccessLike {
  readonly area: AccessAreaId;
  readonly level: AreaLevel;
  readonly partial: boolean;
  readonly places: readonly Place[];
  readonly source: AccessSource | null;
  readonly clippedBy: {
    readonly source: AccessSource;
    readonly wanted: AreaLevel;
  } | null;
}

/** The reading `access.forHolder` returns, as far as the console reads it. */
export interface AccessReadingLike {
  readonly holder: {
    readonly kind: string;
    readonly id: string;
    readonly name: string;
  };
  readonly state: "nothing" | "limited" | "full" | "ended";
  readonly sentence: string;
  readonly areas: readonly AreaAccessLike[];
  readonly where: {
    readonly spaces: readonly { readonly id: string; readonly name: string }[];
  };
  readonly ceiling: {
    readonly source: AccessSource;
    readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
  } | null;
  readonly hosted: {
    readonly source: AccessSource;
    readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
    readonly agents: readonly {
      readonly id: string;
      readonly name: string;
      readonly state: "nothing" | "limited" | "full" | "ended";
      readonly sentence: string;
      readonly held: number;
    }[];
    readonly total: number;
  } | null;
  readonly mayChange: boolean;
  readonly changeDoor: "editor" | "app-page" | "none";
}

/** An area's name, from the catalog. */
export function areaWord(t: AccessT, area: AccessAreaId): string {
  return t(`access.area.${area}`);
}

/** "Records", "Records and Work", "Records, Content and Work". */
export function andList(t: AccessT, items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(t("list.comma"))}${t("list.and")}${items[items.length - 1]}`;
}

/** The access state as a chip (state as a mark): only Full is red. */
export function stateChip(
  t: AccessT,
  state: AccessReadingLike["state"] | "unread"
): { kind: StatusKind; label: string } {
  switch (state) {
    case "full":
      return { kind: "down", label: t("access.state.full") };
    case "limited":
      return { kind: "healthy", label: t("access.state.limited") };
    case "nothing":
      return { kind: "unknown", label: t("access.state.nothing") };
    case "ended":
      return { kind: "unknown", label: t("access.state.ended") };
    case "unread":
      return { kind: "stale", label: t("access.state.unread") };
  }
}

/** A source in words ("key: claude-code@Mac", "Mac’s limit"). */
export function sourceLabel(t: AccessT, source: AccessSource): string {
  switch (source.kind) {
    case "key":
      return t("access.panel.source.key", { name: source.name });
    case "limits":
      return t("access.panel.source.limits");
    case "computer":
      return t("access.panel.source.computer", { computer: source.name });
    case "app":
      return t("access.panel.source.app");
    case "role":
      return t("access.panel.source.role", { role: source.name });
  }
}

/**
 * What caps an area, as the lock says it ("Capped by Mac"): a computer by its
 * name, as the grid's drawer says it; any other source in its own words.
 */
export function cappedByLabel(t: AccessT, source: AccessSource): string {
  return t("access.panel.cappedBy", {
    name: source.kind === "computer" ? source.name : sourceLabel(t, source),
  });
}

/** Where a source opens (everything named is a door); null = no page for it. */
export function sourceHref(source: AccessSource): string | null {
  switch (source.kind) {
    case "key":
      return navHref("keys", { focus: source.id });
    case "limits":
      return source.id ? agentHref(source.id) : null;
    case "computer":
      return computerHref(source.id);
    case "app":
      return appHref("key", source.id);
    case "role":
      return source.id ? personHref(source.id) : null;
  }
}

/** Where an area holds, in words. */
export function whereText(
  t: AccessT,
  places: readonly Place[],
  names: Readonly<Record<string, string>>
): string | null {
  if (places.length === 0) return null;
  if (places.some((p) => p.kind === "unbounded"))
    return t("access.panel.where.everywhere");
  // The pod place (rows in no space) is never "everywhere in your pod": said
  // on its own, or after the rest.
  const podPlace = resolvePlacePhrase({ kind: "podPlace" });
  if (places.some((p) => p.kind === "podPlace")) {
    const rest = places.filter((p) => p.kind !== "podPlace");
    const restWords = rest.length > 0 ? whereText(t, rest, names) : null;
    return restWords ? `${restWords}, ${podPlace}` : podPlace;
  }
  if (places.every((p) => p.kind === "pod")) return t("access.panel.where.pod");
  const spaces: string[] = [];
  let projects = 0;
  for (const p of places) {
    if (p.kind === "spaces")
      for (const id of p.ids) {
        const n = names[id] ?? id;
        if (!spaces.includes(n)) spaces.push(n);
      }
    if (p.kind === "projects") projects += p.ids.length;
  }
  if (spaces.length === 0)
    return projects > 0
      ? t("access.panel.where.projects", { n: projects })
      : t("access.panel.where.pod");
  if (spaces.length <= 2)
    return t("access.panel.where.spaces", { spaces: andList(t, spaces) });
  return t("access.panel.where.more", {
    spaces: andList(t, spaces.slice(0, 2)),
    n: spaces.length - 2,
  });
}

export interface PanelRow {
  readonly area: AccessAreaId;
  readonly label: string;
  readonly level: AreaLevel;
  readonly levelWord: string;
  readonly mark: AccessLevelMark;
  readonly partial: boolean;
  /** Per row only when the rows' places differ (else in `sharedWhere`). */
  readonly where: string | null;
  readonly source: { label: string; href: string | null } | null;
  /**
   * A ceiling holds it: "Capped by Mac" (the lock's words and the door to
   * what caps it), and what its own sources allow, said in the tooltip.
   */
  readonly clipped: {
    readonly label: string;
    readonly ownAllows: string;
    readonly href: string | null;
  } | null;
}

export interface PanelView {
  /** Areas it can touch, and areas a ceiling holds at None. */
  readonly rows: readonly PanelRow[];
  /** The None areas no ceiling holds, folded into one quiet line. */
  readonly cantTouch: string | null;
  /** Every row's place, when they share one ("in every space"). */
  readonly sharedWhere: string | null;
}

/**
 * The panel's rows (2A): one per area it can touch; the None areas fold
 * into ONE "Can't touch: …" line (the reassurance, never omitted); a clipped
 * area says both numbers, the ceiling as a door.
 */
export function panelView(
  t: AccessT,
  reading: Pick<AccessReadingLike, "areas" | "where">,
  locale?: Locale,
  /**
   * `everyArea`: every area is a row on the shared scale, None included
   * (an agent's May do, as a role's page draws it); else the None areas
   * fold into the one "Can't touch" line.
   */
  opts: { everyArea?: boolean } = {}
): PanelView {
  const names = Object.fromEntries(
    reading.where.spaces.map((s) => [s.id, s.name])
  );
  // The ONE order is the shared model's (`ACCESS_AREAS`), whatever order
  // the reading arrives in: the role page and Permissions draw it the same.
  const ordered = ACCESS_AREAS.flatMap((def) =>
    reading.areas.filter((a) => a.area === def.id)
  );
  const shown = opts.everyArea
    ? ordered
    : ordered.filter((a) => a.level !== "none" || a.clippedBy !== null);
  const wheres = shown
    .filter((a) => a.level !== "none")
    .map((a) => whereText(t, a.places, names));
  const shared =
    wheres.length > 0 && wheres.every((w) => w === wheres[0])
      ? wheres[0]!
      : null;
  const rows = shown.map((a): PanelRow => ({
    area: a.area,
    label: areaWord(t, a.area),
    level: a.level,
    levelWord: areaLevelLabel(a.level, locale),
    mark: accessLevelMark(a.level),
    partial: a.partial,
    where:
      shared !== null || a.level === "none"
        ? null
        : whereText(t, a.places, names),
    // The holder's own key is where every row comes from (the default, so
    // never a chip: polish rules 1 and 3); only another source is named.
    source:
      a.source && !a.clippedBy && a.source.kind !== "key"
        ? { label: sourceLabel(t, a.source), href: sourceHref(a.source) }
        : null,
    clipped: a.clippedBy
      ? {
          label: cappedByLabel(t, a.clippedBy.source),
          ownAllows: t("access.panel.ownAllows", {
            wanted: areaLevelLabel(a.clippedBy.wanted, locale),
          }),
          href: sourceHref(a.clippedBy.source),
        }
      : null,
  }));
  const none = opts.everyArea
    ? []
    : ordered
        .filter((a) => a.level === "none" && a.clippedBy === null)
        .map((a) => areaWord(t, a.area));
  return {
    rows,
    cantTouch:
      none.length > 0
        ? t("access.panel.cantTouch", { areas: andList(t, none) })
        : null,
    sharedWhere: shared,
  };
}

// ─── The Change dialog (3A) ──────────────────────────────────────────────

export type LevelMap = Record<AccessAreaId, AreaLevel>;

/** The levels the dialog starts from: what it has now. */
export function startingLevels(
  reading: Pick<AccessReadingLike, "areas">
): LevelMap {
  const out = {} as LevelMap;
  for (const a of ACCESS_AREAS) out[a.id] = "none";
  for (const a of reading.areas) out[a.area] = a.level;
  return out;
}

/** Only the areas that differ from the start (what `access.change` sends). */
export function changedLevels(
  start: LevelMap,
  next: LevelMap
): Partial<LevelMap> {
  const out: Partial<LevelMap> = {};
  for (const a of ACCESS_AREAS)
    if (next[a.id] !== start[a.id]) out[a.id] = next[a.id];
  return out;
}

/** The computer's limit rising with this change (empty = none needed). */
export function ceilingRaise(
  reading: Pick<AccessReadingLike, "ceiling">,
  changed: Partial<LevelMap>
): Partial<LevelMap> {
  if (!reading.ceiling) return {};
  return ceilingRaiseFor(changed, reading.ceiling.levels);
}

/**
 * Which segments a level control offers. Above a computer's limit: present
 * for whoever may change it (the owner or a pod admin — the server says
 * `mayChange`), absent for anyone else (inapplicable, never disabled).
 */
export function offeredLevels(
  area: AccessAreaId,
  reading: Pick<AccessReadingLike, "ceiling" | "mayChange">
): readonly AreaLevel[] {
  const all: readonly AreaLevel[] = ["none", "see", "change", "full"];
  const cap = reading.ceiling?.levels[area];
  if (!cap || reading.mayChange) return all;
  return all.filter((l) => !levelAbove(l, cap));
}

/** The sentence above Save, line by line, from the shared description. */
export function changeSentences(
  t: AccessT,
  name: string,
  lines: readonly AccessChangeLine[],
  locale?: Locale
): string[] {
  const things = (areas: readonly AccessAreaId[]) =>
    andList(
      t,
      areas.map((a) => areaWord(t, a))
    );
  return lines.map((l) => {
    switch (l.key) {
      case "none":
        return t("access.editor.change.none");
      case "addSee":
        return t("access.editor.change.addSee", {
          name,
          things: things(l.areas),
        });
      case "addChange":
        return t("access.editor.change.addChange", {
          name,
          things: things(l.areas),
        });
      case "addFull":
        return t("access.editor.change.addFull", {
          name,
          things: things(l.areas),
        });
      case "loseSee":
        return t("access.editor.change.loseSee", {
          name,
          things: things(l.areas),
        });
      case "loseChange":
        return t("access.editor.change.loseChange", {
          name,
          things: things(l.areas),
        });
      case "loseFull":
        return t("access.editor.change.loseFull", {
          name,
          things: things(l.areas),
        });
      case "where":
        return t("access.editor.change.where");
      case "ceiling":
        return t("access.editor.change.ceiling", {
          computer: l.computer.name,
          level: areaLevelLabel(l.level, locale),
          things: things(l.areas),
        });
      case "sameKey":
        return t("access.editor.change.sameKey");
    }
  });
}

/** What the dialog says before Save, and whether Save is offered. */
export function editorSummary(
  t: AccessT,
  reading: Pick<AccessReadingLike, "holder" | "ceiling" | "areas">,
  next: LevelMap,
  locale?: Locale
): {
  readonly changed: Partial<LevelMap>;
  readonly raise: Partial<LevelMap>;
  readonly sentences: string[];
  readonly canSave: boolean;
} {
  const start = startingLevels(reading);
  const changed = changedLevels(start, next);
  const raise = ceilingRaise(reading, changed);
  const lines = describeAccessChange(start, next, {
    ceilingRaise:
      reading.ceiling && Object.keys(raise).length > 0
        ? { computer: reading.ceiling.source, levels: raise }
        : null,
    sameKey: true,
  });
  return {
    changed,
    raise,
    sentences: changeSentences(t, reading.holder.name, lines, locale),
    canSave: Object.keys(changed).length > 0,
  };
}

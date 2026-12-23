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

import {
  ACCESS_AREAS,
  MATRIX_HOLDER_ORDER,
  accessLevelMark,
  accessMatrix,
  areaLevelLabel,
  whoCan,
  withinSpace,
  type AccessAreaId,
  type AccessLevelMark,
  type AccessMatrixCell,
  type AccessMatrixHolder,
  type AreaLevel,
  type HolderKind,
  type WhoCanQuery,
  type WhoCanRow,
} from "@synap-core/types/grants";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { agentHref, computerHref, navHref } from "../../../../lib/console-nav";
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
      return navHref("members", { focus: h.id });
  }
}

// ─── The grid ────────────────────────────────────────────────────────────

export interface AccessGridRow {
  readonly key: string;
  readonly isGroup: boolean;
  readonly expanded?: boolean;
  /** 1 = a type's group, 2 = a holder, 3 = an agent under its computer. */
  readonly level: 1 | 2 | 3;
  readonly kind: HolderKind;
  /** The group's words, or the holder's name (content, as written). */
  readonly label: string;
  /** Groups: how many holders it holds. */
  readonly count: number;
  readonly holder: AccessMatrixHolder | null;
  readonly cells: Readonly<Record<AccessAreaId, AccessMatrixCell>> | null;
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

export function toggleFolded(
  folded: ReadonlySet<HolderKind>,
  kind: HolderKind
): Set<HolderKind> {
  const next = new Set(folded);
  if (next.has(kind)) next.delete(kind);
  else next.add(kind);
  return next;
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

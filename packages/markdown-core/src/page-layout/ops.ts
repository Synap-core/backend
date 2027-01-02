/**
 * What a person does to a page, one step at a time. Each op returns a new page
 * and never changes the one it was given; an op that changes nothing returns
 * the SAME page, so Undo holds no empty step.
 *
 * Rows and columns make and unmake themselves: a block dropped beside another
 * opens a column, the last block to leave one closes it, and two plain rows in
 * a row are one. A person never handles an empty box.
 */

import {
  MAX_BLOCKS,
  MAX_COLUMNS,
  MAX_ROWS,
  MAX_SECTIONS,
  MIN_COLUMN,
  PAGE_TEXT_STYLES,
  blocksOf,
  type BlockKind,
  type PageBlock,
  type PageColumn,
  type PageLayout,
  type PageRow,
  type PageSection,
  type PageTextStyle,
  type TextBlock,
} from "./model.js";
import type { TextLine } from "../structure/text.js";

/** Pixels between two columns, to begin with. */
export const COLUMN_GAP = 32;

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

function idsOf(page: PageLayout): Set<string> {
  const ids = new Set<string>();
  for (const s of page.sections) {
    ids.add(s.id);
    for (const r of s.rows) {
      ids.add(r.id);
      for (const c of r.columns) {
        ids.add(c.id);
        for (const b of c.blocks) ids.add(b.id);
      }
    }
  }
  return ids;
}

/**
 * Names for new things. Never one a removed thing had: what names a section
 * must not land on another. `random` is handed in by a test.
 */
function namer(page: PageLayout, random: () => number) {
  const held = idsOf(page);
  return (prefix: string): string => {
    const drawn = `${prefix}-x${random().toString(36).slice(2, 9).padEnd(7, "0")}`;
    // Taken: a number after it, so a poor `random` never keeps it looking.
    let id = drawn;
    for (let n = 2; held.has(id); n += 1) id = `${drawn}-${n}`;
    held.add(id);
    return id;
  };
}

// ---------------------------------------------------------------------------
// Where things are
// ---------------------------------------------------------------------------

export interface BlockPlace {
  section: PageSection;
  row: PageRow;
  column: PageColumn;
  block: PageBlock;
  /** Its place in its column. */
  index: number;
}

export function placeOf(page: PageLayout, blockId: string): BlockPlace | null {
  for (const section of page.sections)
    for (const row of section.rows)
      for (const column of row.columns) {
        const index = column.blocks.findIndex((b) => b.id === blockId);
        if (index >= 0)
          return { section, row, column, block: column.blocks[index]!, index };
      }
  return null;
}

/** Where a block lands: at a side of another one, or in a section at an end. */
export type PageTarget =
  | {
      at: "block";
      id: string;
      side: "above" | "below" | "left" | "right";
    }
  | { at: "section"; id: string; end: "start" | "end" };

// ---------------------------------------------------------------------------
// Changing in place
// ---------------------------------------------------------------------------

function mapSame<T>(items: T[], f: (item: T) => T): T[] {
  let changed = false;
  const next = items.map((item) => {
    const n = f(item);
    if (n !== item) changed = true;
    return n;
  });
  return changed ? next : items;
}

const withSections = (page: PageLayout, sections: PageSection[]): PageLayout =>
  sections === page.sections ? page : { ...page, sections };

function mapRows(page: PageLayout, f: (row: PageRow) => PageRow): PageLayout {
  return withSections(
    page,
    mapSame(page.sections, (s) => {
      const rows = mapSame(s.rows, f);
      return rows === s.rows ? s : { ...s, rows };
    })
  );
}

function mapColumns(
  page: PageLayout,
  f: (column: PageColumn) => PageColumn
): PageLayout {
  return mapRows(page, (r) => {
    const columns = mapSame(r.columns, f);
    return columns === r.columns ? r : { ...r, columns };
  });
}

/** Change these blocks; `f` returning its input changes nothing. */
export function updateBlocks(
  page: PageLayout,
  ids: readonly string[],
  f: (block: PageBlock) => PageBlock
): PageLayout {
  return mapColumns(page, (c) => {
    const blocks = mapSame(c.blocks, (b) => (ids.includes(b.id) ? f(b) : b));
    return blocks === c.blocks ? c : { ...c, blocks };
  });
}

/** `change`'s fields on `thing`, or `thing` itself when it has them already. */
export function withFields<T extends object>(
  thing: T,
  change: Partial<NoInfer<T>>
): T {
  return (Object.keys(change) as (keyof T)[]).every(
    (k) => JSON.stringify(thing[k]) === JSON.stringify(change[k])
  )
    ? thing
    : { ...thing, ...change };
}

export type SectionChange = Partial<Omit<PageSection, "id" | "rows">>;
export const updateSection = (
  page: PageLayout,
  id: string,
  change: SectionChange
): PageLayout =>
  withSections(
    page,
    mapSame(page.sections, (s) => (s.id === id ? withFields(s, change) : s))
  );

export const updateRow = (
  page: PageLayout,
  id: string,
  change: Partial<Pick<PageRow, "gap" | "align">>
): PageLayout =>
  mapRows(page, (r) => (r.id === id ? withFields(r, change) : r));

export const updateColumn = (
  page: PageLayout,
  id: string,
  change: Partial<Pick<PageColumn, "boxed">>
): PageLayout =>
  mapColumns(page, (c) => (c.id === id ? withFields(c, change) : c));

export const updatePage = (
  page: PageLayout,
  change: Partial<Pick<PageLayout, "theme" | "numbered">>
): PageLayout => withFields(page, change);

/** A kind of text brings its size; nothing else of it changes. */
export const setPageTextStyle = (
  page: PageLayout,
  ids: readonly string[],
  style: PageTextStyle
): PageLayout =>
  updateBlocks(page, ids, (b) =>
    b.kind === "text"
      ? withFields(b, { style, size: PAGE_TEXT_STYLES[style].size })
      : b
  );

/** What of a block a person writes in place. */
export type WrittenWords =
  | { field: "lines"; lines: TextLine[] }
  | { field: "words" | "title" | "by" | "caption"; words: string };

/** New words. Typed by a person, they stop following the document. */
export const setWords = (
  page: PageLayout,
  id: string,
  said: WrittenWords
): PageLayout =>
  updateBlocks(page, [id], (b) => {
    if (said.field !== "lines")
      return said.field in b
        ? withFields(b, { [said.field]: said.words } as Partial<PageBlock>)
        : b;
    if (!("lines" in b)) return b;
    const next = withFields(b, { lines: said.lines } as Partial<typeof b>);
    if (next === b || !("source" in next)) return next;
    const { source: _source, ...own } = next;
    return own as PageBlock;
  });

// ---------------------------------------------------------------------------
// Rows and columns, kept tidy
// ---------------------------------------------------------------------------

/** Shares that make 100, none under the least; the last takes what rounding leaves. */
function shares(widths: readonly number[]): number[] {
  if (widths.length === 1) return [100];
  const total = widths.reduce((sum, w) => sum + w, 0) || 1;
  const room = 100 - MIN_COLUMN * widths.length;
  // What each has over the least, so no share can fall under it.
  const over = widths.map((w) => Math.max(0, (w / total) * 100 - MIN_COLUMN));
  const sum = over.reduce((a, b) => a + b, 0);
  const next = over.map(
    (o) =>
      Math.round(
        (MIN_COLUMN + (sum > 0 ? (o / sum) * room : room / widths.length)) * 10
      ) / 10
  );
  const others = next.slice(0, -1).reduce((a, b) => a + b, 0);
  next[next.length - 1] = Math.round((100 - others) * 10) / 10;
  return next;
}

function withWidths(columns: PageColumn[], widths: readonly number[]) {
  const next = shares(widths);
  return columns.map((c, i) => withFields(c, { width: next[i]! }));
}

/** One column, no box: nothing tells it from the row over it. */
const isPlain = (row: PageRow) =>
  row.columns.length === 1 && !row.columns[0]!.boxed;

/** No empty column, no empty row, and no two plain rows one after the other. */
function tidy(section: PageSection): PageSection {
  const rows: PageRow[] = [];
  for (const row of section.rows) {
    const kept = row.columns.filter((c) => c.blocks.length > 0);
    if (kept.length === 0) continue;
    const next =
      kept.length === row.columns.length
        ? row
        : {
            ...row,
            columns: withWidths(
              kept,
              kept.map((c) => c.width)
            ),
          };
    const last = rows[rows.length - 1];
    if (last && isPlain(last) && isPlain(next)) {
      const [column] = last.columns;
      rows[rows.length - 1] = {
        ...last,
        columns: [
          {
            ...column!,
            blocks: [...column!.blocks, ...next.columns[0]!.blocks],
          },
        ],
      };
    } else rows.push(next);
  }
  return rows.length === section.rows.length &&
    rows.every((r, i) => r === section.rows[i])
    ? section
    : { ...section, rows };
}

const tidied = (page: PageLayout): PageLayout =>
  withSections(page, mapSame(page.sections, tidy));

const plainRow = (
  name: (prefix: string) => string,
  blocks: PageBlock[]
): PageRow => ({
  id: name("row"),
  gap: COLUMN_GAP,
  align: "top",
  columns: [{ id: name("column"), width: 100, boxed: false, blocks }],
});

/** `blocks` put where `target` says, in a page that does not hold them; null when there is no room there. */
function insert(
  page: PageLayout,
  blocks: PageBlock[],
  target: PageTarget,
  name: (prefix: string) => string
): PageLayout | null {
  const change = (id: string, f: (s: PageSection) => PageRow[]): PageLayout =>
    tidied({
      ...page,
      sections: page.sections.map((s) =>
        s.id === id ? { ...s, rows: f(s) } : s
      ),
    });
  if (target.at === "section") {
    if (!page.sections.some((s) => s.id === target.id)) return null;
    const row = plainRow(name, blocks);
    return change(target.id, (s) =>
      target.end === "start" ? [row, ...s.rows] : [...s.rows, row]
    );
  }
  const to = placeOf(page, target.id);
  if (!to) return null;
  const { section, row, column, index } = to;
  const replaceRow = (rows: PageRow[]) =>
    change(section.id, (s) => s.rows.flatMap((r) => (r === row ? rows : [r])));
  if (target.side === "above" || target.side === "below") {
    const at = index + (target.side === "below" ? 1 : 0);
    const next = [
      ...column.blocks.slice(0, at),
      ...blocks,
      ...column.blocks.slice(at),
    ];
    return replaceRow([
      {
        ...row,
        columns: row.columns.map((c) =>
          c === column ? { ...c, blocks: next } : c
        ),
      },
    ]);
  }
  const added = (width: number): PageColumn => ({
    id: name("column"),
    width,
    boxed: false,
    blocks,
  });
  const beside = (columns: PageColumn[], at: number, width: number) => {
    const next = [...columns];
    next.splice(at + (target.side === "right" ? 1 : 0), 0, added(width));
    return withWidths(
      next,
      next.map((c) => c.width)
    );
  };
  if (row.columns.length === 1) {
    // Only that block shares its line: what is over and under it stays whole.
    // In a box, everything is: the box goes beside what is dropped.
    const own = column.boxed ? column.blocks : [column.blocks[index]!];
    const over = column.boxed ? [] : column.blocks.slice(0, index);
    const under = column.boxed ? [] : column.blocks.slice(index + 1);
    return replaceRow([
      ...(over.length > 0
        ? [{ ...row, columns: [{ ...column, blocks: over }] }]
        : []),
      {
        ...row,
        id: over.length > 0 ? name("row") : row.id,
        columns: beside(
          [
            {
              ...column,
              id: over.length > 0 ? name("column") : column.id,
              width: 100,
              blocks: own,
            },
          ],
          0,
          100
        ),
      },
      ...(under.length > 0 ? [plainRow(name, under)] : []),
    ]);
  }
  if (row.columns.length >= MAX_COLUMNS) return null;
  // A new column takes an even share, the others keep their proportions.
  const even = 100 / row.columns.length;
  return replaceRow([
    { ...row, columns: beside(row.columns, row.columns.indexOf(column), even) },
  ]);
}

const without = (page: PageLayout, ids: readonly string[]): PageLayout =>
  mapColumns(page, (c) => {
    const blocks = c.blocks.filter((b) => !ids.includes(b.id));
    return blocks.length === c.blocks.length ? c : { ...c, blocks };
  });

const fits = (page: PageLayout): boolean =>
  page.sections.every((s) => s.rows.length <= MAX_ROWS) &&
  blocksOf(page).length <= MAX_BLOCKS;

/** The rows of a page and what stands in them, whatever they are called. */
const shape = (page: PageLayout): string =>
  JSON.stringify(
    page.sections.map((s) => [
      s.id,
      s.rows.map((r) =>
        r.columns.map((c) => [c.boxed, c.blocks.map((b) => b.id)])
      ),
    ])
  );

/** A block alone in its column, dropped at a side of another in its row: the column goes there, with its width. */
function swapColumns(
  page: PageLayout,
  from: BlockPlace,
  target: PageTarget
): PageLayout | null {
  if (
    target.at !== "block" ||
    target.side === "above" ||
    target.side === "below" ||
    from.column.blocks.length > 1
  )
    return null;
  const to = from.row.columns.find((c) =>
    c.blocks.some((b) => b.id === target.id)
  );
  if (!to) return null;
  const rest = from.row.columns.filter((c) => c !== from.column);
  rest.splice(
    rest.indexOf(to) + (target.side === "right" ? 1 : 0),
    0,
    from.column
  );
  return rest.every((c, i) => c === from.row.columns[i])
    ? page
    : mapRows(page, (r) => (r === from.row ? { ...r, columns: rest } : r));
}

/** A block taken to another place; the same page when it cannot go there, or is there. */
export function moveBlock(
  page: PageLayout,
  id: string,
  target: PageTarget,
  random = Math.random
): PageLayout {
  const from = placeOf(page, id);
  if (!from || (target.at === "block" && target.id === id)) return page;
  const swapped = swapColumns(page, from, target);
  if (swapped) return swapped;
  const next = insert(
    // The column it leaves empty goes before the new one comes.
    removeBlocks(page, [id]),
    [from.block],
    target,
    namer(page, random)
  );
  return next && fits(next) && shape(next) !== shape(page) ? next : page;
}

/** Whether a block may be dropped there: the fifth column has no place. */
export const canDrop = (
  page: PageLayout,
  /** The block that moves; null for a new one. */
  id: string | null,
  target: PageTarget
): boolean => {
  const rest = id === null ? page : removeBlocks(page, [id]);
  const block = newBlock({ kind: "divider" }, "dropped");
  return insert(rest, [block], target, (p) => `${p}-new`) !== null;
};

// ---------------------------------------------------------------------------
// Adding, copying, removing
// ---------------------------------------------------------------------------

const PLACED = { width: 100, place: "left", above: 0, below: 16 } as const;
const written = (words: string): TextLine[] => [
  { kind: "p", runs: words ? [{ text: words }] : [] },
];

export type NewBlock =
  | { kind: Exclude<BlockKind, "text" | "table" | "view" | "item" | "unknown"> }
  | { kind: "text"; style: PageTextStyle }
  | { kind: "view"; viewId: string; name: string }
  | { kind: "item"; entityId: string; name: string };

/** A new block as it starts; its words are the person's to write. */
export function newBlock(what: NewBlock, id: string): PageBlock {
  const block = { id, ...PLACED };
  switch (what.kind) {
    case "text":
      return {
        ...block,
        kind: "text",
        style: what.style,
        size: PAGE_TEXT_STYLES[what.style].size,
        color: "text",
        align: "left",
        lines: written(""),
      };
    case "picture":
      return {
        ...block,
        kind: "picture",
        src: "",
        alt: "",
        caption: "",
        fit: "cover",
        height: null,
        corner: 8,
        href: "",
      };
    case "button":
      return {
        ...block,
        kind: "button",
        words: "",
        href: "",
        look: "filled",
        color: "primary",
        align: "left",
        size: 16,
      };
    case "divider":
      return { ...block, kind: "divider", look: "solid", weight: 1 };
    case "quote":
      return {
        ...block,
        kind: "quote",
        lines: written(""),
        by: "",
        look: "line",
        align: "left",
        size: 18,
      };
    case "card":
      return {
        ...block,
        kind: "card",
        title: "",
        lines: written(""),
        look: "box",
        align: "left",
        href: "",
      };
    case "view":
      return {
        ...block,
        kind: "view",
        viewId: what.viewId,
        name: what.name,
        caption: "",
        height: 360,
      };
    case "item":
      return {
        ...block,
        kind: "item",
        entityId: what.entityId,
        name: what.name,
        caption: "",
      };
  }
}

export interface Added {
  page: PageLayout;
  id: string;
}

/** A new block where `target` says; null when there is no room. */
export function addBlock(
  page: PageLayout,
  what: NewBlock,
  target: PageTarget,
  random = Math.random
): Added | null {
  const name = namer(page, random);
  const id = name(what.kind);
  const next = insert(page, [newBlock(what, id)], target, name);
  return next && fits(next) ? { page: next, id } : null;
}

/** A copy is the person's own: two texts never follow one place of a document. */
function copyOf(block: PageBlock, id: string): PageBlock {
  const { source: _source, ...own } = block as TextBlock;
  return { ...structuredClone(own), id } as PageBlock;
}

/** The same block again, right under it. */
export function duplicateBlock(
  page: PageLayout,
  id: string,
  random = Math.random
): Added | null {
  const from = placeOf(page, id);
  if (!from) return null;
  const name = namer(page, random);
  const copy = copyOf(from.block, name(from.block.kind));
  const next = insert(page, [copy], { at: "block", id, side: "below" }, name);
  return next && fits(next) ? { page: next, id: copy.id } : null;
}

export function removeBlocks(
  page: PageLayout,
  ids: readonly string[]
): PageLayout {
  const next = without(page, ids);
  return next === page ? page : tidied(next);
}

/** An empty section after `afterId`; first when it is null. */
export function addSection(
  page: PageLayout,
  afterId: string | null,
  random = Math.random
): Added | null {
  if (page.sections.length >= MAX_SECTIONS) return null;
  const at = page.sections.findIndex((s) => s.id === afterId);
  // As wide as the one before it, so a page keeps its measure.
  const like = page.sections[Math.max(0, at)];
  const id = namer(page, random)("section");
  const sections = [...page.sections];
  sections.splice(at + 1, 0, {
    id,
    fill: "none",
    width: like?.width ?? "narrow",
    top: 48,
    bottom: 48,
    line: false,
    rows: [],
  });
  return { page: { ...page, sections }, id };
}

export function duplicateSection(
  page: PageLayout,
  id: string,
  random = Math.random
): Added | null {
  const at = page.sections.findIndex((s) => s.id === id);
  if (at < 0 || page.sections.length >= MAX_SECTIONS) return null;
  const name = namer(page, random);
  const from = page.sections[at]!;
  const copy: PageSection = {
    ...from,
    id: name("section"),
    rows: from.rows.map((r) => ({
      ...r,
      id: name("row"),
      columns: r.columns.map((c) => ({
        ...c,
        id: name("column"),
        blocks: c.blocks.map((b) => copyOf(b, name(b.kind))),
      })),
    })),
  };
  const sections = [...page.sections];
  sections.splice(at + 1, 0, copy);
  const next = { ...page, sections };
  return fits(next) ? { page: next, id: copy.id } : null;
}

/** The last section stays: a page has one. */
export const removeSection = (page: PageLayout, id: string): PageLayout => {
  const sections = page.sections.filter((s) => s.id !== id);
  return sections.length === 0 || sections.length === page.sections.length
    ? page
    : { ...page, sections };
};

export function moveSection(
  page: PageLayout,
  from: number,
  to: number
): PageLayout {
  const n = page.sections.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return page;
  const sections = [...page.sections];
  const [moved] = sections.splice(from, 1);
  sections.splice(to, 0, moved!);
  return { ...page, sections };
}

// ---------------------------------------------------------------------------
// Widths
// ---------------------------------------------------------------------------

/** The line after column `index` moved by `by` percent of the row; only its two neighbours change. */
export const resizeColumns = (
  page: PageLayout,
  rowId: string,
  index: number,
  by: number
): PageLayout =>
  mapRows(page, (r) => {
    const [a, b] = [r.columns[index], r.columns[index + 1]];
    if (r.id !== rowId || !a || !b) return r;
    const both = a.width + b.width;
    const left =
      Math.round(
        Math.min(both - MIN_COLUMN, Math.max(MIN_COLUMN, a.width + by)) * 10
      ) / 10;
    if (left === a.width) return r;
    const right = Math.round((both - left) * 10) / 10;
    return {
      ...r,
      columns: r.columns.map((c) =>
        c === a ? { ...c, width: left } : c === b ? { ...c, width: right } : c
      ),
    };
  });

/** Every column of the row the same width. */
export const evenColumns = (page: PageLayout, rowId: string): PageLayout =>
  mapRows(page, (r) => {
    if (r.id !== rowId) return r;
    const columns = withWidths(
      r.columns,
      r.columns.map(() => 1)
    );
    return columns.every((c, i) => c === r.columns[i]) ? r : { ...r, columns };
  });

/** These shares of the row, in order; a list of another length changes nothing. */
export const setWidths = (
  page: PageLayout,
  rowId: string,
  widths: readonly number[]
): PageLayout =>
  mapRows(page, (r) => {
    if (r.id !== rowId || widths.length !== r.columns.length) return r;
    const columns = withWidths(r.columns, widths);
    return columns.every((c, i) => c === r.columns[i]) ? r : { ...r, columns };
  });

/**
 * A row in that many columns. Fewer: what stood in the last ones goes under
 * what stays. More: what stands in one column is shared out in order; past
 * that a new column opens on a text to write.
 */
export function setColumns(
  page: PageLayout,
  rowId: string,
  count: number,
  random = Math.random
): PageLayout {
  const name = namer(page, random);
  const next = mapRows(page, (r) => {
    const n = r.columns.length;
    if (r.id !== rowId || n === count || count < 1 || count > MAX_COLUMNS)
      return r;
    if (count < n) {
      const kept = r.columns.slice(0, count);
      const last = kept[count - 1]!;
      kept[count - 1] = {
        ...last,
        blocks: r.columns.slice(count - 1).flatMap((c) => c.blocks),
      };
      return {
        ...r,
        columns: withWidths(
          kept,
          kept.map((c) => c.width)
        ),
      };
    }
    const [only] = r.columns;
    const shared = n === 1 && only!.blocks.length >= count;
    const each = Math.ceil(only!.blocks.length / count);
    const columns = Array.from({ length: count }, (_, i): PageColumn => {
      const column = r.columns[i] ?? {
        id: name("column"),
        width: 100 / n,
        boxed: false,
        blocks: [newBlock({ kind: "text", style: "text" }, name("text"))],
      };
      if (!shared) return column;
      // In order, as even as they go; every column has one at least.
      const from = Math.min(i * each, only!.blocks.length - (count - i));
      const to = Math.min(
        (i + 1) * each,
        only!.blocks.length - (count - i - 1)
      );
      return {
        ...column,
        width: 100 / count,
        blocks: only!.blocks.slice(from, i === count - 1 ? undefined : to),
      };
    });
    return {
      ...r,
      columns: withWidths(
        columns,
        columns.map((c) => c.width)
      ),
    };
  });
  return next === page || !fits(next) ? page : tidied(next);
}

/** The same columns again, right under them. */
export function duplicateRow(
  page: PageLayout,
  rowId: string,
  random = Math.random
): Added | null {
  const name = namer(page, random);
  let id = "";
  const next = withSections(
    page,
    mapSame(page.sections, (s) => {
      const at = s.rows.findIndex((r) => r.id === rowId);
      if (at < 0) return s;
      const from = s.rows[at]!;
      id = name("row");
      const copy: PageRow = {
        ...from,
        id,
        columns: from.columns.map((c) => ({
          ...c,
          id: name("column"),
          blocks: c.blocks.map((b) => copyOf(b, name(b.kind))),
        })),
      };
      return {
        ...s,
        rows: [...s.rows.slice(0, at + 1), copy, ...s.rows.slice(at + 1)],
      };
    })
  );
  return id && fits(next) ? { page: next, id } : null;
}

/** Every section as wide. */
export const setPageWidth = (
  page: PageLayout,
  width: PageSection["width"]
): PageLayout =>
  withSections(
    page,
    mapSame(page.sections, (s) => withFields(s, { width }))
  );

// ---------------------------------------------------------------------------
// A block's look, taken to another
// ---------------------------------------------------------------------------

/** How a block looks, apart from what it says. */
const LOOK: Record<BlockKind, readonly string[]> = {
  text: ["style", "size", "color", "align"],
  table: ["size"],
  picture: ["fit", "height", "corner"],
  button: ["look", "color", "align", "size"],
  divider: ["look", "weight"],
  quote: ["look", "align", "size"],
  card: ["look", "align"],
  view: ["height"],
  item: [],
  unknown: [],
};
const PLACE = ["width", "place", "above", "below"];

/** `from`'s look on another block of its kind; what it says stays its own. */
export const copyLook = (
  page: PageLayout,
  from: PageBlock,
  id: string
): PageLayout =>
  updateBlocks(page, [id], (b) =>
    b.kind === from.kind
      ? withFields(
          b,
          Object.fromEntries(
            [...PLACE, ...LOOK[b.kind]].map((k) => [
              k,
              from[k as keyof PageBlock],
            ])
          ) as Partial<PageBlock>
        )
      : b
  );

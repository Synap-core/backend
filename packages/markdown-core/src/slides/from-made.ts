/**
 * A deck `renderPage` drew, read back as a deck a person can edit.
 *
 * The page, not its document: the document may have moved on, and what a
 * person opens must be the slides they were looking at. The reader knows the
 * markup `renderPage` writes for slides and NOTHING else: a tag it does not
 * know means somebody changed the page by hand, and the answer is null, never
 * a deck with a hole in it. (The caller checks first that nobody has:
 * `isPageEdited`.)
 *
 * Every text remembers the section it came from by that section's own words
 * (`sourceKey`), so it can still be found once it has moved, or the slide has.
 *
 * Nothing here can measure text: places are worked out from how many
 * characters fit a line, and a long slide takes a smaller size.
 *
 * The page may be anybody's text by now, up to 2 MB of it: every scan here
 * reads it once, whatever it holds.
 */

import {
  MAX_SLIDES,
  SLIDE_HEIGHTS,
  SLIDE_WIDTH,
  TEXT_STYLES,
  isId,
  plainRuns,
  type Deck,
  type DeckColor,
  type DeckSize,
  type LineKind,
  type Slide,
  type SlideObject,
  type TextLine,
  type TextMark,
  type TextRun,
  type TextSource,
  type TextStyle,
} from "./model.js";
import { freshId } from "./ops.js";
import type { PageRecipe } from "../made-page/recipe.js";
import type { PageLanguage } from "../made-page/render.js";

// ---------------------------------------------------------------------------
// The markup, as a tree
// ---------------------------------------------------------------------------

interface Tag {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
type Node = Tag | string;

class NotOurs extends Error {}
const notOurs = (): never => {
  throw new NotOurs();
};

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
const unescape = (text: string): string =>
  text.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e]!);

const VOID = new Set(["br", "hr"]);
const CLASSES = new Set([
  "slide",
  "stage",
  "eyebrow",
  "byline",
  "notes",
  "table",
]);

/** An attribute `renderPage` writes; any other is somebody's, and says something a deck would lose. */
function ours(tag: string, name: string, value: string): boolean {
  switch (name) {
    case "class":
      return CLASSES.has(value);
    case "data-slide":
    case "data-block-id":
    case "aria-label":
      return tag === "section" || tag === "aside";
    case "href":
    case "rel":
      return tag === "a";
    case "start":
      return tag === "ol";
    case "style":
      return (
        (tag === "td" || tag === "th") &&
        /^text-align:(left|right|center)$/.test(value)
      );
    default:
      return false;
  }
}
const TOKEN = /<(\/?)([a-z][a-z0-9]*)((?: [a-z-]+(?:="[^"]*")?)*)>|([^<]+)/gy;

/** Deeper than any page `renderPage` draws; past it a reader would run out of stack. */
const MAX_DEEP = 64;

function tree(html: string): Node[] {
  const root: Tag = { tag: "", attrs: {}, children: [] };
  const open: Tag[] = [root];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < html.length) {
    const m = TOKEN.exec(html);
    if (!m) return notOurs();
    const [, closing, name, attributes, text] = m;
    const parent = open[open.length - 1]!;
    if (text !== undefined) parent.children.push(unescape(text));
    else if (closing) {
      if (open.length < 2 || parent.tag !== name) return notOurs();
      open.pop();
    } else {
      const attrs: Record<string, string> = {};
      for (const a of attributes!.matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g))
        if (ours(name!, a[1]!, a[2] ?? "")) attrs[a[1]!] = unescape(a[2] ?? "");
        else return notOurs();
      const tag: Tag = { tag: name!, attrs, children: [] };
      parent.children.push(tag);
      if (!VOID.has(name!)) open.push(tag);
      if (open.length > MAX_DEEP) return notOurs();
    }
  }
  return open.length === 1 ? root.children : notOurs();
}

const isTag = (node: Node | undefined): node is Tag =>
  typeof node === "object" && node !== null;

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const MARKS: Record<string, TextMark> = {
  strong: "bold",
  em: "italic",
  u: "underline",
  del: "strike",
  mark: "highlight",
  code: "code",
};

/** A break in the page's source, and the space around it, shows as one space. */
function unbroken(text: string): string {
  if (!text.includes("\n")) return text;
  const parts = text.split("\n");
  const last = parts.length - 1;
  return parts
    .map((part, i) =>
      i === 0 ? part.trimEnd() : i === last ? part.trimStart() : part.trim()
    )
    .filter((part, i) => part !== "" || i === 0 || i === last)
    .join(" ");
}

function runs(
  nodes: Node[],
  marks: Omit<TextRun, "text"> = {},
  /** A code block's breaks are its own; elsewhere the page shows a space. */
  keepBreaks = false
): TextRun[] {
  return nodes.flatMap((node): TextRun[] => {
    if (!isTag(node))
      return [{ text: keepBreaks ? node : unbroken(node), ...marks }];
    if (node.tag === "br") return [{ text: "\n", ...marks }];
    if (node.tag === "a")
      return runs(node.children, { ...marks, href: node.attrs.href ?? "" });
    const mark = MARKS[node.tag];
    return mark ? runs(node.children, { ...marks, [mark]: true }) : notOurs();
  });
}

const INLINE = new Set([...Object.keys(MARKS), "a", "br"]);
const isInline = (node: Node) => !isTag(node) || INLINE.has(node.tag);

type Table = {
  rows: TextRun[][][];
  align: ("left" | "right" | "center" | null)[];
};
/** What a slide's body holds, in order. */
type Piece = { lines: TextLine[] } | { table: Table };

function table(node: Tag): Table {
  const rows: Tag[] = [];
  const walk = (n: Tag) => {
    for (const child of n.children) {
      if (!isTag(child)) return notOurs();
      if (child.tag === "tr") rows.push(child);
      else walk(child);
    }
  };
  walk(node);
  const side = (cell: Node) => {
    const m = isTag(cell)
      ? /^text-align:(left|right|center)$/.exec(cell.attrs.style ?? "")
      : null;
    return (m?.[1] as "left" | "right" | "center" | undefined) ?? null;
  };
  return {
    rows: rows.map((r) =>
      r.children.map((c) => (isTag(c) ? runs(c.children) : notOurs()))
    ),
    align: (rows[0]?.children ?? []).map(side),
  };
}

function pieces(nodes: Node[]): Piece[] {
  const out: Piece[] = [];
  const line = (l: TextLine) => {
    const last = out[out.length - 1];
    if (last && "lines" in last) last.lines.push(l);
    else out.push({ lines: [l] });
  };
  const list = (node: Tag, level: number) => {
    const kind: LineKind = node.tag === "ol" ? "ol" : "ul";
    let number = Number(node.attrs.start ?? 1);
    for (const item of node.children) {
      if (!isTag(item) || item.tag !== "li") return notOurs();
      let first = true;
      const say = (words: TextRun[]) => {
        line({
          kind,
          runs: words,
          ...(level > 0 ? { level } : {}),
          ...(first ? (kind === "ol" ? { number } : {}) : { bare: true }),
        });
        first = false;
      };
      let loose: Node[] = [];
      const flush = () => {
        if (loose.length > 0) say(runs(loose));
        loose = [];
      };
      for (const child of item.children) {
        if (isInline(child)) {
          loose.push(child);
          continue;
        }
        flush();
        const block = child as Tag;
        if (block.tag === "ul" || block.tag === "ol")
          list(block, Math.min(3, level + 1));
        else if (block.tag === "p" || /^h[2-6]$/.test(block.tag))
          say(runs(block.children));
        else walk([block], "p");
      }
      flush();
      number += 1;
    }
  };
  const walk = (children: Node[], paragraph: LineKind) => {
    for (const node of children) {
      if (!isTag(node)) return notOurs();
      if (node.tag === "p")
        line({ kind: paragraph, runs: runs(node.children) });
      else if (/^h[2-6]$/.test(node.tag))
        line({ kind: "sub", runs: runs(node.children) });
      else if (node.tag === "ul" || node.tag === "ol") list(node, 0);
      else if (node.tag === "blockquote") walk(node.children, "quote");
      else if (node.tag === "pre") {
        const code = node.children[0];
        if (!isTag(code) || code.tag !== "code") return notOurs();
        // Drawn as code already: its words carry no mark of their own.
        line({ kind: "code", runs: runs(code.children, {}, true) });
      } else if (node.tag === "div" && node.attrs.class === "table")
        out.push({ table: table(node) });
      else if (node.tag !== "hr") return notOurs();
    }
  };
  walk(nodes, "p");
  return out;
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

/** About how many characters of a size fit a width. */
const fits = (width: number, size: number) =>
  Math.max(4, Math.floor(width / (size * 0.52)));

function linesTall(
  lines: TextLine[],
  width: number,
  style: TextStyle,
  size: number
) {
  const { leading } = TEXT_STYLES[style];
  return lines.reduce((sum, l) => {
    const room =
      width -
      (l.level ?? 0) * 1.4 * size -
      (/^[uo]l$/.test(l.kind) ? 1.4 * size : 0);
    const rows = plainRuns(l.runs)
      .split("\n")
      .reduce(
        (n, part) => n + Math.max(1, Math.ceil(part.length / fits(room, size))),
        0
      );
    return sum + rows * size * leading + (style === "text" ? size * 0.45 : 0);
  }, 0);
}

function tableTall(t: Table, width: number, size: number) {
  const columns = Math.max(1, t.align.length);
  return t.rows.reduce(
    (sum, row) =>
      sum +
      row.reduce(
        (tall, c) =>
          Math.max(
            tall,
            Math.ceil(plainRuns(c).length / fits(width / columns, size))
          ),
        1
      ) *
        size *
        1.4 +
      size * 0.8,
    0
  );
}

const MARGIN = 70;
const GAP = 24;

/**
 * What names a section of the document: its heading's words, as a slug, and a
 * number when another section before it has the same.
 */
export function sourceKey(heading: string, taken: Map<string, number>): string {
  const slug =
    heading
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 200) || "untitled";
  const n = (taken.get(slug) ?? 0) + 1;
  taken.set(slug, n);
  return n === 1 ? slug : `${slug}-${n}`;
}

export interface MadeDeckInput {
  /** The page as it is stored. */
  html: string;
  title: string;
  recipe: PageRecipe;
  lang: PageLanguage;
}

const BODY = "<body>";
const END = "</body></html>";

/**
 * The deck of a made page, or null when the page is not one `renderPage` drew.
 * It may hold more than a deck can (`readDeck` says so): the caller asks.
 */
export function deckFromMade(input: MadeDeckInput): Deck | null {
  const html = input.html.trimEnd();
  const from = html.indexOf(BODY);
  if (input.recipe.type !== "slides" || from < 0 || !html.endsWith(END))
    return null;
  const body = html.slice(from + BODY.length, -END.length);
  const { template, settings } = input.recipe;
  const size = (settings.size === "4:3" ? "4:3" : "16:9") satisfies DeckSize;
  try {
    const taken = new Map<string, number>();
    const ids = new Set<string>();
    // One past the most a deck holds is enough for its reader to refuse it.
    const nodes = tree(body).slice(0, MAX_SLIDES + 1);
    const slides = nodes.map((node, i): Slide => {
      if (
        !isTag(node) ||
        node.tag !== "section" ||
        !("data-slide" in node.attrs)
      )
        return notOurs();
      const [stage, aside, more] = node.children;
      if (!isTag(stage) || stage.attrs.class !== "stage" || more)
        return notOurs();
      if (aside !== undefined && (!isTag(aside) || aside.tag !== "aside"))
        return notOurs();
      const named = node.attrs["data-block-id"] ?? "";
      const id =
        isId(named) && !ids.has(named)
          ? named
          : freshId("slide", ids);
      ids.add(id);
      return slideOf({
        id,
        first: i === 0,
        stage: stage.children,
        notes: aside
          ? aside.children
              .map((p) => (isTag(p) ? plainRuns(runs(p.children)) : p))
              .join("\n\n")
          : "",
        centred: template === "pitch",
        ruled: template === "status" && i > 0,
        height: SLIDE_HEIGHTS[size],
        taken,
      });
    });
    if (slides.length === 0) return null;
    return {
      kind: "slides",
      version: 1,
      title: input.title,
      lang: input.lang,
      size,
      theme: settings.theme === "ink" ? "ink" : "paper",
      showNotes: settings.notes === true,
      slides,
    };
  } catch (error) {
    if (error instanceof NotOurs) return null;
    throw error;
  }
}

function slideOf(input: {
  id: string;
  first: boolean;
  stage: Node[];
  notes: string;
  centred: boolean;
  ruled: boolean;
  height: number;
  taken: Map<string, number>;
}): Slide {
  const { first, height, centred } = input;
  // What the template adds over the title, the title, and its line under it.
  const rest = [...input.stage];
  const lead = (test: (t: Tag) => boolean): Tag | null =>
    isTag(rest[0]) && test(rest[0]) ? (rest.shift() as Tag) : null;
  const eyebrow = lead((t) => t.attrs.class === "eyebrow");
  const heading = lead((t) => t.tag === (first ? "h1" : "h2"));
  const byline = lead((t) => t.attrs.class === "byline");
  const headingRuns = heading ? runs(heading.children) : [];
  const body = pieces(rest);

  const width = SLIDE_WIDTH - 2 * MARGIN;
  const align = centred ? "center" : "left";
  const section = first
    ? "@title"
    : sourceKey(plainRuns(headingRuns), input.taken);
  const source = (part: TextSource["part"], index = 0) => ({
    source: { section, part, index },
  });

  const objects: SlideObject[] = [];
  const box = (y: number, h: number) => ({
    x: MARGIN,
    y: Math.round(y),
    w: width,
    h: Math.max(8, Math.round(h)),
    rot: 0,
    opacity: 100,
  });
  const text = (
    y: number,
    style: TextStyle,
    size: number,
    lines: TextLine[],
    more: { color?: DeckColor; align?: "left" | "center"; source?: TextSource }
  ): number => {
    const h = linesTall(lines, width, style, size);
    objects.push({
      id: `text-${objects.length + 1}`,
      kind: "text",
      style,
      size,
      color: more.color ?? "text",
      align: more.align ?? align,
      lines,
      ...box(y, h),
      ...(more.source ? { source: more.source } : {}),
    });
    return h;
  };

  const p = (r: TextRun[]): TextLine[] => [{ kind: "p", runs: r }];
  const headStyle: TextStyle = first ? "title" : "heading";
  const small = (tag: Tag | null) => (tag ? p(runs(tag.children)) : null);
  const over = small(eyebrow);
  const under = small(byline);
  const headLines = p(headingRuns);
  const headSize = TEXT_STYLES[headStyle].size;

  const bodyTall = (size: number) =>
    body.reduce(
      (sum, piece) =>
        sum +
        ("table" in piece
          ? tableTall(piece.table, width, size)
          : linesTall(piece.lines, width, "text", size)) +
        GAP,
      -GAP
    );
  const headTall =
    (over ? 28 : 0) +
    (heading ? linesTall(headLines, width, headStyle, headSize) : 0) +
    (under ? 32 : 0);
  // The largest size that lets the whole slide fit; past the smallest, the
  // words run on and the person sees it.
  const room = height - 2 * 48 - headTall - (heading ? GAP : 0);
  let size = 22;
  while (body.length > 0 && size > 11 && bodyTall(size) > room) size -= 1;

  const all =
    headTall + (body.length > 0 ? bodyTall(size) + (heading ? GAP : 0) : 0);
  let y = input.ruled ? 48 : Math.max(48, (height - all) / 2);
  if (over) {
    text(y, "small", TEXT_STYLES.small.size, over, { color: "muted" });
    y += 28;
  }
  if (heading) y += text(y, headStyle, headSize, headLines, source("title"));
  if (under) {
    text(y + 8, "small", TEXT_STYLES.small.size, under, { color: "muted" });
    y += 32;
  }
  if (input.ruled && heading)
    objects.push({
      id: `shape-${objects.length + 1}`,
      kind: "shape",
      shape: "line",
      color: "soft",
      ...box(y + 4, 8),
    });
  if (heading) y += input.ruled ? GAP + 8 : GAP;
  let index = 0;
  for (const piece of body) {
    const from = source("body", index);
    index += 1;
    if ("table" in piece) {
      const h = tableTall(piece.table, width, size);
      objects.push({
        id: `table-${objects.length + 1}`,
        kind: "table",
        size,
        ...piece.table,
        ...box(y, h),
        ...from,
      });
      y += h + GAP;
      continue;
    }
    // A list reads from the left, whatever the template.
    const listed = piece.lines.some((l) => l.kind === "ul" || l.kind === "ol");
    y +=
      text(y, "text", size, piece.lines, {
        ...from,
        ...(listed ? { align: "left" as const } : {}),
      }) + GAP;
  }
  return { id: input.id, objects, notes: input.notes };
}

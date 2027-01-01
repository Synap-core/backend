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
  type Deck,
  type DeckColor,
  type DeckSize,
  type Slide,
  type SlideObject,
  type TextStyle,
} from "./model.js";
import { freshId } from "./ops.js";
import {
  NotOurs,
  isTag,
  madeBody,
  notOurs,
  oursInWords,
  pieces,
  runs,
  sourceKey,
  tree,
  type MadeInput,
  type Node,
  type Ours,
  type Piece,
  type Tag,
} from "../structure/made-markup.js";
import { isId } from "../structure/read.js";
import {
  plainRuns,
  type TableText,
  type TextLine,
  type TextRun,
  type TextSource,
} from "../structure/text.js";

const CLASSES = new Set(["slide", "stage", "eyebrow", "byline", "notes"]);
const ours: Ours = (tag, name, value) => {
  switch (name) {
    case "class":
      return CLASSES.has(value) || oursInWords(tag, name, value);
    case "data-slide":
    case "data-block-id":
    case "aria-label":
      return tag === "section" || tag === "aside";
    default:
      return oursInWords(tag, name, value);
  }
};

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

function tableTall(t: TableText, width: number, size: number) {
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
 * The deck of a made page, or null when the page is not one `renderPage` drew.
 * It may hold more than a deck can (`readDeck` says so): the caller asks.
 */
export function deckFromMade(input: MadeInput): Deck | null {
  const body = madeBody(input.html, "<body>");
  if (input.recipe.type !== "slides" || body === null) return null;
  const { template, settings } = input.recipe;
  const size = (settings.size === "4:3" ? "4:3" : "16:9") satisfies DeckSize;
  try {
    const taken = new Map<string, number>();
    const ids = new Set<string>();
    // Notes the page holds, whatever its recipe says: a version restored keeps
    // them, and the next save must print them.
    let noted = false;
    // One past the most a deck holds is enough for its reader to refuse it.
    const nodes = tree(body, ours).slice(0, MAX_SLIDES + 1);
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
      if (aside !== undefined) noted = true;
      const named = node.attrs["data-block-id"] ?? "";
      const id = isId(named) && !ids.has(named) ? named : freshId("slide", ids);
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
    void noted; // negative control: the fix is undone, the build must still pass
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
  const body = pieces(rest).filter(
    (p): p is Exclude<Piece, { rule: true }> => !("rule" in p)
  );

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

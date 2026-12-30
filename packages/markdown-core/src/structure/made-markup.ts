/**
 * The markup `renderPage` writes, read back as words: what a made deck
 * (`../slides/from-made.ts`) and a made page (`../page-layout/from-made.ts`)
 * are both read with. It knows that markup and NOTHING else: a tag or an
 * attribute it does not know means somebody changed the page by hand
 * (`NotOurs`), never something quietly left out.
 *
 * The page may be anybody's text by now, up to 2 MB of it: every scan here
 * reads it once, whatever it holds.
 */

import type { PageRecipe } from "../made-page/recipe.js";
import type { PageLanguage } from "../made-page/render.js";
import type {
  LineKind,
  TableText,
  TextLine,
  TextMark,
  TextRun,
} from "./text.js";

// ---------------------------------------------------------------------------
// The markup, as a tree
// ---------------------------------------------------------------------------

export interface Tag {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
export type Node = Tag | string;

export class NotOurs extends Error {}
export const notOurs = (): never => {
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

/** Whether `renderPage` writes this attribute there; any other is somebody's, and says something that would be lost. */
export type Ours = (tag: string, name: string, value: string) => boolean;

/** The attributes of the words themselves, in a deck and in a page. */
export const oursInWords: Ours = (tag, name, value) => {
  switch (name) {
    case "class":
      return tag === "div" && value === "table";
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
};
const TOKEN = /<(\/?)([a-z][a-z0-9]*)((?: [a-z-]+(?:="[^"]*")?)*)>|([^<]+)/gy;

/** Deeper than any page `renderPage` draws; past it a reader would run out of stack. */
const MAX_DEEP = 64;

export function tree(html: string, ours: Ours): Node[] {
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

export const isTag = (node: Node | undefined): node is Tag =>
  typeof node === "object" && node !== null;

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const MARKS = new Map<string, TextMark>(
  Object.entries({
    strong: "bold",
    em: "italic",
    u: "underline",
    del: "strike",
    mark: "highlight",
    code: "code",
  } as const)
);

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

export function runs(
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
    const mark = MARKS.get(node.tag);
    return mark ? runs(node.children, { ...marks, [mark]: true }) : notOurs();
  });
}

const INLINE = new Set([...MARKS.keys(), "a", "br"]);
const isInline = (node: Node) => !isTag(node) || INLINE.has(node.tag);

/** What a body holds, in order. A `rule` is a line across it. */
export type Piece =
  { lines: TextLine[] } | { table: TableText } | { rule: true };

function table(node: Tag): TableText {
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

/** `rules`: say where a line stands across the body, which then parts the text around it. */
export function pieces(nodes: Node[], rules = false): Piece[] {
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
      else if (rules) out.push({ rule: true });
    }
  };
  walk(nodes, "p");
  return out;
}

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

export interface MadeInput {
  /** The page as it is stored. */
  html: string;
  title: string;
  recipe: PageRecipe;
  lang: PageLanguage;
}

const END = "</body></html>";

/** What stands between `body` (the tag as it is written) and the page's end; null when they are not there. */
export function madeBody(stored: string, body: string): string | null {
  const html = stored.trimEnd();
  const from = html.indexOf(body);
  return from < 0 || !html.endsWith(END)
    ? null
    : html.slice(from + body.length, -END.length);
}

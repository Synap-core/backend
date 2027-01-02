/**
 * MAKE A PAGE FROM A DOCUMENT: the template fill (founder decision "plain
 * template fill by default, no AI"), for the two types (`./recipe.ts`), and
 * the same page on paper (`forPaper`), which is what its PDF is made from.
 *
 * `renderPage` is PURE and DETERMINISTIC: the same markdown, title, recipe
 * and variables always give the same bytes. No clock, no random id, no
 * network. The pod stores what it returns; pod admin's panel previews with it.
 *
 * The markdown is read by the pod's one pipeline (`parseMarkdown`)
 * and drawn node by node into HTML the template owns. NOTHING of the source is
 * ever copied through as markup:
 *   - every text, attribute and code span is escaped (`esc`);
 *   - a raw `html` node in the markdown is shown as text, never as tags;
 *   - a link keeps its address only when it is http(s), mailto, a pod path
 *     (`/open/…`) or an in-page anchor; any other scheme drops the link and
 *     keeps its words;
 *   - an image is never fetched (the frame blocks every network load): its
 *     alt text is shown;
 *   - the page carries no `<script>`, no CDN, no `@import`, no `url()`.
 *
 * A page draws ONLY with the `--synap-*` tokens the host injects (skill
 * `system/surfaces/html`): no colour is written here, and `html`/`body` stay
 * unpainted so the host gives the reader's surface, text colour and font. The
 * one exception is the `ink` theme: the same two tokens, swapped. A size
 * carries a plain fallback, for a reader that has no tokens (the PDF engine).
 *
 * Callers hand in READABLE markdown (`readableMarkdown`: every embed already
 * replaced by its fallback sentence), since a page cannot run a pod embed.
 *
 * Blocks are addressable (`data-block-id`, `data-slide`) so one section can
 * be replaced later by `replace_block` without rewriting the page.
 */

import { flattenInlineMarkers } from "../markers.js";
import { parseMarkdown } from "../processor.js";
import { titleFromSectionAttributes } from "../section-title.js";
import { esc, safeHref } from "./escape.js";
import type {
  PageRecipe,
  PageSettings,
  PageTemplate,
  PageType,
} from "./recipe.js";

/** What the document says about itself, that a template may show. */
export interface PageVariables {
  /** Who wrote the document; null when nobody can be named. */
  owner: string | null;
  /** When the document last changed (ISO); null when unknown. */
  date: string | null;
}

/** The names a document's text may hold as `{{name}}`. */
export const PAGE_VARIABLES = ["title", "owner", "date"] as const;

export interface RenderPageInput {
  /** The document's title: the page's name, and its h1 when the body has none. */
  title: string;
  /** READABLE markdown (embeds already replaced by their fallback). */
  markdown: string;
  recipe: PageRecipe;
  variables?: PageVariables;
  /** The language of the words the template adds, and the page's `lang`. */
  lang?: PageLanguage;
}

/** The languages a template's own words exist in. DRAFT French. */
const WORDS = {
  en: {
    report: "Report",
    update: "Update",
    status: "Status",
    memo: "Memo",
    recap: "Recap",
    contents: "Contents",
    notes: "Notes",
    from: "From",
    date: "Date",
  },
  fr: {
    report: "Rapport",
    update: "Point d’étape",
    status: "Avancement",
    memo: "Mémo",
    recap: "Récapitulatif",
    contents: "Sommaire",
    notes: "Notes",
    from: "De",
    date: "Date",
  },
} as const;
export type PageLanguage = keyof typeof WORDS;

export function isPageLanguage(value: unknown): value is PageLanguage {
  return value === "en" || value === "fr";
}

/** A variable's date as a page writes it ("26 Dec 2026"); null when unreadable. */
export function pageDate(
  iso: string | null,
  lang: PageLanguage = "en"
): string | null {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime())
    ? new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(at)
    : null;
}

// ---------------------------------------------------------------------------
// Escaping and addresses
// ---------------------------------------------------------------------------

export { esc, safeHref };

// ---------------------------------------------------------------------------
// mdast, as much of it as the template reads
// ---------------------------------------------------------------------------

export interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  alt?: string | null;
  align?: Array<"left" | "right" | "center" | null>;
  /** A directive's name and attributes. */
  name?: string;
  attributes?: Record<string, string>;
  children?: MdNode[];
}

export const kids = (node: MdNode): MdNode[] => node.children ?? [];

export function inline(nodes: MdNode[]): string {
  return nodes.map(inlineOne).join("");
}

function inlineOne(node: MdNode): string {
  switch (node.type) {
    case "text":
      return esc(flattenInlineMarkers(node.value ?? ""));
    case "strong":
      return `<strong>${inline(kids(node))}</strong>`;
    case "emphasis":
      return `<em>${inline(kids(node))}</em>`;
    case "delete":
      return `<del>${inline(kids(node))}</del>`;
    case "mark":
      return `<mark>${inline(kids(node))}</mark>`;
    case "underline":
      return `<u>${inline(kids(node))}</u>`;
    case "inlineCode":
    case "inlineMath":
      return `<code>${esc(node.value ?? "")}</code>`;
    case "break":
      return "<br>";
    case "link": {
      const href = safeHref(node.url ?? "");
      const body = inline(kids(node));
      return href === null
        ? body
        : `<a href="${esc(href)}" rel="noopener noreferrer">${body}</a>`;
    }
    case "image":
      // Never fetched: the page runs with every network load blocked.
      return node.alt ? `<em>${esc(node.alt)}</em>` : "";
    case "html":
      // Raw markup in the source is words, not tags.
      return esc(node.value ?? "");
    case "textColor":
    case "linkReference":
      return inline(kids(node));
    default:
      // Footnote references, text directives and the like: their children's
      // words when they have any, else nothing.
      return node.children ? inline(kids(node)) : "";
  }
}

function plain(nodes: MdNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === "text") return flattenInlineMarkers(n.value ?? "");
      if (n.type === "inlineCode" || n.type === "inlineMath")
        return n.value ?? "";
      if (n.type === "image") return n.alt ?? "";
      if (n.type === "break") return " ";
      return n.children ? plain(kids(n)) : "";
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function block(node: MdNode): string {
  switch (node.type) {
    case "heading": {
      // The page owns h1 (its title); a body heading never outranks it.
      const level = Math.min(6, Math.max(2, node.depth ?? 2));
      return `<h${level}>${inline(kids(node))}</h${level}>`;
    }
    case "paragraph":
      return `<p>${inline(kids(node))}</p>`;
    case "blockquote":
      return `<blockquote>${blocks(kids(node))}</blockquote>`;
    case "code":
      return `<pre><code>${esc(node.value ?? "")}</code></pre>`;
    case "math":
      return `<pre><code>${esc(node.value ?? "")}</code></pre>`;
    case "thematicBreak":
      return "<hr>";
    case "list": {
      const tag = node.ordered ? "ol" : "ul";
      const start =
        node.ordered && typeof node.start === "number" && node.start !== 1
          ? ` start="${Math.trunc(node.start)}"`
          : "";
      return `<${tag}${start}>${kids(node).map(listItem).join("")}</${tag}>`;
    }
    case "table":
      return table(node);
    case "html":
      return `<p>${esc(node.value ?? "")}</p>`;
    case "containerDirective":
      // A layout or section marker: its content, not its fence.
      return blocks(kids(node));
    case "definition":
    case "footnoteDefinition":
    case "leafDirective":
    case "yaml":
      return "";
    default:
      return node.children ? blocks(kids(node)) : "";
  }
}

export function blocks(nodes: MdNode[]): string {
  return nodes.map(block).join("");
}

function listItem(node: MdNode): string {
  const box =
    node.checked === true ? "[x] " : node.checked === false ? "[ ] " : "";
  // A tight item is its text; a loose one keeps its paragraphs.
  const children = kids(node);
  const body =
    children.length === 1 && children[0]!.type === "paragraph"
      ? inline(kids(children[0]!))
      : blocks(children);
  return `<li>${box ? esc(box) : ""}${body}</li>`;
}

function table(node: MdNode): string {
  const rows = kids(node);
  const align = node.align ?? [];
  const cell = (tag: "th" | "td", c: MdNode, i: number) => {
    const a = align[i];
    const style = a ? ` style="text-align:${a}"` : "";
    return `<${tag}${style}>${inline(kids(c))}</${tag}>`;
  };
  const row = (tag: "th" | "td", r: MdNode) =>
    `<tr>${kids(r)
      .map((c, i) => cell(tag, c, i))
      .join("")}</tr>`;
  const [head, ...body] = rows;
  if (!head) return "";
  return `<div class="table"><table><thead>${row("th", head)}</thead><tbody>${body
    .map((r) => row("td", r))
    .join("")}</tbody></table></div>`;
}

/** `{{owner}}` in the text becomes the value; a name with no value stays as written. */
function fill(text: string, values: Record<string, string | null>): string {
  return text.replace(
    /\{\{ ?(title|owner|date) ?\}\}/g,
    (whole, name: string) => values[name] ?? whole
  );
}

export function fillNodes(node: MdNode, values: Record<string, string | null>) {
  if (node.type === "text") node.value = fill(node.value ?? "", values);
  for (const child of kids(node)) fillNodes(child, values);
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

interface Section {
  /** The h2 that opens it; null for what comes before the first one. */
  heading: MdNode | null;
  body: MdNode[];
}

export const isTopHeading = (node: MdNode) =>
  node.type === "heading" && (node.depth ?? 6) <= 2;
const isSectionBlock = (node: MdNode) =>
  node.type === "containerDirective" && node.name === "synap-section";

/**
 * The body's own title and its sections: one per top-level heading and one per
 * `::::synap-section` block (a generated report has no other boundary).
 *
 * Not `segmentSlides`: once a document has one section block, that ladder
 * keeps the first block's preamble as ONE slide and leaves out whatever stands
 * between or after the blocks. A made page may leave no text out, so both
 * boundaries hold together here. Its fallback for a deck with neither (cut at
 * each `---`) is kept, for slides only.
 */
function outline(root: MdNode, fallbackTitle: string, type: PageType) {
  let nodes = kids(root);
  let title = fallbackTitle.trim();
  const first = nodes[0];
  if (first && first.type === "heading" && first.depth === 1) {
    // The document's own h1 names the page (it is usually the title itself).
    title = plain(kids(first)) || title;
    nodes = nodes.slice(1);
  }
  const atBreaks =
    type === "slides" &&
    !nodes.some((n) => isTopHeading(n) || isSectionBlock(n));
  const sections: Section[] = [{ heading: null, body: [] }];
  const take = (node: MdNode) => {
    if (isTopHeading(node)) sections.push({ heading: node, body: [] });
    else if (atBreaks && node.type === "thematicBreak")
      sections.push({ heading: null, body: [] });
    else sections[sections.length - 1]!.body.push(node);
  };
  let afterBlock = false;
  for (const node of nodes) {
    if (isSectionBlock(node)) {
      const inner = kids(node);
      // Its first heading names it, wherever it stands; with none, what the
      // block says about itself (`segmentSlides`' own rule).
      const named = inner.find((n) => n.type === "heading");
      sections.push({
        heading: named ?? {
          type: "heading",
          depth: 2,
          children: [
            {
              type: "text",
              value: titleFromSectionAttributes(
                node.attributes ?? {},
                sections.length - 1
              ),
            },
          ],
        },
        body: [],
      });
      inner.filter((n) => n !== named).forEach(take);
      afterBlock = true;
      continue;
    }
    // Text after a block is not the block's.
    if (afterBlock && !isTopHeading(node))
      sections.push({ heading: null, body: [] });
    afterBlock = false;
    take(node);
  }
  const lead = sections[0]!;
  // Nothing under a break, or before the first section: no empty section.
  const rest = sections.filter((s) => s.heading || s.body.length > 0);
  return { title: title || "Untitled", lead, sections: rest };
}

const sectionId = (n: number) => `section-${n}`;

function headingHtml(section: Section, n: number): string {
  return section.heading
    ? `<h2 id="${sectionId(n)}">${inline(kids(section.heading))}</h2>`
    : "";
}

// ---------------------------------------------------------------------------
// The styles
// ---------------------------------------------------------------------------

const SIZE = {
  sm: "var(--synap-text-sm,.875rem)",
  md: "var(--synap-text-md,1rem)",
  lg: "var(--synap-text-lg,1.125rem)",
  xl: "var(--synap-text-xl,1.375rem)",
  x2: "var(--synap-text-2xl,1.75rem)",
  x3: "var(--synap-text-3xl,2.125rem)",
  x4: "var(--synap-text-4xl,2.625rem)",
  x5: "var(--synap-text-5xl,3.25rem)",
} as const;

const RULE = "1px solid var(--synap-border-color)";

const BASE_CSS = `
*{box-sizing:border-box}
h1,h2,h3,h4,h5,h6{font-family:var(--synap-font-heading);font-weight:var(--synap-weight-semibold,600);line-height:var(--synap-leading-tight,1.25);margin:0 0 var(--synap-space-150,.75rem)}
h1{font-size:${SIZE.x3}}
h2{font-size:${SIZE.xl}}
h3{font-size:${SIZE.lg}}
p,ul,ol,blockquote,pre,.table{margin:0 0 var(--synap-space-200,1rem)}
ul,ol{padding-left:var(--synap-space-300,1.5rem)}
li{margin-bottom:var(--synap-space-050,.25rem)}
a{color:var(--synap-primary)}
hr{border:0;border-top:${RULE};margin:var(--synap-space-300,1.5rem) 0}
blockquote{border-left:3px solid var(--synap-border-color);padding-left:var(--synap-space-200,1rem);color:var(--synap-muted)}
code,pre{font-family:var(--synap-font-mono)}
code{background:var(--synap-background-surface);border-radius:var(--synap-radius-xs);padding:0 var(--synap-space-050,.25rem)}
pre{background:var(--synap-background-surface);border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem);overflow:auto}
pre code{background:none;padding:0}
mark{background:var(--synap-primary-light);color:inherit}
.table{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:${RULE};padding:var(--synap-space-075,.5rem) var(--synap-space-100,.75rem);text-align:left;vertical-align:top}
th{font-weight:var(--synap-weight-semibold,600)}
.eyebrow,.byline{color:var(--synap-muted);font-size:${SIZE.sm};margin:0 0 var(--synap-space-100,.5rem)}
.byline{margin:var(--synap-space-100,.5rem) 0 0}
.cover{border-bottom:${RULE};padding-bottom:var(--synap-space-300,1.5rem);margin-bottom:var(--synap-space-300,1.5rem)}
.cover h1{font-size:${SIZE.x4};margin:0}
nav.contents{margin-bottom:var(--synap-space-400,2rem)}
nav.contents p{color:var(--synap-muted);font-size:${SIZE.sm};margin-bottom:var(--synap-space-075,.5rem)}
nav.contents ol{margin:0}
`;

/** `ink`: the reader's text colour and surface, swapped, on `where`. */
const inkCss = (where: string) => `
${where}{background:var(--synap-text);color:var(--synap-background)}
${where} :is(a,blockquote,.eyebrow,.byline,nav.contents p){color:inherit}
${where} :is(code,pre,mark){background:none;border:1px solid currentColor}
${where} pre code{border:0}
`;

/** What each template adds to a flowing page. */
const TEMPLATE_CSS: Partial<Record<PageTemplate, string>> = {
  report: `
main{counter-reset:part}
section.part{counter-increment:part;margin-top:var(--synap-space-400,2rem)}
section.part>h2{border-bottom:${RULE};padding-bottom:var(--synap-space-075,.5rem)}
section.part>h2::before{content:counter(part) ". ";color:var(--synap-muted)}
@media print{section.part>h2{break-after:avoid-page}}
`,
  update: `
section.part{border-top:${RULE};padding-top:var(--synap-space-200,1rem);margin-top:var(--synap-space-200,1rem)}
section.part>h2{font-size:${SIZE.lg}}
section.opening>p{font-size:${SIZE.lg}}
`,
  onepager: `
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:var(--synap-space-300,1.5rem);align-items:start}
main>:is(header,h1,nav,section.opening){grid-column:1/-1;margin-bottom:0}
section.opening>p{font-size:${SIZE.lg}}
section.part{border:${RULE};border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem)}
section.part>h2{font-size:${SIZE.lg}}
`,
  memo: `
header.memo{border-bottom:${RULE};margin-bottom:var(--synap-space-300,1.5rem)}
header.memo dl{display:grid;grid-template-columns:max-content 1fr;gap:var(--synap-space-050,.25rem) var(--synap-space-200,1rem);margin:0 0 var(--synap-space-200,1rem)}
header.memo dt{color:var(--synap-muted)}
header.memo dd{margin:0}
h2{font-size:${SIZE.lg}}
`,
  brief: `
.columns{columns:2 18rem;column-gap:var(--synap-space-400,2rem)}
.columns h2{font-size:${SIZE.lg};break-after:avoid}
`,
};

const WIDTH: Record<string, string> = { narrow: "46rem", wide: "72rem" };

const flowCss = (width: string) => `
main{max-width:${WIDTH[width]};margin:0 auto;padding:var(--synap-space-600,3rem) var(--synap-space-200,1rem)}
section>h2{margin-top:var(--synap-space-400,2rem)}
section.part>h2{margin-top:0}
`;

const SLIDE_SIZE: Record<string, { ratio: string; page: string }> = {
  "16:9": { ratio: "16/9", page: "13.333in 7.5in" },
  "4:3": { ratio: "4/3", page: "10in 7.5in" },
};

const slidesCss = (size: string) => {
  const { ratio, page } = SLIDE_SIZE[size]!;
  return `
html{scroll-snap-type:y proximity}
section.slide{min-height:100vh;scroll-snap-align:start;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--synap-space-100,.75rem);padding:var(--synap-space-200,1rem)}
.stage{width:min(100%,calc((100vh - 2rem)*${ratio}));aspect-ratio:${ratio};overflow:auto;display:flex;flex-direction:column;justify-content:safe center;padding:var(--synap-space-600,3rem) var(--synap-space-800,4rem);border:${RULE};border-radius:var(--synap-radius-card)}
.stage>*{max-width:60rem;width:100%;margin-left:auto;margin-right:auto}
.stage h1{font-size:${SIZE.x5}}
.stage h2{font-size:${SIZE.x3};margin-bottom:var(--synap-space-300,1.5rem)}
.stage h3{font-size:${SIZE.xl}}
.stage :is(p,li){font-size:${SIZE.lg}}
.stage .byline{font-size:${SIZE.md}}
aside.notes{width:min(100%,60rem);color:var(--synap-muted);font-size:${SIZE.sm}}
aside.notes p{margin:0}
@media (max-width:40rem){.stage{aspect-ratio:auto;width:100%;padding:var(--synap-space-300,1.5rem) var(--synap-space-200,1rem)}.stage h1{font-size:${SIZE.x3}}.stage h2{font-size:${SIZE.x2}}}
@page{size:${page};margin:0}
@media print{section.slide{break-after:page;min-height:0;padding:0}.stage{width:100%;border:0;border-radius:0}}
`;
};

const DECK_CSS: Partial<Record<PageTemplate, string>> = {
  pitch: `
.stage{text-align:center}
.stage :is(ul,ol){width:fit-content;text-align:left}
`,
  status: `
.stage{justify-content:flex-start}
.stage h2{border-bottom:${RULE};padding-bottom:var(--synap-space-100,.5rem)}
`,
};

const PAPER: Record<string, { size: string; width: string; height: string }> = {
  a4: { size: "A4 portrait", width: "210mm", height: "297mm" },
  "a4-landscape": { size: "A4 landscape", width: "297mm", height: "210mm" },
  letter: { size: "letter portrait", width: "8.5in", height: "11in" },
  "letter-landscape": {
    size: "letter landscape",
    width: "11in",
    height: "8.5in",
  },
};

/** A sheet's size on screen, in CSS pixels. */
export function sheetSize(paper: PageSettings): {
  width: number;
  height: number;
} {
  const sheet = PAPER[String(paper.paper)]!;
  const px = (size: string) =>
    Math.ceil((parseFloat(size) * 96) / (size.endsWith("mm") ? 25.4 : 1));
  return { width: px(sheet.width), height: px(sheet.height) };
}

/** The margin around a sheet's text. */
export const MARGIN: Record<string, string> = {
  narrow: "12mm",
  normal: "20mm",
  wide: "32mm",
};

/** What the paper's `header` puts at the top of every page. */
export const hasTitle = ({ header }: PageSettings) =>
  header === "title" || header === "both";
export const hasNumbers = ({ header }: PageSettings) =>
  header === "numbers" || header === "both";

/** Text as a CSS string: every character that is not plain is an escape. */
function cssString(text: string): string {
  return `"${[...text]
    .map((c) =>
      /[A-Za-z0-9 ]/.test(c) ? c : `\\${c.codePointAt(0)!.toString(16)} `
    )
    .join("")}"`;
}

/**
 * A sheet on screen; on paper the browser's or the engine's own pages, with
 * the running header and the page numbers in the margin of every page.
 */
function paperCss(settings: PageSettings, title: string): string {
  const paper = PAPER[String(settings.paper)]!;
  const margin = MARGIN[String(settings.margins)]!;
  // Both are always said: a page already on paper has its own to put out.
  const boxes =
    `@top-left{content:${hasTitle(settings) ? cssString(title) : "none"}}` +
    `@top-right{content:${hasNumbers(settings) ? "counter(page)" : "none"}}`;
  return `
main{width:min(100%,${paper.width});max-width:none;min-height:${paper.height};margin:var(--synap-space-200,1rem) auto;padding:${margin};border:${RULE};position:relative}
section>h2{margin-top:var(--synap-space-300,1.5rem)}
.running{position:absolute;top:calc(${margin}/3);left:${margin};right:${margin};display:flex;justify-content:space-between;color:var(--synap-muted);font-size:${SIZE.sm}}
@page{size:${paper.size};margin:${margin};${boxes}}
@media print{main{width:auto;min-height:0;margin:0;padding:0;border:0}.running{display:none}}
`;
}

// ---------------------------------------------------------------------------
// The bodies
// ---------------------------------------------------------------------------

type Outline = ReturnType<typeof outline>;

interface Facts {
  recipe: PageRecipe;
  words: (typeof WORDS)[PageLanguage];
  /** Null unless the recipe asks for them, or when nobody can be named. */
  owner: string | null;
  date: string | null;
}

/** The template's own name over the title, for the templates that say it. */
function eyebrow({ recipe: { template }, words }: Facts): string {
  return template === "report" || template === "update" || template === "status"
    ? `<p class="eyebrow">${words[template]}</p>`
    : "";
}

function byline({ owner, date }: Facts): string {
  const words = [owner, date].filter(Boolean).join(" · ");
  return words ? `<p class="byline">${esc(words)}</p>` : "";
}

const cover = (o: Outline, facts: Facts) =>
  `<header class="cover">${eyebrow(facts)}<h1>${esc(o.title)}</h1>${byline(facts)}</header>`;

/** In-page links to the named sections; nothing for fewer than two. */
function contents(o: Outline, { words }: Facts): string {
  const items = o.sections.flatMap((s, i) =>
    s.heading
      ? [
          `<li><a href="#${sectionId(i + 1)}">${inline(kids(s.heading))}</a></li>`,
        ]
      : []
  );
  return items.length >= 2
    ? `<nav class="contents" aria-label="${words.contents}"><p>${words.contents}</p><ol>${items.join("")}</ol></nav>`
    : "";
}

function sectionsHtml(o: Outline, template: PageTemplate): string {
  return o.sections
    .map((s, i) => {
      const n = i + 1;
      // The lead (before the first h2) is an opening, not a part.
      const cls =
        template === "blank"
          ? ""
          : ` class="${s.heading ? "part" : "opening"}"`;
      return `<section${cls} data-block-id="${sectionId(n)}">${headingHtml(s, n)}${blocks(s.body)}</section>`;
    })
    .join("");
}

/** A memo opens with its facts, not a cover. */
function memoHead(o: Outline, { words, owner, date }: Facts): string {
  const row = (term: string, value: string | null) =>
    value ? `<dt>${term}</dt><dd>${esc(value)}</dd>` : "";
  return `<header class="memo"><p class="eyebrow">${words.memo}</p><h1>${esc(o.title)}</h1>${owner || date ? `<dl>${row(words.from, owner)}${row(words.date, date)}</dl>` : ""}</header>`;
}

function bodyPage(o: Outline, facts: Facts): string {
  const { template, settings } = facts.recipe;
  const head =
    settings.cover === "none"
      ? `<h1>${esc(o.title)}</h1>`
      : template === "memo"
        ? memoHead(o, facts)
        : cover(o, facts);
  const sections = sectionsHtml(o, template);
  return `<main>${head}${settings.contents ? contents(o, facts) : ""}${template === "brief" ? `<div class="columns">${sections}</div>` : sections}</main>`;
}

/**
 * A page on paper: Synap's light values on white, whoever prints and whatever
 * their console wears. The preview and the PDF both draw with these, so they
 * are the same sheet. The fonts are ones a computer and the pod's browser both
 * have, or have of the same widths. Every value a page draws with is here
 * (`print.test.ts`).
 */
const PRINT_CSS = `
:root{--synap-text:#1f1b17;--synap-muted:#685f54;--synap-background:#fff;--synap-background-surface:#f7f3ea;--synap-border-color:rgba(50,38,22,.18);--synap-primary:#a86e2e;--synap-primary-light:rgba(168,110,46,.14);--synap-font-body:Helvetica,Arial,"Liberation Sans",sans-serif;--synap-font-heading:Georgia,"Times New Roman",serif;--synap-font-mono:Menlo,"Liberation Mono",monospace;--synap-weight-semibold:600;--synap-leading-tight:1.2;--synap-radius-card:8px;--synap-radius-xs:4px;--synap-space-050:4px;--synap-space-075:6px;--synap-space-100:8px;--synap-space-150:12px;--synap-space-200:16px;--synap-space-300:24px;--synap-space-400:32px;--synap-space-600:48px;--synap-space-800:64px;--synap-text-sm:13px;--synap-text-md:15px;--synap-text-lg:17px;--synap-text-xl:20px;--synap-text-2xl:24px;--synap-text-3xl:28px;--synap-text-4xl:34px;--synap-text-5xl:48px}
:where(html){background:#fff;color:var(--synap-text);font-family:var(--synap-font-body)}
:where(body){margin:0}
`;

const RUNNING = '<div class="running">';

/**
 * A page as its PDF is made from: the page AS IT IS STORED, so what somebody
 * changed by hand is in it, laid out for `paper` (`PAGE_PAPER`). On screen it
 * is one sheet; where it breaks is the browser's to say (`print.ts`). `paper`
 * null: slides, each its own sheet, only in the colours of print.
 *
 * Its style comes after the page's own, so it decides. A page already on
 * paper (one of the PDFs of Dec 2026) takes the new paper instead of its own.
 */
export function forPaper(
  html: string,
  paper: PageSettings | null,
  title: string
): string {
  const style = `<style>${PRINT_CSS}${paper ? paperCss(paper, title) : ""}</style>`;
  const running =
    !paper || paper.header === "none"
      ? ""
      : `${RUNNING}<span>${hasTitle(paper) ? esc(title) : ""}</span><span>${hasNumbers(paper) ? "1" : ""}</span></div>`;
  // A stored page is anybody's HTML, up to 2 MB: found by plain searches, each
  // reading it once, never by a pattern that could try again from every `<`.
  const tag = html.indexOf("<main");
  const end = tag < 0 ? -1 : html.indexOf(">", tag);
  let page = html;
  if (end >= 0) {
    // Its place is ours alone: first in the page.
    const from = end + 1;
    const close = html.startsWith(RUNNING, from)
      ? html.indexOf("</div>", from)
      : -1;
    page =
      html.slice(0, from) +
      running +
      html.slice(close < 0 ? from : close + "</div>".length);
  }
  const head = page.indexOf("</head>");
  return head < 0
    ? page + style
    : page.slice(0, head) + style + page.slice(head);
}

const NOTE = /^\s*notes\s?:/i;

/**
 * A paragraph that starts with "Notes:" is for the speaker, not the slide.
 * "Note:" is ordinary prose and stays on it.
 */
export const isNote = (node: MdNode) =>
  node.type === "paragraph" && NOTE.test(plain(kids(node)));

interface Slide {
  /** Its heading's words; empty for a slide with none. */
  title: string;
  head: string;
  body: MdNode[];
}

/** The slides, in order: what `bodySlides` draws and `pageOutline` lists. */
function deck(o: Outline, facts: Facts): Slide[] {
  // Slide 1 is the title slide; the lead text rides on it. Each h2 is a slide.
  const slides: Slide[] = [
    {
      title: o.title,
      head: `${eyebrow(facts)}<h1>${esc(o.title)}</h1>${byline(facts)}`,
      body: o.lead.body,
    },
  ];
  for (const s of o.sections) {
    if (s === o.lead) continue;
    slides.push({
      title: s.heading ? plain(kids(s.heading)) : "",
      head: s.heading ? `<h2>${inline(kids(s.heading))}</h2>` : "",
      body: s.body,
    });
  }
  const named = o.sections.filter((s) => s.heading !== null);
  if (facts.recipe.template === "recap" && named.length > 0) {
    slides.push({
      title: facts.words.recap,
      head: `<h2>${facts.words.recap}</h2><ol>${named.map((s) => `<li>${inline(kids(s.heading!))}</li>`).join("")}</ol>`,
      body: [],
    });
  }
  return slides;
}

const slideId = (n: number) => `slide-${n}`;

function bodySlides(o: Outline, facts: Facts): string {
  const { settings } = facts.recipe;
  const draw = ({ head, body }: Slide, i: number) => {
    const notes = settings.notes ? body.filter(isNote) : [];
    const aside = notes.length
      ? `<aside class="notes" aria-label="${facts.words.notes}">${notes
          .map((p) => `<p>${inline(kids(p))}</p>`)
          .join("")}</aside>`
      : "";
    return `<section class="slide" data-slide data-block-id="${slideId(i + 1)}"><div class="stage">${head}${blocks(body.filter((b) => !isNote(b)))}</div>${aside}</section>`;
  };
  return deck(o, facts).map(draw).join("");
}

/**
 * How many paragraphs slides leave out as speaker notes: what the panel says
 * while "Speaker notes" is off, so no text goes missing unsaid.
 */
export function countSpeakerNotes(markdown: string): number {
  const root = parseMarkdown(markdown) as unknown as MdNode;
  return outline(root, "", "slides")
    .sections.flatMap((s) => s.body)
    .filter(isNote).length;
}

/** What `{{title}}`, `{{owner}}` and `{{date}}` say in a page's text. */
export function variableValues(
  input: Pick<RenderPageInput, "title" | "variables" | "lang">
): { title: string; owner: string | null; date: string | null } {
  return {
    title: input.title,
    owner: input.variables?.owner ?? null,
    date: pageDate(input.variables?.date ?? null, input.lang ?? "en"),
  };
}

/** The document as the recipe reads it: its outline, and the facts it shows. */
function read(input: RenderPageInput): { o: Outline; facts: Facts } {
  const { recipe } = input;
  const { type, settings } = recipe;
  const lang = input.lang ?? "en";
  const { owner, date, ...rest } = variableValues(input);
  const root = parseMarkdown(input.markdown) as unknown as MdNode;
  fillNodes(root, { ...rest, owner, date });
  // A name shows where the recipe puts it, never by default; `{{owner}}`
  // written in the document is the writer's own choice.
  const named = settings.byline === true || settings.cover === "byline";
  return {
    o: outline(root, input.title, type),
    facts: {
      recipe,
      words: WORDS[lang],
      owner: named ? owner : null,
      date: named ? date : null,
    },
  };
}

/** One place in a made page a reader can go to. */
export interface PagePlace {
  /** The `data-block-id` of the block it opens at, or `PAGE_TOP`. */
  id: string;
  /** Its heading's words; empty for a slide with none. */
  title: string;
}
export const PAGE_TOP = "top";

/**
 * Where a reader can go in the page `renderPage` makes of the same input:
 * every slide, or the top and each named section.
 */
export function pageOutline(input: RenderPageInput): PagePlace[] {
  const { o, facts } = read(input);
  if (input.recipe.type === "slides")
    return deck(o, facts).map(({ title }, i) => ({
      id: slideId(i + 1),
      title,
    }));
  return [
    { id: PAGE_TOP, title: o.title },
    ...o.sections.flatMap((s, i) =>
      s.heading ? [{ id: sectionId(i + 1), title: plain(kids(s.heading)) }] : []
    ),
  ];
}

/** The whole page, as one self-contained HTML string. */
export function renderPage(input: RenderPageInput): string {
  const { type, template, settings } = input.recipe;
  const lang = input.lang ?? "en";
  const { o, facts } = read(input);
  const ink = settings.theme === "ink";
  const [css, body] =
    type === "slides"
      ? [
          slidesCss(String(settings.size)) +
            (DECK_CSS[template] ?? "") +
            (ink ? inkCss(".stage") : ""),
          bodySlides(o, facts),
        ]
      : [
          flowCss(String(settings.width)) +
            (TEMPLATE_CSS[template] ?? "") +
            (ink ? `body.ink{min-height:100vh}${inkCss("body.ink")}` : ""),
          bodyPage(o, facts),
        ];
  return (
    `<!doctype html>\n<html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(o.title)}</title><style>${BASE_CSS}${css}</style></head>` +
    `<body${ink && type === "page" ? ' class="ink"' : ""}>${body}</body></html>\n`
  );
}

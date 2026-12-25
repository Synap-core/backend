/**
 * MAKE A PAGE FROM A DOCUMENT: the template fill (slice 1, founder decision
 * "plain template fill by default, no AI").
 *
 * `renderPage` is PURE and DETERMINISTIC: the same markdown, title and look
 * always give the same bytes. No clock, no random id, no network.
 *
 * The markdown is read by the pod's one pipeline (`parseMarkdown`, markdown-core)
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
 * The look draws ONLY with the `--synap-*` tokens the host injects (skill
 * `system/surfaces/html`): no colour is written here, and `html`/`body` stay
 * unpainted so the host gives the reader's surface, text colour and font.
 *
 * Callers hand in READABLE markdown (`readableMarkdown`: every embed already
 * replaced by its fallback sentence), since a page cannot run a pod embed.
 *
 * Blocks are addressable (`data-block-id`, `data-slide`) so one section can
 * be replaced later by `replace_block` without rewriting the page.
 */

import { flattenInlineMarkers, parseMarkdown } from "@synap-core/markdown-core";

export const PAGE_LOOKS = ["page", "slides", "report"] as const;
export type PageLook = (typeof PAGE_LOOKS)[number];

export function isPageLook(value: unknown): value is PageLook {
  return (
    typeof value === "string" &&
    (PAGE_LOOKS as readonly string[]).includes(value)
  );
}

export interface RenderPageInput {
  /** The document's title: the page's name, and its h1 when the body has none. */
  title: string;
  /** READABLE markdown (embeds already replaced by their fallback). */
  markdown: string;
  look: PageLook;
  /** The page's `lang`; "en" when absent or not a plain language tag. */
  lang?: string;
}

// ---------------------------------------------------------------------------
// Escaping and addresses
// ---------------------------------------------------------------------------

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escape text for an element body or a quoted attribute. */
export function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/** An address a page may link to; `null` = keep the words, drop the link. */
export function safeHref(raw: string): string | null {
  // Controls and whitespace inside a scheme are ignored by browsers
  // ("java\nscript:"), so judge the address with them removed.
  const url = [...raw]
    .filter((c) => {
      const code = c.codePointAt(0)!;
      return code > 0x20 && (code < 0x7f || code > 0x9f);
    })
    .join("");
  if (url === "") return null;
  if (/^https?:\/\/[^/]/i.test(url)) return url;
  if (/^mailto:[^/]/i.test(url)) return url;
  if (url.startsWith("#")) return url;
  // A pod path ("/open/<id>"), never a protocol-relative "//host".
  if (url.startsWith("/") && !url.startsWith("//") && !url.includes("\\")) {
    return url;
  }
  return null;
}

// ---------------------------------------------------------------------------
// mdast, as much of it as the template reads
// ---------------------------------------------------------------------------

interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  start?: number | null;
  checked?: boolean | null;
  url?: string;
  alt?: string | null;
  align?: Array<"left" | "right" | "center" | null>;
  children?: MdNode[];
}

const kids = (node: MdNode): MdNode[] => node.children ?? [];

function inline(nodes: MdNode[]): string {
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

function blocks(nodes: MdNode[]): string {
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

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

interface Section {
  /** The h2 that opens it; null for what comes before the first one. */
  heading: MdNode | null;
  body: MdNode[];
}

/** The body's own title and the sections (split at each h2). */
function outline(root: MdNode, fallbackTitle: string) {
  let nodes = kids(root);
  let title = fallbackTitle.trim();
  const first = nodes[0];
  if (first && first.type === "heading" && first.depth === 1) {
    // The document's own h1 names the page (it is usually the title itself).
    title = plain(kids(first)) || title;
    nodes = nodes.slice(1);
  }
  const sections: Section[] = [{ heading: null, body: [] }];
  for (const node of nodes) {
    if (node.type === "heading" && node.depth === 2) {
      sections.push({ heading: node, body: [] });
    } else {
      sections[sections.length - 1]!.body.push(node);
    }
  }
  // Nothing before the first h2: no empty lead section.
  const lead = sections[0]!;
  const rest = lead.body.length === 0 ? sections.slice(1) : sections;
  return { title: title || "Untitled", lead, sections: rest };
}

const sectionId = (n: number) => `section-${n}`;

function headingHtml(section: Section, n: number): string {
  return section.heading
    ? `<h2 id="${sectionId(n)}">${inline(kids(section.heading))}</h2>`
    : "";
}

// ---------------------------------------------------------------------------
// The three looks
// ---------------------------------------------------------------------------

const BASE_CSS = `
*{box-sizing:border-box}
h1,h2,h3,h4,h5,h6{font-family:var(--synap-font-heading);font-weight:var(--synap-weight-semibold);line-height:var(--synap-leading-tight);margin:0 0 var(--synap-space-150,.75rem)}
p,ul,ol,blockquote,pre,.table{margin:0 0 var(--synap-space-200,1rem)}
ul,ol{padding-left:var(--synap-space-300,1.5rem)}
li{margin-bottom:var(--synap-space-050,.25rem)}
a{color:var(--synap-primary)}
hr{border:0;border-top:1px solid var(--synap-border-color);margin:var(--synap-space-300,1.5rem) 0}
blockquote{border-left:3px solid var(--synap-border-color);padding-left:var(--synap-space-200,1rem);color:var(--synap-muted)}
code,pre{font-family:var(--synap-font-mono)}
code{background:var(--synap-background-surface);border-radius:var(--synap-radius-xs);padding:0 var(--synap-space-050,.25rem)}
pre{background:var(--synap-background-surface);border-radius:var(--synap-radius-card);padding:var(--synap-space-200,1rem);overflow:auto}
pre code{background:none;padding:0}
mark{background:var(--synap-primary-light);color:inherit}
.table{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid var(--synap-border-color);padding:var(--synap-space-075,.5rem) var(--synap-space-100,.75rem);text-align:left;vertical-align:top}
th{font-weight:var(--synap-weight-semibold)}
.eyebrow{color:var(--synap-muted);font-size:var(--synap-text-sm);margin:0 0 var(--synap-space-100,.5rem)}
`;

const PAGE_CSS = `
main{max-width:46rem;margin:0 auto;padding:var(--synap-space-600,3rem) var(--synap-space-200,1rem)}
h1{font-size:var(--synap-text-3xl);margin-bottom:var(--synap-space-300,1.5rem)}
h2{font-size:var(--synap-text-xl);margin-top:var(--synap-space-400,2rem)}
h3{font-size:var(--synap-text-lg)}
section{margin:0}
`;

const REPORT_CSS = `
main{max-width:52rem;margin:0 auto;padding:var(--synap-space-600,3rem) var(--synap-space-200,1rem);counter-reset:part}
.cover{border-bottom:1px solid var(--synap-border-color);padding-bottom:var(--synap-space-300,1.5rem);margin-bottom:var(--synap-space-300,1.5rem)}
h1{font-size:var(--synap-text-4xl);margin:0}
nav.contents{margin-bottom:var(--synap-space-400,2rem)}
nav.contents p{color:var(--synap-muted);font-size:var(--synap-text-sm);margin-bottom:var(--synap-space-075,.5rem)}
nav.contents ol{margin:0}
section.part{counter-increment:part;margin-top:var(--synap-space-400,2rem)}
section.part>h2{font-size:var(--synap-text-xl);border-bottom:1px solid var(--synap-border-color);padding-bottom:var(--synap-space-075,.5rem)}
section.part>h2::before{content:counter(part) ". ";color:var(--synap-muted)}
h3{font-size:var(--synap-text-lg)}
@media print{section.part{break-inside:avoid-page}}
`;

const SLIDES_CSS = `
html{scroll-snap-type:y proximity}
section.slide{min-height:100vh;scroll-snap-align:start;display:flex;flex-direction:column;justify-content:center;padding:var(--synap-space-600,3rem) var(--synap-space-800,4rem);overflow:auto;border-bottom:1px solid var(--synap-border-color)}
section.slide>*{max-width:60rem;width:100%;margin-left:auto;margin-right:auto}
section.slide h1{font-size:var(--synap-text-5xl);margin-bottom:var(--synap-space-200,1rem)}
section.slide h2{font-size:var(--synap-text-3xl);margin-bottom:var(--synap-space-300,1.5rem)}
section.slide h3{font-size:var(--synap-text-xl)}
section.slide p,section.slide li{font-size:var(--synap-text-lg)}
section.slide .eyebrow{font-size:var(--synap-text-md)}
@media (max-width:40rem){section.slide{padding:var(--synap-space-300,1.5rem) var(--synap-space-200,1rem)}section.slide h1{font-size:var(--synap-text-3xl)}section.slide h2{font-size:var(--synap-text-2xl)}}
@media print{section.slide{break-after:page;min-height:0}}
`;

const LOOK_CSS: Record<PageLook, string> = {
  page: PAGE_CSS,
  report: REPORT_CSS,
  slides: SLIDES_CSS,
};

const EYEBROW: Record<PageLook, string> = {
  page: "",
  report: "Report",
  slides: "",
};

function bodyPage(o: ReturnType<typeof outline>): string {
  const parts = o.sections.map((s, i) => {
    const n = i + 1;
    return `<section data-block-id="${sectionId(n)}">${headingHtml(s, n)}${blocks(s.body)}</section>`;
  });
  return `<main><h1>${esc(o.title)}</h1>${parts.join("")}</main>`;
}

function bodyReport(o: ReturnType<typeof outline>): string {
  const named = o.sections
    .map((s, i) => ({ s, n: i + 1 }))
    .filter(({ s }) => s.heading !== null);
  const contents =
    named.length >= 2
      ? `<nav class="contents" aria-label="Contents"><p>Contents</p><ol>${named
          .map(
            ({ s, n }) =>
              `<li><a href="#${sectionId(n)}">${inline(kids(s.heading!))}</a></li>`
          )
          .join("")}</ol></nav>`
      : "";
  const parts = o.sections.map((s, i) => {
    const n = i + 1;
    // The lead (before the first h2) is an opening, not a numbered part.
    const cls = s.heading ? "part" : "opening";
    return `<section class="${cls}" data-block-id="${sectionId(n)}">${headingHtml(s, n)}${blocks(s.body)}</section>`;
  });
  return `<main><header class="cover"><p class="eyebrow">${EYEBROW.report}</p><h1>${esc(o.title)}</h1></header>${contents}${parts.join("")}</main>`;
}

function bodySlides(o: ReturnType<typeof outline>): string {
  // Slide 1 is the title slide; the lead text rides on it. Each h2 is a slide.
  const slides = [
    `<section class="slide" data-slide data-block-id="slide-1"><h1>${esc(o.title)}</h1>${blocks(o.lead.body)}</section>`,
  ];
  o.sections
    .filter((s) => s.heading !== null)
    .forEach((s, i) => {
      const n = i + 2;
      slides.push(
        `<section class="slide" data-slide data-block-id="slide-${n}"><h2>${inline(kids(s.heading!))}</h2>${blocks(s.body)}</section>`
      );
    });
  return slides.join("");
}

/** The whole page, as one self-contained HTML string. */
export function renderPage(input: RenderPageInput): string {
  const root = parseMarkdown(input.markdown) as unknown as MdNode;
  const o = outline(root, input.title);
  const body =
    input.look === "slides"
      ? bodySlides(o)
      : input.look === "report"
        ? bodyReport(o)
        : bodyPage(o);
  const lang =
    input.lang && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(input.lang)
      ? input.lang
      : "en";
  return (
    `<!doctype html>\n<html lang="${lang}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${esc(o.title)}</title><style>${BASE_CSS}${LOOK_CSS[input.look]}</style></head>` +
    `<body>${body}</body></html>\n`
  );
}

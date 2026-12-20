/**
 * EMBEDS — the one reader and the one writer of `:::synap-*` references.
 *
 * The grammar (DOCUMENTS-CENTERPIECE-PLAN §3, decided):
 *
 *   :::synap-cell{cellKey="chart-bar"}       ← attributes are REFERENCE-ONLY
 *   ```json                                  ← optional props block, FIRST child
 *   {"profileSlug":"task","groupBy":"status"}
 *   ```
 *
 *   Tasks pile up in **Review**.             ← optional markdown FALLBACK
 *   :::
 *
 * `readEmbed` accepts both that form and the legacy attribute form
 * (`cellProps='{…}'`, `data-cell-props`) forever, and says which it saw
 * (`legacy`). `serializeEmbed` is the ONLY writer and only ever emits the new
 * form, losslessly — the three hand-rolled writers it replaces each dropped or
 * stripped `"`, `{`, `}` with a different rule.
 */

import type { RootContent } from "mdast";
import type { Diagnostic } from "./diagnostics.js";
import {
  closesFence,
  fenceColonsFor,
  opensFence,
  parseAttributeBlock,
  scanContainers,
  splitLines,
  type ScannedContainer,
} from "./scan.js";

/** The reference embeds (frames — `FRAME_DIRECTIVES` — carry content, not a reference). `synap-ask` is a session's live question. */
export const EMBED_DIRECTIVES = [
  "synap-entity",
  "synap-view",
  "synap-cell",
  "synap-ask",
] as const;
export type EmbedDirective = (typeof EMBED_DIRECTIVES)[number];

/** Attribute channels that carried props before the body form. Read, never written. */
const LEGACY_PROPS_KEYS = ["cellProps", "data-cell-props"] as const;

/** A report section: prose with an author, the attributable (patch-addressable) unit. */
export const SECTION_DIRECTIVE = "synap-section";

/**
 * LAYOUT frames: `synap-columns` holds `synap-column` children, each holding
 * document content (columns.md §2). Layout, not ownership: a column is never
 * a section, never a patch target, and never an embed.
 */
export const COLUMNS_DIRECTIVE = "synap-columns";
export const COLUMN_DIRECTIVE = "synap-column";
export const LAYOUT_DIRECTIVES = [COLUMNS_DIRECTIVE, COLUMN_DIRECTIVE] as const;

/**
 * FRAMES: `synap-*` containers whose children are DOCUMENT CONTENT, not an
 * embed body. THE one answer to "is this a frame or an embed?" — every reader
 * (core, web, native, editor, diff) asks `isFrameDirective`, never a literal
 * (`one-frame-set.tripwire.test.ts`). A reader walks INTO a frame; it reads an
 * embed as one reference with a fallback.
 */
export const FRAME_DIRECTIVES = [
  SECTION_DIRECTIVE,
  ...LAYOUT_DIRECTIVES,
] as const;
export type FrameDirective = (typeof FRAME_DIRECTIVES)[number];

export function isFrameDirective(
  name: string | null | undefined
): name is FrameDirective {
  return (FRAME_DIRECTIVES as readonly string[]).includes(name ?? "");
}

/** A layout frame (`synap-columns` / `synap-column`): a frame that is not a section. */
export function isLayoutDirective(
  name: string | null | undefined
): name is (typeof LAYOUT_DIRECTIVES)[number] {
  return (LAYOUT_DIRECTIVES as readonly string[]).includes(name ?? "");
}

type DirectiveLike = {
  type: string;
  name?: string;
  attributes?: Record<string, string | null | undefined> | null;
  children?: unknown[];
  data?: object;
  position?: {
    start: { line: number; offset?: number };
    end: { line: number; offset?: number };
  };
};

export interface Embed {
  /** `synap-cell` */
  directive: string;
  /** `cell` — the directive name without the `synap-` prefix. */
  kind: string;
  /**
   * Reference attributes as authored (ids, keys) — every string attribute
   * EXCEPT the legacy props channels. Readers that render pick their own
   * allowlist (`DIRECTIVE_ATTRIBUTES`).
   */
  ref: Record<string, string>;
  /** Decoded props, when a props block or a legacy props attribute carried a JSON object. */
  props?: Record<string, unknown>;
  /**
   * Why the props could not be read. Present ⇒ `props` is absent, and the
   * reader MUST show this rather than render the embed with an empty config.
   */
  propsError?: string;
  /** The markdown fallback: every child after the props block. */
  fallback: RootContent[];
  /** Props came from a legacy ATTRIBUTE (`cellProps`), not the body block. */
  legacy: boolean;
  /** Closed only by a parent fence or the end of the document (see `remarkRepairEmbeds`). */
  unterminated: boolean;
  /** 1-based line of the opener, when the node carries a position. */
  line?: number;
  /** What reading this embed found wrong. Never thrown — returned. */
  diagnostics: Diagnostic[];
}

function decodeProps(
  raw: string,
  channel: string
): { props: Record<string, unknown> } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      error: `The ${channel} is not valid JSON (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: `The ${channel} must be a JSON object.` };
  }
  return { props: parsed as Record<string, unknown> };
}

function isPropsBlock(
  node: unknown
): node is { type: "code"; lang?: string | null; value: string } {
  const n = node as { type?: string; lang?: string | null } | undefined;
  return n?.type === "code" && (n.lang ?? "").toLowerCase() === "json";
}

function isLabel(node: unknown): boolean {
  const n = node as
    { type?: string; data?: { directiveLabel?: boolean } } | undefined;
  return n?.type === "paragraph" && n.data?.directiveLabel === true;
}

/**
 * Read one directive node as an embed. Returns null for anything that is not a
 * `synap-*` reference embed (prose directives, frames: `isFrameDirective`).
 *
 * Never throws and never swallows: a malformed props value is `propsError`
 * plus a `malformed-props` diagnostic.
 */
export function readEmbed(node: DirectiveLike): Embed | null {
  if (
    node.type !== "containerDirective" &&
    node.type !== "leafDirective" &&
    node.type !== "textDirective"
  ) {
    return null;
  }
  const directive = node.name ?? "";
  if (!directive.startsWith("synap-") || isFrameDirective(directive))
    return null;

  const line = node.position?.start.line;
  const diagnostics: Diagnostic[] = [];
  const ref: Record<string, string> = {};
  let legacyRaw: { raw: string; key: string } | null = null;
  for (const [key, value] of Object.entries(node.attributes ?? {})) {
    if (typeof value !== "string") continue;
    if ((LEGACY_PROPS_KEYS as readonly string[]).includes(key)) {
      legacyRaw ??= { raw: value, key };
      continue;
    }
    ref[key] = value;
  }

  const body =
    node.type === "containerDirective" ? [...(node.children ?? [])] : [];
  if (isLabel(body[0])) body.shift();
  const block = isPropsBlock(body[0])
    ? (body.shift() as { value: string })
    : null;

  let props: Record<string, unknown> | undefined;
  let propsError: string | undefined;
  let legacy = false;
  const fail = (message: string) => {
    propsError = message;
    diagnostics.push({
      code: "malformed-props",
      severity: "error",
      message,
      line,
      directive,
    });
  };

  if (block) {
    const decoded = decodeProps(block.value, "props block");
    if ("error" in decoded) fail(decoded.error);
    else props = decoded.props;
    if (legacyRaw) {
      diagnostics.push({
        code: "duplicate-props",
        severity: "warning",
        message: `\`${legacyRaw.key}\` is ignored: this embed already has a props block.`,
        line,
        directive,
      });
    }
  } else if (legacyRaw) {
    legacy = true;
    diagnostics.push({
      code: "legacy-props",
      severity: "info",
      message: `Props in the \`${legacyRaw.key}\` attribute are read, but the next save writes them as a \`\`\`json block.`,
      line,
      directive,
    });
    // `'{}'` was the editor's "no props" default — not an error, not props.
    if (legacyRaw.raw.trim() && legacyRaw.raw.trim() !== "{}") {
      const decoded = decodeProps(
        legacyRaw.raw,
        `\`${legacyRaw.key}\` attribute`
      );
      if ("error" in decoded) fail(decoded.error);
      else props = decoded.props;
    }
  }

  if (!hasReference(directive, ref)) {
    diagnostics.push({
      code: "missing-ref",
      severity: "error",
      message:
        directive === "synap-ask" && props && "ask" in props
          ? ASK_DEFINITION_UNMATERIALIZED
          : `\`:::${directive}\` names nothing to show: it needs ${requiredWords(directive)}.`,
      line,
      directive,
    });
  }

  return {
    directive,
    kind: directive.slice("synap-".length),
    ref,
    ...(props ? { props } : {}),
    ...(propsError ? { propsError } : {}),
    fallback: body as RootContent[],
    legacy,
    unterminated:
      (node.data as { synapUnterminated?: unknown } | undefined)
        ?.synapUnterminated === true,
    ...(line != null ? { line } : {}),
    diagnostics,
  };
}

/**
 * What makes an embed resolvable: any one of `anyOf`, or every one of `allOf`
 * (a question is addressed by its session AND its slot: either alone names
 * nothing).
 */
export const REQUIRED_REF: Record<
  EmbedDirective,
  { anyOf: readonly string[] } | { allOf: readonly string[] }
> = {
  "synap-entity": { anyOf: ["id"] },
  "synap-view": { anyOf: ["viewId", "data-view-id"] },
  "synap-cell": {
    anyOf: ["instanceId", "cellKey", "data-instance-id", "data-cell-key"],
  },
  "synap-ask": { allOf: ["sessionId", "slot"] },
};

function hasReference(directive: string, ref: Record<string, string>): boolean {
  const required = REQUIRED_REF[directive as EmbedDirective];
  if (!required) return true; // an unknown synap-* directive: nothing to require
  const present = (key: string) => !!ref[key]?.trim();
  return "allOf" in required
    ? required.allOf.every(present)
    : required.anyOf.some(present);
}

/** The attributes a missing reference names, joined as the rule reads them. */
function requiredWords(directive: string): string {
  const required = REQUIRED_REF[directive as EmbedDirective];
  if (!required) return "a reference attribute";
  return "allOf" in required
    ? required.allOf.join(" and ")
    : required.anyOf.join(" or ");
}

// ─── The ask DEFINITION (one write, no invented ids) ────────────────────────

/**
 * What a reader says about a stored `:::synap-ask` that carries an `ask` in
 * its props block but no `sessionId` / `slot`: a question DEFINITION that was
 * never turned into a real question. Stays an error (it draws nothing), and
 * names the way out.
 */
export const ASK_DEFINITION_UNMATERIALIZED =
  "`:::synap-ask` has an `ask` but no `sessionId` and `slot`, so no question was filed and nothing shows. Write it in your own session, or reference an existing question with `sessionId` and `slot`.";

/**
 * A `:::synap-ask` DEFINITION as authored (`ask-materialize`): no `sessionId`
 * and no `slot` attribute, a ```json props block as the FIRST child, then the
 * prose fallback. The pod turns it into a real question on the author's
 * session and writes the reference form back (`rewriteAskDefinitions`).
 */
export interface AskDefinition {
  /** 1-based line of the opener. */
  line: number;
  /** 0-based, inclusive line extent of the whole block (opener to closer). */
  startLine: number;
  endLine: number;
  /** The decoded props block (an object). `ask` is NOT validated here: the pod's validator owns that. */
  props: Record<string, unknown>;
  /** The markdown after the props block, as authored. */
  fallback: string;
  /** The block's exact source (opener to closer): what "unchanged" compares. */
  text: string;
}

export interface AskDefinitionProblem {
  /** 1-based line of the opener. */
  line: number;
  message: string;
  /** The block's exact source: what "unchanged" compares. */
  text: string;
}

export interface AskDefinitionScan {
  definitions: AskDefinition[];
  /**
   * Asks the reader draws nothing for and that are no definition either: no
   * question may be filed from them, and an agent's write of them is refused.
   */
  problems: AskDefinitionProblem[];
}

export interface AskScanOptions {
  /**
   * Block sources to leave alone: blocks a whole-text write carries back
   * byte-identical from the text it replaces (`unchangedAskBlocks`). A stored
   * block nobody changed never refuses an edit, and is never filed by it.
   */
  unchanged?: ReadonlySet<string>;
}

function isInsideAsk(
  containers: readonly ScannedContainer[],
  c: ScannedContainer
): boolean {
  // Only a CLOSED ask owns what follows it: the reader hoists an unclosed
  // ask's content back to its parent (`remarkRepairEmbeds`).
  for (let p = c.parent; p !== null; p = containers[p]!.parent) {
    if (containers[p]!.name === "synap-ask" && containers[p]!.terminated)
      return true;
  }
  return false;
}

/** What a line is to the reader, from one pass over the source. */
interface LineContext {
  /** Hidden from every reader: in a code fence, an HTML comment, an indented code block. */
  hidden: boolean;
  /** Inside a blockquote or a list item. */
  nested: boolean;
  /** The line with its quote markers removed (what the block reader sees). */
  inner: string;
}

const QUOTE_MARK = /^ {0,3}> ?/;
const LIST_MARK = /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)/;
const leadingSpaces = (line: string) => line.length - line.trimStart().length;

/**
 * ONE linear pass: which lines a reader hides (code fences, HTML comment
 * blocks, indented code) and which sit in a quote or a list item. A line
 * scan, never the parser (`read-never-parses-unbounded-content`): ~300x
 * cheaper, and every write door runs it. A fence opened inside a quote or a
 * list item ends with it, as the reader ends it.
 *
 * Not `scanContainers`' fence: that one is the splice scanner every section
 * edit uses; it reads directive containers and their closers and ignores
 * quotes and lists, on purpose. Where the two disagree on a root
 * `:::synap-ask` opener, the ask is refused (`OPENER_NOT_READ`), never stored.
 */
function lineContexts(lines: readonly string[]): LineContext[] {
  const out: LineContext[] = [];
  let fence: ReturnType<typeof opensFence> = null;
  let fenceQuoted = false;
  let fenceIndent: number | null = null;
  let comment = false;
  let listIndent: number | null = null;
  let prevBlank = true;
  let prevCode = false;
  for (const raw of lines) {
    let inner = raw;
    let quoted = false;
    while (QUOTE_MARK.test(inner)) {
      inner = inner.replace(QUOTE_MARK, "");
      quoted = true;
    }
    const blank = inner.trim() === "";
    if (fence) {
      // The quote or list item that held the fence has ended: so has the fence.
      const ended =
        (fenceQuoted && !quoted) ||
        (fenceIndent !== null && !blank && leadingSpaces(inner) < fenceIndent);
      if (!ended) {
        const own = fenceIndent !== null ? inner.slice(fenceIndent) : inner;
        if (closesFence(own, fence)) fence = null;
        out.push({ hidden: true, nested: quoted, inner });
        prevBlank = false;
        continue;
      }
      fence = null;
      if (fenceIndent !== null) listIndent = null;
    }
    if (comment) {
      if (inner.includes("-->")) comment = false;
      out.push({ hidden: true, nested: quoted, inner });
      prevBlank = blank;
      continue;
    }
    // List context: a marker opens it; a less-indented non-blank line ends it.
    const marker = LIST_MARK.exec(inner);
    let indent = leadingSpaces(inner);
    if (marker) {
      const width = marker[1]!.length + marker[2]!.length;
      listIndent = Math.max(marker[0].length, width + 1);
    } else if (!blank && listIndent !== null && indent < listIndent) {
      listIndent = null;
    }
    const inList = listIndent !== null && !marker;
    if (inList && indent >= listIndent!) indent -= listIndent!;
    // An indented code block: 4+ spaces after a blank line (or code).
    if (!blank && indent >= 4 && (prevBlank || prevCode)) {
      out.push({ hidden: true, nested: quoted || inList, inner });
      prevCode = true;
      prevBlank = false;
      continue;
    }
    prevCode = prevCode && blank;
    const body = inList ? inner.slice(listIndent!) : inner;
    const opened = opensFence(body);
    if (opened) {
      fence = opened;
      fenceQuoted = quoted;
      fenceIndent = inList ? listIndent : null;
      out.push({ hidden: true, nested: quoted || inList, inner });
      prevBlank = false;
      continue;
    }
    if (/^ {0,3}<!--/.test(body)) {
      comment = !body.slice(body.indexOf("<!--") + 4).includes("-->");
      out.push({ hidden: true, nested: quoted || inList, inner });
      prevBlank = false;
      continue;
    }
    out.push({ hidden: false, nested: quoted || inList, inner: body });
    prevBlank = blank;
  }
  return out;
}

/** A `synap-ask` directive the reader draws, outside the container scan's blocks. */
interface AskToken {
  /** A block (`:::`, its own line), a leaf (`::`, its own line) or inline (`:`). */
  kind: "container" | "leaf" | "text";
  attributes: Record<string, string>;
  /** The attribute block ran past the bound: read as no reference (refused). */
  unbounded?: boolean;
}

/** The most a label or an attribute block is read for (linear work per mention). */
const DIRECTIVE_PART_LIMIT = 4096;

/**
 * Blank every code span on a line (CommonMark: a run of N backticks closes at
 * the next run of exactly N). Linear: one pass over the runs.
 */
function blankCodeSpans(text: string): string {
  const runs: Array<[number, number]> = [];
  for (let i = 0; i < text.length;) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (text[j] === "`") j++;
    runs.push([i, j - i]);
    i = j;
  }
  if (runs.length < 2) return text;
  const byLength = new Map<number, number[]>();
  runs.forEach(([, n], k) => {
    const list = byLength.get(n);
    if (list) list.push(k);
    else byLength.set(n, [k]);
  });
  const next = new Map<number, number>();
  const chars = text.split("");
  for (let k = 0; k < runs.length;) {
    const [start, n] = runs[k]!;
    const list = byLength.get(n)!;
    let p = next.get(n) ?? 0;
    while (p < list.length && list[p]! <= k) p++;
    next.set(n, p);
    if (p >= list.length) {
      k++;
      continue;
    }
    const [closeAt, closeLength] = runs[list[p]!]!;
    chars.fill(" ", start, closeAt + closeLength);
    k = list[p]! + 1;
  }
  return chars.join("");
}

interface DirectiveTail {
  end: number;
  attributes: Record<string, string>;
  unbounded?: boolean;
}

/**
 * The directive part after `synap-ask` at `from`: its label and attributes,
 * read the way micromark reads a directive, within `DIRECTIVE_PART_LIMIT`.
 * `null`: not a directive (an unclosed label or invalid attributes).
 */
function directiveTail(text: string, from: number): DirectiveTail | null {
  const unbounded = { end: text.length, attributes: {}, unbounded: true };
  const part = (start: number) =>
    text.slice(start, start + DIRECTIVE_PART_LIMIT);
  const cut = (start: number) => start + DIRECTIVE_PART_LIMIT < text.length;
  let at = from;
  if (text[at] === "[") {
    const close = part(at).indexOf("]");
    if (close === -1) return cut(at) ? unbounded : null;
    at += close + 1;
  }
  if (text[at] !== "{") return { end: at, attributes: {} };
  // Past the bound only when the block was still going when the slice ended;
  // an invalid one (micromark: plain text) is not a directive at all.
  const ranOut = { value: false };
  const parsed = parseAttributeBlock(part(at), 0, ranOut);
  if (!parsed) return ranOut.value && cut(at) ? unbounded : null;
  return { end: at + parsed.end, attributes: parsed.attributes };
}

/**
 * Every `synap-ask` directive the reader would draw on a shown line (code
 * spans blanked), as micromark 4 reads one: a line-start `:::`/`::` mention
 * is a block or a leaf only when the rest of its line is a label, attributes
 * or blanks; inline, exactly ONE colon that follows no `:` and no `\`. Any
 * other mention (`see the :::synap-ask block`, `\:synap-ask`) is plain text.
 * Linear: each mention reads at most `DIRECTIVE_PART_LIMIT` characters.
 */
function askTokens(inner: string): AskToken[] {
  const text = blankCodeSpans(inner);
  const lead = leadingSpaces(text);
  const out: AskToken[] = [];
  const NAME = "synap-ask";
  for (let p = text.indexOf(NAME); p !== -1; p = text.indexOf(NAME, p + 1)) {
    const after = p + NAME.length;
    if (/[\w-]/.test(text[after] ?? "")) continue;
    let start = p;
    while (start > 0 && text[start - 1] === ":") start--;
    const colons = p - start;
    if (colons === 0) continue;
    if (colons >= 2) {
      if (start !== lead || lead > 3) continue;
      const tail = directiveTail(text, after);
      if (!tail || text.slice(tail.end).trim() !== "") continue;
      out.push({
        kind: colons >= 3 ? "container" : "leaf",
        attributes: tail.attributes,
        ...(tail.unbounded ? { unbounded: true } : {}),
      });
      continue;
    }
    if (text[start - 1] === "\\") continue;
    const tail = directiveTail(text, after);
    if (!tail) continue;
    out.push({
      kind: "text",
      attributes: tail.attributes,
      ...(tail.unbounded ? { unbounded: true } : {}),
    });
  }
  return out;
}

const filled = (v: unknown) => typeof v === "string" && v.trim() !== "";

/**
 * Find the question definitions in a markdown string, and every ask the
 * reader would draw nothing for. Never throws.
 *
 * What the READER would draw decides what is an ask at all, read in ONE line
 * pass (`lineContexts`, never the parser): a block in a code fence, a code
 * span, an HTML comment or an indented code block is not one, so it is
 * neither a definition nor a problem. Of the asks it draws:
 *  - a `:::synap-ask` block at the start of a line with neither `sessionId`
 *    nor `slot` whose first child is a ```json block is a DEFINITION (read
 *    through the same line scanner every splice uses, so the rewrite is exact);
 *    one whose json block cannot be read is a problem;
 *  - one with neither attribute and no props block (prose only, or its JSON
 *    written bare, not in a ```json block) is a PROBLEM (document 7684aee5,
 *    15 Dec 2026: eleven bare-JSON asks stored, never filed, never refused);
 *  - a half or empty reference (`sessionId` and `slot` not both filled), a
 *    leaf or inline `synap-ask`, and a block inside a quote or a list are
 *    PROBLEMS: each draws nothing.
 * A REFERENCE (both attributes filled) is neither.
 */
export function scanAskDefinitions(
  markdown: string,
  options: AskScanOptions = {}
): AskDefinitionScan {
  const definitions: AskDefinition[] = [];
  const problems: AskDefinitionProblem[] = [];
  if (!markdown.includes("synap-ask")) return { definitions, problems };
  const unchanged = options.unchanged;
  const scan = scanContainers(markdown);
  const lines = splitLines(markdown);
  const context = lineContexts(lines);
  const problem = (line: number, text: string, message: string) => {
    if (!unchanged?.has(text)) problems.push({ line, message, text });
  };
  const NESTED =
    "this `:::synap-ask` sits inside a quote or a list, where no question is filed: start it at the beginning of a line, outside the quote or list.";
  const HALF =
    "this `:::synap-ask` reference needs both `sessionId` and `slot`, filled: one alone, or an empty one, names no question.";
  const LEAF_OR_INLINE =
    "a question is a `:::synap-ask` block on its own lines (three colons), not a leaf or inline `synap-ask`: it draws nothing.";
  const OPENER_NOT_READ =
    "this `:::synap-ask` follows a block left open above it (a code fence opened inside a list item or a quote), so it is not read as a question: close that fence first.";
  /** Lines owned by a block the container scan judges (its prose included). */
  const owned = new Uint8Array(lines.length);
  for (const c of scan.containers) {
    if (c.name !== "synap-ask" || isInsideAsk(scan.containers, c)) continue;
    const ctx = context[c.startLine];
    // Hidden from the reader (an HTML comment...): not an ask.
    if (!ctx || ctx.hidden) continue;
    // An unclosed ask is bounded to its opener: the reader hoists what
    // follows it, and an edit below it must not count as changing it.
    const last = c.terminated ? c.endLine : c.startLine;
    owned.fill(1, c.startLine, last + 1);
    const line = c.startLine + 1;
    const text = lines.slice(c.startLine, last + 1).join("\n");
    const { sessionId, slot } = c.attributes;
    if (sessionId !== undefined || slot !== undefined) {
      if (!filled(sessionId) || !filled(slot)) problem(line, text, HALF);
      continue;
    }
    if (ctx.nested) {
      problem(line, text, NESTED);
      continue;
    }
    const body = lines.slice(
      c.startLine + 1,
      c.terminated ? c.endLine : c.endLine + 1
    );
    let at = 0;
    while (at < body.length && body[at]!.trim() === "") at++;
    const open = opensFence(body[at] ?? "");
    // The reader's props block is a code block whose FIRST info word is `json`.
    if (!open || open.char === "$" || !/^json(?:\s|$)/i.test(open.info)) {
      problem(
        line,
        text,
        (body[at] ?? "").trim().startsWith("{")
          ? "the JSON of this `:::synap-ask` is not in a ```json block, so it is read as prose and no question is filed: put it between a line of ```json and a line of ```, with the question under `ask`."
          : "this `:::synap-ask` names no question: a new one starts with a ```json block holding `ask`, an existing one is referenced with `sessionId` and `slot`."
      );
      continue;
    }
    if (/^\s/.test(lines[c.startLine] ?? "")) {
      problem(line, text, "start `:::synap-ask` at the beginning of a line.");
      continue;
    }
    if (!c.terminated) {
      problem(
        line,
        text,
        "this `:::synap-ask` is never closed: end it with a line of `:::`."
      );
      continue;
    }
    let close = -1;
    for (let i = at + 1; i < body.length; i++) {
      if (closesFence(body[i]!, open)) {
        close = i;
        break;
      }
    }
    if (close === -1) {
      problem(
        line,
        text,
        "the ```json block of this `:::synap-ask` is never closed."
      );
      continue;
    }
    const decoded = decodeProps(
      body.slice(at + 1, close).join("\n"),
      "props block"
    );
    if ("error" in decoded) {
      problem(line, text, decoded.error);
      continue;
    }
    if (unchanged?.has(text)) continue;
    definitions.push({
      line,
      startLine: c.startLine,
      endLine: c.endLine,
      props: decoded.props,
      fallback: body.slice(close + 1).join("\n"),
      text,
    });
  }
  // Every other `synap-ask` the reader draws (in a quote or a list, a leaf
  // or an inline one) that is not a filled reference names no question.
  for (let i = 0; i < lines.length; i++) {
    const ctx = context[i]!;
    if (owned[i] || ctx.hidden || !ctx.inner.includes("synap-ask")) continue;
    for (const t of askTokens(ctx.inner)) {
      const { sessionId, slot } = t.attributes;
      if (!t.unbounded && filled(sessionId) && filled(slot)) continue;
      problem(
        i + 1,
        lines[i]!,
        t.kind !== "container"
          ? LEAF_OR_INLINE
          : sessionId !== undefined || slot !== undefined
            ? HALF
            : ctx.nested
              ? NESTED
              : OPENER_NOT_READ
      );
    }
  }
  problems.sort((a, b) => a.line - b.line);
  return { definitions, problems };
}

/**
 * The ask blocks a whole-text write carries back unchanged: each block source
 * (definition or problem) that occurs in `after` no more often than in
 * `before`. Pass it as `unchanged` when scanning `after` (or the write's
 * ops): a block the write ADDS or CHANGES is still judged.
 */
export function unchangedAskBlocks(before: string, after: string): Set<string> {
  const count = (markdown: string) => {
    const n = new Map<string, number>();
    const scan = scanAskDefinitions(markdown);
    for (const b of [...scan.definitions, ...scan.problems])
      n.set(b.text, (n.get(b.text) ?? 0) + 1);
    return n;
  };
  const was = count(before);
  const now = count(after);
  const out = new Set<string>();
  for (const [text, n] of now) if (n <= (was.get(text) ?? 0)) out.add(text);
  return out;
}

/**
 * Rewrite each definition to the REFERENCE form: its `sessionId` and `slot`,
 * the props block gone, the prose fallback kept. Written by `serializeEmbed`
 * (the one writer), so the result is exactly what a hand-built reference
 * serializes to. `refs` pairs a definition (as returned by
 * `scanAskDefinitions` on THIS markdown) with the real ids. Throws
 * `EmbedSerializeError` when the fallback cannot be written back losslessly.
 */
export function rewriteAskDefinitions(
  markdown: string,
  refs: ReadonlyArray<{
    definition: Pick<AskDefinition, "startLine" | "endLine" | "fallback">;
    sessionId: string;
    slot: string;
  }>
): string {
  if (refs.length === 0) return markdown;
  const lines = splitLines(markdown);
  const ordered = [...refs].sort(
    (a, b) => b.definition.startLine - a.definition.startLine
  );
  for (const { definition, sessionId, slot } of ordered) {
    const block = serializeEmbed({
      directive: "synap-ask",
      ref: { sessionId, slot },
      fallback: definition.fallback,
    });
    lines.splice(
      definition.startLine,
      definition.endLine - definition.startLine + 1,
      ...block.split("\n")
    );
  }
  return lines.join("\n");
}

// ─── The writer ─────────────────────────────────────────────────────────────

export class EmbedSerializeError extends Error {}

export interface EmbedInput {
  /** `synap-cell` | `synap-view` | `synap-entity` | `synap-ask` (any `synap-*` except a frame). */
  directive: string;
  /** Reference-only attributes, written in this order. */
  ref: Record<string, string>;
  /** Written as a ```json block when present and non-empty. */
  props?: Record<string, unknown>;
  /** Markdown written after the props block. */
  fallback?: string;
}

const ATTRIBUTE_NAME_RE = /^[A-Za-z_:][A-Za-z0-9\-._:]*$/;

/** Quote an attribute value losslessly: `&` and `"` become character references. */
function quoteAttribute(key: string, value: string): string {
  if (/[\r\n]/.test(value)) {
    throw new EmbedSerializeError(
      `Attribute \`${key}\` cannot contain a line break.`
    );
  }
  return `"${value.replace(/&/g, "&amp;").replace(/"/g, "&#x22;")}"`;
}

/**
 * THE attribute writer: `{a="1" b="x &#x22;y&#x22;"}`. Empty values are
 * omitted. Every value round-trips through micromark AND `scanContainers`
 * byte-for-byte after decoding.
 */
export function serializeAttributes(
  attributes: Record<string, string>
): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(attributes)) {
    if (!ATTRIBUTE_NAME_RE.test(key)) {
      throw new EmbedSerializeError(
        `\`${key}\` is not a valid attribute name.`
      );
    }
    if (value === "") continue;
    parts.push(`${key}=${quoteAttribute(key, value)}`);
  }
  return parts.length ? `{${parts.join(" ")}}` : "";
}

/**
 * Refuse a body that is not self-contained: an unclosed code fence or an
 * unclosed container inside it would swallow the embed's own closing fence.
 */
export function assertSelfContainedBody(body: string, what: string): void {
  const scan = scanContainers(body);
  if (scan.unclosedRootFence) {
    throw new EmbedSerializeError(`${what} has an unclosed code block.`);
  }
  if (scan.containers.some((c) => !c.terminated)) {
    throw new EmbedSerializeError(
      `${what} has an unclosed ::: block, which would swallow the rest of the document.`
    );
  }
}

/**
 * THE embed writer. Emits the body grammar only; attribute props are never
 * written. Throws `EmbedSerializeError` for input it cannot write losslessly.
 */
export function serializeEmbed(input: EmbedInput): string {
  const { directive } = input;
  if (
    !/^synap-[A-Za-z0-9-]*[A-Za-z0-9]$/.test(directive) ||
    isFrameDirective(directive)
  ) {
    throw new EmbedSerializeError(
      `\`${directive}\` is not an embed directive.`
    );
  }
  for (const key of Object.keys(input.ref)) {
    if ((LEGACY_PROPS_KEYS as readonly string[]).includes(key)) {
      throw new EmbedSerializeError(
        `\`${key}\` is a props channel, not a reference: pass it as \`props\`.`
      );
    }
  }
  const fallback = (input.fallback ?? "")
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "");
  if (fallback) assertSelfContainedBody(fallback, "An embed fallback");

  const hasProps = !!input.props && Object.keys(input.props).length > 0;
  // A fallback that itself OPENS with a json block would be read back as the
  // props: pin an explicit empty props block in front of it.
  const fallbackLooksLikeProps = /^ {0,3}(`{3,}|~{3,})[ \t]*json\b/i.test(
    fallback
  );
  const propsBlock =
    hasProps || fallbackLooksLikeProps
      ? ["```json", JSON.stringify(hasProps ? input.props : {}), "```"].join(
          "\n"
        )
      : "";
  const body = [propsBlock, fallback].filter(Boolean).join("\n\n");
  const colons = ":".repeat(fenceColonsFor(body));
  return [
    `${colons}${directive}${serializeAttributes(input.ref)}`,
    ...(body ? [body] : []),
    colons,
  ].join("\n");
}

// ─── The columns writer ─────────────────────────────────────────────────────

/** The canonical minimum fence lengths (columns.md §2.3): column ≥ 4, columns ≥ 5. */
export const COLUMN_MIN_COLONS = 4;
export const COLUMNS_MIN_COLONS = 5;

export interface ColumnInput {
  /** Written VERBATIM (`"40%"`); absent or empty = no width. New widths come from `formatColumnWidth`. */
  width?: string | null;
  /** The column's markdown content. */
  body: string;
  /** The fence length it was authored with; kept when still long enough (no fence churn). */
  colons?: number;
}

export interface ColumnsInput {
  columns: readonly ColumnInput[];
  /** The outer fence length it was authored with. */
  colons?: number;
}

/**
 * THE columns writer — the editor node and any server writer call it, never
 * a template of their own. Lossless for what readers tolerate (one column, an
 * empty column, more than three, a width that is not a percentage): what the
 * document holds is written back byte-stable, and the diagnostics name it.
 *
 * Fences are FIXED MINIMUMS, grown only when a body needs more (so adding an
 * embed to a prose column does not rewrite both fences): a column is at least
 * `COLUMN_MIN_COLONS` and longer than any colon line in its body; the outer
 * fence is at least `COLUMNS_MIN_COLONS` and longer than every column fence —
 * strictly decreasing from the outside in, the only safe nesting (§2.3).
 *
 * Throws `EmbedSerializeError` for input it cannot write losslessly: no
 * column, a width with a line break, a body that is not self-contained.
 */
export function serializeColumns(input: ColumnsInput): string {
  if (input.columns.length === 0) {
    throw new EmbedSerializeError("A columns block needs at least one column.");
  }
  const columns = input.columns.map((column, i) => {
    const body = column.body.replace(/^\s*\n/, "").replace(/\s+$/, "");
    if (body) assertSelfContainedBody(body, `Column ${i + 1}`);
    const colons = Math.max(
      column.colons ?? 0,
      fenceColonsFor(body, COLUMN_MIN_COLONS)
    );
    const fence = ":".repeat(colons);
    const attributes = serializeAttributes(
      column.width ? { width: column.width } : {}
    );
    return {
      colons,
      text: [
        `${fence}${COLUMN_DIRECTIVE}${attributes}`,
        ...(body ? [body] : []),
        fence,
      ].join("\n"),
    };
  });
  const outerFence = ":".repeat(
    Math.max(
      input.colons ?? 0,
      COLUMNS_MIN_COLONS,
      ...columns.map((c) => c.colons + 1)
    )
  );
  return [
    `${outerFence}${COLUMNS_DIRECTIVE}`,
    ...columns.map((c) => c.text),
    outerFence,
  ].join("\n");
}

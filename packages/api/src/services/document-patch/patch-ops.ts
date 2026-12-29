/**
 * DOCUMENT PATCH OPS — the pure half of `applyDocumentPatch`: render a list of
 * ops against a document's markdown and enforce the floors, with no database,
 * storage or governance in sight.
 *
 * Nine ops, applied in order to the evolving content:
 *   - `upsert_section {id, title, body}` — one `::::synap-section` block by id
 *     (replace in place, or append), the session-document door's op;
 *   - `replace_text {old, new}` — str_replace: `old` must occur EXACTLY ONCE,
 *     otherwise the edit is refused with the count so the writer can widen it;
 *   - `append {body}` — markdown at the end;
 *   - `replace_all {content}` — the whole body;
 *   - `set_title {title}` — the document's NAME (`documents.title`, its one
 *     title). It leaves the content alone; `resolvePatchTitle` reads it, and
 *     the last one in the list wins;
 *   - `insert_embed {directive, ref, props?, fallback?, sectionId? | after?}` —
 *     one `:::synap-entity|view|cell` block written by `serializeEmbed` (the
 *     ONE embed writer), so an agent never hand-writes directive text. At the
 *     end of the document, at the end of section `sectionId`, or after the
 *     line holding `after` (exact once, like `replace_text`);
 *   - `set_scope {scope}` / `set_refresher {automationId}` — the living
 *     document's `LensScope` and its bound refresher (0387). Like `set_title`
 *     they leave the content alone; `resolvePatchFields` reads them (last one
 *     wins) and the door reads them through the scope floor
 *     (`document-scope.ts`) before anything is written or proposed;
 *   - `replace_block {blockId, html}` — an HTML page's (`type: "html"`) one
 *     addressable block (`data-block-id` / `data-slide`, `html-blocks.ts`):
 *     exactly that element's outer HTML is replaced, every other byte stays.
 *     An unknown or duplicated id, or new HTML that would change another
 *     block, is refused. The door refuses it on a document that is not a page.
 *
 * FLOORS, checked against the RESULT of every op together (so no op order can
 * slip past them), and refused BEFORE anything is written or proposed:
 *   - an agent (or the pod writing on the owner's behalf) never changes a
 *     HUMAN-OWNED section — not by `upsert_section`, not by a `replace_text`
 *     that reaches into one, not by `replace_all`, and it cannot mint a new one
 *     either. Invariant: the set of human-owned sections (id → exact block
 *     text) is identical before and after an agent patch;
 *   - an embed (`synap-entity|view|cell`) present before must still be present
 *     after, unless the writer passed `allowRemovingEmbeds` — the Notion MCP
 *     #171 lesson: a full-replace tool that silently drops embeds;
 *   - the result must still be locatable: a patch that leaves a section
 *     unclosed or duplicated is refused.
 *
 * Every refusal is a TRPCError whose message tells the writer what to do next.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { buildObjectActionTitle } from "@synap-core/types/vocabulary";
import {
  EMBED_DIRECTIVES,
  EmbedSerializeError,
  serializeEmbed,
  type Embed,
  type EmbedDirective,
} from "@synap-core/markdown-core/embeds";
import { locateEmbeds } from "@synap-core/markdown-core/readable";
import { matchSequences } from "@synap-core/markdown-core/diff";
import {
  parseSections,
  sectionOwner,
  upsertHeadingBlockInMarkdown,
  upsertSectionInMarkdown,
  SectionBodyError,
  type ParsedSections,
  type SectionOwner,
} from "../session-document/sections.js";
import {
  isBlockEmbedDirective,
  type BlockEmbedDirective,
} from "@synap-core/types/blocks";
import {
  HtmlBlockError,
  htmlCodeMarks,
  htmlReadableText,
  replaceHtmlBlock,
} from "./html-blocks.js";

export const SECTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// ─── The op vocabulary (the one wire schema every door parses) ──────────────

/**
 * What `insert_embed` writes: the embeds that carry the one Block (a view, an
 * entity, a cell; `@synap-core/types/blocks`), in the directive order
 * markdown-core declares. `synap-ask` is not a Block: it is written as
 * markdown for now (its enum value would widen the generated API surface).
 */
type InsertableEmbed = Extract<EmbedDirective, BlockEmbedDirective>;
const INSERTABLE_EMBEDS = EMBED_DIRECTIVES.filter((d): d is InsertableEmbed =>
  isBlockEmbedDirective(d)
) as [InsertableEmbed, ...InsertableEmbed[]];

export const DocumentPatchOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("upsert_section"),
    id: z
      .string()
      .regex(
        SECTION_ID_RE,
        "section id must be lowercase letters, digits, '-' or '_' (max 64), starting with a letter or digit"
      ),
    title: z.string().min(1).max(200),
    body: z.string().max(100_000),
    status: z.string().max(40).optional(),
    /**
     * `heading` = write the document's PLAIN `## <title>` block (no section
     * container, no owner stamp: the person's own form, as an app writes it),
     * replacing its body in place or appending it (`upsertHeadingBlockInMarkdown`).
     * Absent = a `synap-section` container by `id` (the default). A one-shot
     * playbook landing on a person's own target files this (`lands.owner:
     * "person"`), so approving the proposal is the one write.
     */
    form: z.literal("heading").optional(),
  }),
  z.object({
    op: z.literal("replace_text"),
    old: z.string().min(1).max(100_000),
    new: z.string().max(100_000),
  }),
  z.object({
    op: z.literal("append"),
    body: z.string().min(1).max(100_000),
  }),
  z.object({
    op: z.literal("replace_all"),
    content: z.string().max(1_000_000),
  }),
  z.object({
    op: z.literal("set_title"),
    title: z
      .string()
      .trim()
      .min(1, "set_title: the title cannot be empty")
      .max(500)
      .regex(/^[^\r\n]+$/, "set_title: a title is one line"),
  }),
  z.object({
    op: z.literal("insert_embed"),
    directive: z.enum(INSERTABLE_EMBEDS),
    /** Reference attributes: `{id}` (entity), `{viewId}` (view), `{cellKey}` (cell). */
    ref: z.record(z.string(), z.string().max(500)),
    /** Written as the ```json props block (a cell's config). */
    props: z.record(z.string(), z.unknown()).optional(),
    /** The prose after the props: what the phone and exports read. */
    fallback: z.string().max(10_000).optional(),
    /** Insert at the end of this section (by id). */
    sectionId: z.string().regex(SECTION_ID_RE).optional(),
    /** Insert after the line holding this exact text (must occur once). */
    after: z.string().min(1).max(10_000).optional(),
  }),
  z.object({
    op: z.literal("set_scope"),
    /** A `LensScope` object, or null to clear it (the document's space, else the pod). */
    scope: z.union([z.record(z.string(), z.unknown()), z.null()]),
  }),
  z.object({
    op: z.literal("set_refresher"),
    /** The automation bound to refresh the document, or null to unbind it. */
    automationId: z.string().uuid().nullable(),
  }),
  z.object({
    op: z.literal("replace_block"),
    /** The block's `data-block-id` (a slide's id when it has none: its `data-slide` value, else `slide-<n>`). */
    blockId: z.string().trim().min(1).max(200),
    /** The block's new outer HTML: one element that keeps the same block id. */
    html: z.string().max(1_000_000),
  }),
]);
export type DocumentPatchOp = z.infer<typeof DocumentPatchOpSchema>;

export const DocumentPatchOpsSchema = z
  .array(DocumentPatchOpSchema)
  .min(1)
  .max(50);

/** Does this patch hold an op only an HTML page takes? */
export function hasPageOnlyOp(ops: readonly DocumentPatchOp[]): boolean {
  return ops.some((op) => op.op === "replace_block");
}

/** Who is writing — what the ownership floor keys on, and what gets stamped. */
export interface PatchWriter {
  /** An agent or the pod itself: the human-section floor applies. */
  isMachine: boolean;
  /** Stamped as `author` on a section this patch writes. */
  author: string;
  /**
   * The author's name as people read it ("Claude Code"), stamped as
   * `authorName` beside `author` (an id), so a section's time mark says who
   * wrote it in any host, the frame and the phone included, with no lookup.
   * Absent when the author has no name (the pod's own writers).
   */
  authorName?: string;
  /** Stamped as `sessionState` on a section written into a session document. */
  sessionState?: string;
  /**
   * The automation id of the document's bound refresher, when THIS writer is
   * that refresher's own run (decision D4, the writer half). Stamped as
   * {@link REFRESHER_SECTION_ATTRIBUTE} on every section the patch writes, so a
   * later run of the same refresher can tell its own sections from another
   * agent's. Any other writer's upsert rewrites the attributes without it.
   */
  refresher?: string;
  /**
   * The request that wrote it (an approved proposal, or the receipt of one
   * applied at once). Stamped as `proposal` on every section the patch
   * writes, so a section's time mark ("Claude Code · 5 min ago") opens the
   * event that wrote it (time-dimension plan 3c716c27 P1c).
   */
  proposal?: string;
}

/**
 * The section attribute naming the refresher automation that wrote the
 * section (D4, the ops half). Written only by the patch door, for a writer the
 * door resolved as the document's bound refresher run; never taken from an op.
 */
export const REFRESHER_SECTION_ATTRIBUTE = "refresher";

/** An `owner="ai"` section of the document as read, and the refresher that wrote it. */
export interface AiSectionBefore {
  id: string;
  /** {@link REFRESHER_SECTION_ATTRIBUTE}, or null when no refresher run wrote it. */
  refresher: string | null;
}

/** One affected region, before and after — what the reviewer is shown. */
export interface SectionPreview {
  /** The section's id, or null for text outside any section. */
  sectionId: string | null;
  /** The section's heading (after the patch, else before), or null. */
  title: string | null;
  before: string;
  after: string;
}

export interface RenderedPatch {
  markdown: string;
  previews: SectionPreview[];
  /** Section ids an `upsert_section` op replaced in place (vs appended). */
  replacedSections: string[];
  /**
   * The `owner="ai"` sections of the document AS READ, before any op applied,
   * each with the refresher stamp it carried. Ops apply in order, so
   * `replacedSections` also holds a section an earlier op of the same patch
   * created; this is the pre-patch truth (D4).
   */
  aiSectionsBefore: AiSectionBefore[];
}

// ─── Section extents ─────────────────────────────────────────────────────────

function refuseUnlocatable(
  parsed: ParsedSections,
  when: "before" | "after"
): void {
  if (!parsed.unterminatedId && parsed.duplicateIds.length === 0) return;
  const what = parsed.unterminatedId
    ? `section "${parsed.unterminatedId}" is never closed`
    : `section id "${parsed.duplicateIds[0]}" appears more than once`;
  throw new TRPCError(
    when === "before"
      ? {
          code: "PRECONDITION_FAILED",
          message: `In this document ${what}, so sections cannot be located safely. A person needs to fix the document first.`,
        }
      : {
          code: "BAD_REQUEST",
          message: `This edit would leave the document broken: ${what}. Keep every ::: fence balanced.`,
        }
  );
}

export interface SectionBlock {
  id: string;
  owner: SectionOwner;
  title: string | null;
  text: string;
  /** Character offsets of the block in the document. */
  start: number;
  end: number;
}

export function sectionBlocks(
  markdown: string,
  parsed: ParsedSections
): SectionBlock[] {
  const lines = markdown.split("\n");
  const lineStart: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStart.push(offset);
    offset += line.length + 1;
  }
  return parsed.sections.map((s) => {
    const blockLines = lines.slice(s.startLine, s.endLine + 1);
    const heading = blockLines.find((l) => /^#{1,6}\s/.test(l));
    const start = lineStart[s.startLine]!;
    const end = lineStart[s.endLine]! + lines[s.endLine]!.length;
    return {
      id: s.id,
      owner: sectionOwner(s),
      title: heading ? heading.replace(/^#{1,6}\s+/, "").trim() : null,
      text: blockLines.join("\n"),
      start,
      end,
    };
  });
}

// ─── Embeds ──────────────────────────────────────────────────────────────────

/** The identity of an embed for the removal floor: directive + references. */
function embedIdentity(embed: Embed): string {
  const ref = Object.keys(embed.ref)
    .sort()
    .map((k) => `${k}=${embed.ref[k]}`)
    .join("&");
  return `${embed.directive}{${ref}}`;
}

function embedCounts(markdown: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { embed } of locateEmbeds(markdown)) {
    const key = embedIdentity(embed);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Embeds present in `before` and missing (or fewer) in `after`. */
export function removedEmbeds(before: string, after: string): string[] {
  const was = embedCounts(before);
  const now = embedCounts(after);
  const removed: string[] = [];
  for (const [key, n] of was) {
    if ((now.get(key) ?? 0) < n) removed.push(key);
  }
  return removed;
}

// ─── Ops ─────────────────────────────────────────────────────────────────────

function occurrences(haystack: string, needle: string): number[] {
  const at: number[] = [];
  for (
    let i = haystack.indexOf(needle);
    i !== -1;
    i = haystack.indexOf(needle, i + 1)
  ) {
    at.push(i);
    if (at.length > 20) break;
  }
  return at;
}

function applyOp(
  content: string,
  op: DocumentPatchOp,
  writer: PatchWriter,
  now: string,
  replacedSections: string[]
): string {
  switch (op.op) {
    case "upsert_section": {
      if (op.form === "heading") {
        try {
          const written = upsertHeadingBlockInMarkdown(content, {
            title: op.title,
            body: op.body,
          });
          if (written.replaced) replacedSections.push(op.id);
          return written.markdown;
        } catch (err) {
          if (err instanceof SectionBodyError) {
            throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
          }
          throw err;
        }
      }
      const parsed = parseSections(content);
      refuseUnlocatable(parsed, "before");
      const existing = parsed.sections.find((s) => s.id === op.id);
      if (writer.isMachine && existing && sectionOwner(existing) === "human") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `Section "${op.id}" belongs to a person, and the AI never rewrites a person's section. Write a new section instead.`,
        });
      }
      try {
        const written = upsertSectionInMarkdown(content, parsed, {
          id: op.id,
          title: op.title,
          body: op.body,
          attributes: {
            owner: writer.isMachine ? "ai" : "human",
            author: writer.author,
            writtenAt: now,
            ...(writer.sessionState
              ? { sessionState: writer.sessionState }
              : {}),
            ...(writer.refresher
              ? { [REFRESHER_SECTION_ATTRIBUTE]: writer.refresher }
              : {}),
            ...(op.status ? { status: op.status } : {}),
            // Who and which event, for the section's time mark (P1c): read
            // by every host from the text itself, with no lookup.
            ...(writer.authorName ? { authorName: writer.authorName } : {}),
            ...(writer.proposal ? { proposal: writer.proposal } : {}),
          },
        });
        if (written.replaced) replacedSections.push(op.id);
        return written.markdown;
      } catch (err) {
        if (err instanceof SectionBodyError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }
    case "replace_text": {
      const at = occurrences(content, op.old);
      if (at.length !== 1) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            at.length === 0
              ? "replace_text: `old` was not found in the document. Read the document again (get_document) and copy the text exactly."
              : `replace_text: \`old\` matches ${at.length > 20 ? "more than 20" : at.length} times; it must match exactly once. Include more surrounding text to make it unique.`,
        });
      }
      // A machine writer reaching into a person's section is refused by the
      // human-section invariant over the whole result (renderDocumentPatch).
      const i = at[0]!;
      return content.slice(0, i) + op.new + content.slice(i + op.old.length);
    }
    case "append": {
      const head = content.trimEnd();
      const body = op.body.replace(/^\s*\n/, "").trimEnd();
      return head ? `${head}\n\n${body}\n` : `${body}\n`;
    }
    case "replace_all":
      return op.content;
    case "insert_embed":
      return insertEmbed(content, op);
    case "replace_block":
      try {
        return replaceHtmlBlock(content, op.blockId, op.html);
      } catch (err) {
        if (err instanceof HtmlBlockError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    case "set_title":
    case "set_scope":
    case "set_refresher":
      // Fields, not the body: `resolvePatchTitle` / `resolvePatchFields` read them.
      return content;
  }
}

type InsertEmbedOp = Extract<DocumentPatchOp, { op: "insert_embed" }>;

/**
 * Write one embed through `serializeEmbed` and place it. A position that does
 * not resolve (an unknown section, `after` matching 0 or 2+ times, both given)
 * is refused with what to do next; the floors over the whole result still run.
 */
function insertEmbed(content: string, op: InsertEmbedOp): string {
  if (op.sectionId && op.after) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "insert_embed: give `sectionId` or `after`, not both (leave both out to add it at the end).",
    });
  }
  let block: string;
  try {
    block = serializeEmbed({
      directive: op.directive,
      ref: op.ref,
      ...(op.props ? { props: op.props } : {}),
      ...(op.fallback ? { fallback: op.fallback } : {}),
    });
  } catch (err) {
    if (err instanceof EmbedSerializeError) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `insert_embed: ${err.message}`,
      });
    }
    throw err;
  }
  const lines = content.split("\n");
  if (op.sectionId) {
    const parsed = parseSections(content);
    refuseUnlocatable(parsed, "before");
    const section = parsed.sections.find((s) => s.id === op.sectionId);
    if (!section) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `insert_embed: there is no section "${op.sectionId}". Read the document again (get_document lists its sections).`,
      });
    }
    // Before the section's closing fence, after its last line of content.
    const head = lines.slice(0, section.endLine).join("\n").trimEnd();
    const tail = lines.slice(section.endLine).join("\n");
    return `${head}\n\n${block}\n${tail}`;
  }
  if (op.after) {
    const at = occurrences(content, op.after);
    if (at.length !== 1) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          at.length === 0
            ? "insert_embed: `after` was not found in the document. Copy the text exactly from get_document."
            : `insert_embed: \`after\` matches ${at.length > 20 ? "more than 20" : at.length} times; it must match exactly once. Include more of the line.`,
      });
    }
    const lineEnd = content.indexOf("\n", at[0]! + op.after.length);
    const cut = lineEnd === -1 ? content.length : lineEnd;
    const rest = content.slice(cut).replace(/^\n+/, "");
    return `${content.slice(0, cut)}\n\n${block}\n${rest ? `\n${rest}` : ""}`;
  }
  const head = content.trimEnd();
  return head ? `${head}\n\n${block}\n` : `${block}\n`;
}

// ─── How much of the body an edit rewrites ──────────────────────────────────

/**
 * An agent's patch that rewrites MORE than this share of the body is a whole
 * rewrite, reviewed like `replace_all`. The one threshold.
 */
export const WHOLE_REWRITE_SHARE = 0.5;

/** A `:::synap-` line: an embed opens. */
const EMBED_OPEN = /^[ \t]*:{3,}synap-/;
/** The line under it that opens the embed's props block: ```json or ~~~json. */
const PROPS_OPEN = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*json\b/;
/** A fence alone on its line: it closes a props block opened by the same fence. */
const FENCE_ALONE = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*\r?$/;

/**
 * The markdown without each embed's props block: the fenced `json` block on
 * the line right under a `:::synap-` line, through the first later line that
 * is the same fence alone (the block holds at least one line). A block never
 * closed is kept. One pass over the lines: where each fence stands alone is
 * listed once, and each block finds its end from a cursor that only moves on.
 */
function withoutEmbedProps(body: string): string {
  const lines = body.split("\n");
  const alone = new Map<string, number[]>();
  lines.forEach((line, k) => {
    const fence = FENCE_ALONE.exec(line)?.[1];
    if (!fence) return;
    const at = alone.get(fence);
    if (at) at.push(k);
    else alone.set(fence, [k]);
  });
  const cursor = new Map<string, number>();
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    kept.push(lines[i]!);
    if (!EMBED_OPEN.test(lines[i]!)) continue;
    const fence = PROPS_OPEN.exec(lines[i + 1] ?? "")?.[1];
    if (!fence) continue;
    const at = alone.get(fence) ?? [];
    let c = cursor.get(fence) ?? 0;
    while (c < at.length && at[c]! < i + 3) c++;
    cursor.set(fence, c);
    if (c < at.length) i = at[c]!; // props and closing fence left out
  }
  return kept.join("\n");
}

/**
 * The text a reader sees, one measured line per block. A page is its visible
 * text only (no style, script, attribute or data URI: `htmlReadableText`).
 * Markdown loses its `:::` fence lines (they carry stamps and attributes) and
 * the props block of an embed (a data blob, not prose).
 */
function measuredLines(body: string, html: boolean): string[] {
  const text = html
    ? htmlReadableText(body)
    : withoutEmbedProps(body).replace(/^[ \t]*:{3,}.*$/gm, "");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

const wordsOf = (lines: readonly string[]): string[] =>
  lines.flatMap((line) => line.match(/\S+/g) ?? []);

const charCount = (words: readonly string[]): number =>
  words.reduce((n, word) => n + word.length, 0);

/**
 * Does `after` change or remove more than {@link WHOLE_REWRITE_SHARE} of the
 * characters `before` had? Judged on the two texts, so every op of a patch
 * counts together, whatever it is. Text only added changes none.
 *
 * The cost follows the change, not the document: lines are matched first, and
 * words only inside a run of changed lines (a run the word matcher cannot
 * bridge counts as wholly changed). A change the line matcher cannot measure
 * at all counts as a rewrite. `html` measures a page by its visible text.
 */
export function isWholeRewrite(
  before: string,
  after: string,
  options: { html?: boolean } = {}
): boolean {
  const html = options.html === true;
  const was = measuredLines(before, html);
  const now = measuredLines(after, html);
  const total = charCount(wordsOf(was));
  if (total === 0) return false;
  const lines = matchSequences(was, now);
  if (!lines) return true;
  let changed = 0;
  let i = 0;
  let j = 0;
  const ends: Array<[number, number]> = [...lines, [was.length, now.length]];
  for (const [pi, pj] of ends) {
    const gone = wordsOf(was.slice(i, pi));
    if (gone.length > 0) {
      const kept = matchSequences(gone, wordsOf(now.slice(j, pj)));
      changed +=
        charCount(gone) - (kept ? charCount(kept.map(([k]) => gone[k]!)) : 0);
    }
    i = pi + 1;
    j = pj + 1;
  }
  return changed > total * WHOLE_REWRITE_SHARE;
}

// ─── Does an edit change a page's code ──────────────────────────────────────

/**
 * Does `after` change the code of an HTML page (`htmlCodeMarks` says what
 * counts and what it cannot see)? Compared as lists in document order, so a
 * moved, added, removed or edited script counts. Text, style and markup that
 * carry no code do not. Markdown has none: pass only an HTML body.
 */
export function changesPageCode(before: string, after: string): boolean {
  const was = htmlCodeMarks(before);
  const now = htmlCodeMarks(after);
  return was.length !== now.length || was.some((mark, i) => mark !== now[i]);
}

// ─── Previews ────────────────────────────────────────────────────────────────

/** The document with every section block cut out (a stable placeholder left). */
function outsideSections(markdown: string, blocks: SectionBlock[]): string[] {
  let out = "";
  let cursor = 0;
  for (const b of blocks) {
    out += markdown.slice(cursor, b.start) + `\u0000section:${b.id}\u0000`;
    cursor = b.end;
  }
  return (out + markdown.slice(cursor)).split("\n");
}

/** The one changed run of lines between two line lists (common prefix/suffix trimmed). */
function changedHunk(
  a: string[],
  b: string[]
): { before: string; after: string } | null {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  if (head === a.length && head === b.length) return null;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const clean = (lines: string[]) =>
    lines
      .join("\n")
      // eslint-disable-next-line no-control-regex -- NUL is this file's own section sentinel
      .replace(/\u0000section:[^\u0000]*\u0000/g, "")
      .trim();
  return {
    before: clean(a.slice(head, a.length - tail)),
    after: clean(b.slice(head, b.length - tail)),
  };
}

/**
 * What changed, per section: every section whose block text differs, plus one
 * hunk for the text outside sections. Derived from the whole before/after, so
 * every op kind (and any mix of them) previews the same way.
 */
export function previewPatch(before: string, after: string): SectionPreview[] {
  const was = sectionBlocks(before, parseSections(before));
  const now = sectionBlocks(after, parseSections(after));
  const previews: SectionPreview[] = [];
  const seen = new Set<string>();
  for (const b of now) {
    seen.add(b.id);
    const old = was.find((w) => w.id === b.id);
    if (old?.text === b.text) continue;
    previews.push({
      sectionId: b.id,
      title: b.title ?? old?.title ?? null,
      before: old?.text ?? "",
      after: b.text,
    });
  }
  for (const w of was) {
    if (seen.has(w.id)) continue;
    previews.push({
      sectionId: w.id,
      title: w.title,
      before: w.text,
      after: "",
    });
  }
  const outside = changedHunk(
    outsideSections(before, was),
    outsideSections(after, now)
  );
  if (outside && (outside.before || outside.after)) {
    previews.push({ sectionId: null, title: null, ...outside });
  }
  return previews;
}

// ─── The renderer ────────────────────────────────────────────────────────────

export interface RenderPatchOptions {
  writer: PatchWriter;
  allowRemovingEmbeds?: boolean;
  /** Stamped as `writtenAt`; injected so tests are deterministic. */
  now?: string;
}

/**
 * Apply `ops` to `content` and enforce every floor. Pure: the caller decides
 * whether the result is written, proposed or refused by governance.
 */
export function renderDocumentPatch(
  content: string,
  ops: readonly DocumentPatchOp[],
  options: RenderPatchOptions
): RenderedPatch {
  const { writer } = options;
  const now = options.now ?? new Date().toISOString();
  const before = parseSections(content);
  // A machine writer's floor must locate every human section first.
  if (writer.isMachine) refuseUnlocatable(before, "before");

  const replacedSections: string[] = [];
  let markdown = content;
  for (const op of ops) {
    markdown = applyOp(markdown, op, writer, now, replacedSections);
  }

  enforcePatchFloors(content, markdown, {
    isMachine: writer.isMachine,
    allowRemovingEmbeds: options.allowRemovingEmbeds,
  });

  return {
    markdown,
    previews: previewPatch(content, markdown),
    replacedSections,
    aiSectionsBefore: before.sections
      .filter((s) => sectionOwner(s) === "ai")
      .map((s) => ({
        id: s.id,
        refresher: s.attributes[REFRESHER_SECTION_ATTRIBUTE] ?? null,
      })),
  };
}

/**
 * The floors every content change by the patch door is held to, judged on the
 * text BEFORE and the text AFTER (so no op order, and no merge, can slip past
 * them): a machine writer leaves every human-owned section byte for byte and
 * mints none; no embed disappears unless removing it is the point; what was
 * locatable stays locatable. `renderDocumentPatch` runs them on its result,
 * and an approval that merges a draft with what was written since runs them
 * again on the merged text against the document as it is now
 * (`draft-merge.ts`): a section the person took over since is theirs.
 */
export function enforcePatchFloors(
  content: string,
  markdown: string,
  floors: { isMachine: boolean; allowRemovingEmbeds?: boolean }
): void {
  const before = parseSections(content);
  const after = parseSections(markdown);
  // A patch may not break what was locatable before it.
  if (!before.unterminatedId && before.duplicateIds.length === 0) {
    refuseUnlocatable(after, "after");
  }

  if (floors.isMachine) {
    const humanBefore = sectionBlocks(content, before).filter(
      (b) => b.owner === "human"
    );
    const humanAfter = sectionBlocks(markdown, after).filter(
      (b) => b.owner === "human"
    );
    for (const b of humanBefore) {
      if (!humanAfter.some((a) => a.id === b.id && a.text === b.text)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `This edit changes or removes section "${b.id}", which belongs to a person. The AI never rewrites a person's section — leave it byte-for-byte as it is.`,
        });
      }
    }
    const forged = humanAfter.find(
      (a) => !humanBefore.some((b) => b.id === a.id)
    );
    if (forged) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This edit adds section "${forged.id}" as a person's section. An agent's sections are written with owner="ai" (use upsert_section).`,
      });
    }
  }

  if (!floors.allowRemovingEmbeds) {
    const removed = removedEmbeds(content, markdown);
    if (removed.length > 0) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This edit removes ${removed.length === 1 ? "an embed" : `${removed.length} embeds`} (${removed.slice(0, 3).join(", ")}${removed.length > 3 ? ", …" : ""}). Keep them, or pass allow_removing_embeds: true if removing them is the point.`,
      });
    }
  }
}

// ─── The name ────────────────────────────────────────────────────────────────

/** A rename a patch carries: the document's name before and after. */
export interface PatchRename {
  before: string;
  after: string;
}

/**
 * The rename `ops` make to a document named `currentTitle`, or null when they
 * leave the name as it is. The LAST `set_title` wins (ops apply in order).
 * Refused, before anything is written or proposed:
 *   - a name the title door would drop (TITLES ARE DERIVED, NEVER MACHINE
 *     LABELS — vocabulary.md): a UUID, a build tag, the bare noun or verb. The
 *     test IS `buildObjectActionTitle`, so the two can never disagree;
 *   - a patch whose only ops are `set_title` and that changes nothing — an
 *     empty edit is never filed for a person to review.
 */
export function resolvePatchTitle(
  currentTitle: string,
  ops: readonly DocumentPatchOp[]
): PatchRename | null {
  let next: string | null = null;
  for (const op of ops) {
    if (op.op === "set_title") next = op.title;
  }
  if (next === null) return null;
  const head = buildObjectActionTitle({
    action: "update",
    objectKind: "document",
  });
  const named = buildObjectActionTitle({
    action: "update",
    objectKind: "document",
    objectName: next,
  });
  if (named === head) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `set_title: "${next}" is not a name a person would read (an id, a build tag or a bare word like "Document"). Give the document a human title.`,
    });
  }
  if (next === currentTitle) {
    if (ops.every((op) => op.op === "set_title")) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `set_title: the document is already named "${currentTitle}". Nothing to change.`,
      });
    }
    return null;
  }
  return { before: currentTitle, after: next };
}

/**
 * The living-document FIELDS `ops` set (`set_scope`, `set_refresher`), as
 * SENT — the last op of each kind wins; absent = unchanged. The door reads
 * them through the scope floor (`resolveDocumentScopeFields`) before the gate.
 */
export function resolvePatchFields(ops: readonly DocumentPatchOp[]): {
  scope?: Record<string, unknown> | null;
  refreshAutomationId?: string | null;
} {
  const out: {
    scope?: Record<string, unknown> | null;
    refreshAutomationId?: string | null;
  } = {};
  for (const op of ops) {
    if (op.op === "set_scope") out.scope = op.scope;
    if (op.op === "set_refresher") out.refreshAutomationId = op.automationId;
  }
  return out;
}

/**
 * Is every op a section write? Governance files those under the section keys.
 * A plain heading block (`form: "heading"`) is the person's own text, not a
 * section: it is a document update.
 */
export function isSectionOnlyPatch(ops: readonly DocumentPatchOp[]): boolean {
  return ops.every((op) => op.op === "upsert_section" && op.form !== "heading");
}

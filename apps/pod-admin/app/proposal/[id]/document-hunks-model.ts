/**
 * A document edit decided change by change, on the document itself. Pure.
 *
 * The inline view (`InlineDocument`) draws the whole document with the
 * request's changes placed in it (`place-regions.ts`). Each run of changed
 * blocks it draws (`changeRunSpans`) is a HUNK the reader can approve or reject
 * on its own. The pod applies a document request ATOMICALLY (`approve`
 * ignores `dispositions` for documents), so the decisions reach it the way
 * synap-app's document review already does (`planDocumentDecisions` in
 * synap-app `packages/hooks/src/proposal-types/documentChanges.ts`, ported
 * here, not imported: pod-admin cannot reach synap-app's packages, and
 * synap-app is maintenance-only, so it cannot be moved onto a shared one):
 *
 *   every hunk accepted   `approve`, the agent's ops untouched;
 *   every hunk rejected   `reject`;
 *   a mix                 `revise` the ops to one exact-once `replace_text`
 *                         per accepted hunk, then `approve` that revision.
 *                         The pod re-runs every floor and the base check at
 *                         approval, so the revision can never do more than
 *                         the reviewer saw;
 *   a hunk undecided      nothing is sent: the request stays proposed whole
 *                         (an undecided change is never dropped).
 *
 * The unit differs from synap-app's on purpose: a proposal's `preview` holds
 * one region per SECTION plus ONE region for every change outside sections
 * (`previewPatch`), so on a document without sections the preview unit is
 * the whole edit. A hunk here is what the reader sees as one change.
 *
 * The hunks are offered only when they are known to be exact (`hunkReviewOf`):
 * the request still waits, it only edits text, the document is still at the
 * revision the request was drafted on, every region is placed, and applying
 * every hunk's edit to the document gives the proposed document. Anything
 * else is decided whole, as before.
 */

import {
  changeRunSpans,
  type ChangeLine,
  type ChangeRunSpan,
  type DocumentChange,
  type TextChange,
} from "../../_lib/object/content/document-changes-model";
import { placeRegions } from "./place-regions";

export type HunkDecision = "accept" | "reject";

/** One change the reader decides: where the view draws it, and its edit. */
export interface DocumentHunk {
  /** Stable while the request and the document are unchanged. */
  id: string;
  /** The run of `whole.lines` the view draws it as. */
  run: ChangeRunSpan;
  /** Text that occurs exactly once in the document now. */
  old: string;
  /** What replaces it. */
  new: string;
}

export interface ReplaceTextOp {
  op: "replace_text";
  old: string;
  new: string;
}

// ─── Where each drawn block sits in the two texts ───────────────────────────

interface Span {
  start: number;
  end: number;
}

interface PlacedLine {
  /** In the document now (`whole.before`); null for an added block. */
  b: Span | null;
  /** In the proposed document (`whole.after`); null for a removed block. */
  a: Span | null;
}

/** `text` as whole lines of `src`, at or after `from`. */
function locate(src: string, text: string, from: number): Span | null {
  for (let at = src.indexOf(text, from); at !== -1;) {
    const end = at + text.length;
    if (
      (at === 0 || src[at - 1] === "\n") &&
      (end === src.length || src[end] === "\n")
    )
      return { start: at, end };
    at = src.indexOf(text, at + 1);
  }
  return null;
}

/**
 * Each drawn block's place in both texts, in order. A block is a run of whole
 * lines (`splitMarkdownBlocks`), so it is found from where the last one
 * ended; the blocks the view drops (a columns row's fences) are skipped over.
 */
function placeLines(
  lines: readonly ChangeLine[],
  before: string,
  after: string
): PlacedLine[] | null {
  let cb = 0;
  let ca = 0;
  const out: PlacedLine[] = [];
  for (const line of lines) {
    const bText =
      line.op === "same" || line.op === "del"
        ? line.text
        : line.op === "change"
          ? line.before
          : null;
    const aText =
      line.op === "same" || line.op === "add"
        ? line.text
        : line.op === "change"
          ? line.after
          : null;
    const b = bText === null ? null : locate(before, bText, cb);
    const a = aText === null ? null : locate(after, aText, ca);
    if ((bText !== null && !b) || (aText !== null && !a)) return null;
    if (b) cb = b.end;
    if (a) ca = a.end;
    out.push({ b, a });
  }
  return out;
}

// ─── Edits ───────────────────────────────────────────────────────────────────

/** Where `needle` starts in `haystack`, overlapping, as the pod counts (up to 21). */
function occurrences(haystack: string, needle: string): number[] {
  const at: number[] = [];
  for (
    let i = haystack.indexOf(needle);
    i !== -1 && at.length <= 20;
    i = haystack.indexOf(needle, i + 1)
  )
    at.push(i);
  return at;
}

/**
 * The ops applied in order, as the pod applies `replace_text` (each `old`
 * found exactly once at its turn), or the index of the first that is not.
 */
export function applyReplaceOps(
  content: string,
  ops: readonly ReplaceTextOp[]
): { ok: true; content: string } | { ok: false; failed: number } {
  let text = content;
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k]!;
    const at = op.old === "" ? [] : occurrences(text, op.old);
    if (at.length !== 1) return { ok: false, failed: k };
    text = text.slice(0, at[0]) + op.new + text.slice(at[0]! + op.old.length);
  }
  return { ok: true, content: text };
}

const blank = (s: string) => /^\s*$/.test(s);

/** Neighbours a hunk's edit may grow over to be unique (unchanged blocks only). */
const MAX_CONTEXT = 6;

/**
 * One hunk's edit: the text it replaces in the document now, and with what.
 * A pure addition or removal takes the blank gap before it (so no stray blank
 * lines are left), and any edit with no text of its own, or text found more
 * than once, grows over the unchanged blocks around it until it is unique.
 */
function hunkEdit(
  run: ChangeRunSpan,
  lines: readonly ChangeLine[],
  placed: readonly PlacedLine[],
  before: string,
  after: string
): { old: string; new: string } | null {
  const inRun = placed.slice(run.start, run.end);
  const bs = inRun.filter((p) => p.b).map((p) => p.b!);
  const as = inRun.filter((p) => p.a).map((p) => p.a!);
  const prev = run.start > 0 ? placed[run.start - 1]! : null;
  const next = run.end < placed.length ? placed[run.end]! : null;
  // The neighbours are unchanged blocks: placed on both sides.
  const anchorB = prev?.b?.end ?? next?.b?.start ?? 0;
  const anchorA = prev?.a?.end ?? next?.a?.start ?? 0;
  let os = bs.length ? bs[0]!.start : anchorB;
  let oe = bs.length ? bs[bs.length - 1]!.end : anchorB;
  let ns = as.length ? as[0]!.start : anchorA;
  let ne = as.length ? as[as.length - 1]!.end : anchorA;
  // A block only removed, or only added, after an unchanged one: its gap goes
  // with it (when that gap is only blank lines: never a dropped fence).
  if (prev?.b && prev.a && (!bs.length || !as.length)) {
    if (
      blank(before.slice(prev.b.end, os)) &&
      blank(after.slice(prev.a.end, ns))
    ) {
      os = prev.b.end;
      ns = prev.a.end;
    }
  }
  let left = run.start - 1;
  let right = run.end;
  for (let grown = 0; ; grown++) {
    const old = before.slice(os, oe);
    if (old.trim() !== "" && occurrences(before, old).length === 1)
      return { old, new: after.slice(ns, ne) };
    if (grown >= MAX_CONTEXT) return null;
    const l = left >= 0 && lines[left]!.op === "same" ? placed[left]! : null;
    const r =
      right < lines.length && lines[right]!.op === "same"
        ? placed[right]!
        : null;
    // Before first (an addition reads as "after this paragraph"), then after.
    if (l?.b && l.a && (grown % 2 === 0 || !r)) {
      os = l.b.start;
      ns = l.a.start;
      left--;
    } else if (r?.b && r.a) {
      oe = r.b.end;
      ne = r.a.end;
      right++;
    } else return null;
  }
}

/** Blank-line runs and the ends do not change what a document reads as. */
const normalized = (s: string) =>
  s
    .replace(/(?<![ \t])[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/**
 * The hunks of a document drawn with its changes (`placeRegions(...).whole`),
 * or null when they cannot be decided one by one EXACTLY: a block that cannot
 * be found, an edit that cannot be made unique, or edits that, all applied,
 * do not give the proposed document.
 */
export function documentHunks(whole: TextChange): DocumentHunk[] | null {
  const { before, after, lines } = whole;
  const placed = placeLines(lines, before, after);
  if (!placed) return null;
  const hunks: DocumentHunk[] = [];
  for (const [k, run] of changeRunSpans(lines).entries()) {
    const edit = hunkEdit(run, lines, placed, before, after);
    if (!edit) return null;
    hunks.push({ id: `hunk-${k}`, run, ...edit });
  }
  const all = applyReplaceOps(before, hunks.map(toOp));
  if (!all.ok || normalized(all.content) !== normalized(after)) return null;
  return hunks;
}

const toOp = (h: DocumentHunk): ReplaceTextOp => ({
  op: "replace_text",
  old: h.old,
  new: h.new,
});

// ─── When a request is decided hunk by hunk ─────────────────────────────────

/** Ops that only change the document's text: every other kind is decided whole. */
const TEXT_OPS: ReadonlySet<string> = new Set([
  "replace_text",
  "upsert_section",
  "append",
  "insert_embed",
  "replace_all",
]);

/** Why a request is decided whole on its document (nothing to say to the reader). */
export type WholeOnly =
  "not-pending" | "not-text" | "moved" | "unplaced" | "inexact" | "one-change";

export type HunkReview =
  { kind: "hunks"; hunks: DocumentHunk[] } | { kind: "whole"; why: WholeOnly };

/**
 * The document was written to after this edit was drafted: its revision is no
 * longer the one the edit names. False when either is unknown (nothing is
 * claimed). `payload` is the request's own data.
 */
export function movedSinceDraft(
  payload: unknown,
  liveRevision: number | null
): boolean {
  const base = (payload as { baseRevision?: unknown } | null | undefined)
    ?.baseRevision;
  return (
    typeof base === "number" && liveRevision !== null && base !== liveRevision
  );
}

/**
 * Whether this request is decided hunk by hunk on the document as it is now
 * (`live`, with its `contentRevision`), and its hunks. `payload` is the
 * request's own data (`ops`, `baseRevision`); `regions` its `documentChanges`.
 */
export function hunkReviewOf(args: {
  payload: unknown;
  status: string;
  live: { content: string; revision: number | null };
  regions: readonly DocumentChange[];
}): HunkReview {
  if (args.status !== "pending") return { kind: "whole", why: "not-pending" };
  const p = (args.payload ?? {}) as { ops?: unknown; baseRevision?: unknown };
  const ops = Array.isArray(p.ops) ? (p.ops as unknown[]) : [];
  const textOnly =
    ops.length > 0 &&
    ops.every(
      (op) =>
        !!op &&
        typeof op === "object" &&
        TEXT_OPS.has(String((op as { op?: unknown }).op))
    );
  if (!textOnly) return { kind: "whole", why: "not-text" };
  // Moved since it was drafted: the pod would merge the edit with what was
  // written since; a hunk's text, read on the document NOW, might not be on
  // the text it merges from. Decided whole, as drafted.
  if (
    typeof p.baseRevision !== "number" ||
    args.live.revision === null ||
    p.baseRevision !== args.live.revision
  )
    return { kind: "whole", why: "moved" };
  const placed = placeRegions({
    live: args.live.content,
    regions: args.regions,
    anchor: "before",
  });
  if (placed.drifted.length > 0 || placed.apart.length > 0)
    return { kind: "whole", why: "unplaced" };
  const hunks = documentHunks(placed.whole);
  if (!hunks) return { kind: "whole", why: "inexact" };
  if (hunks.length < 2) return { kind: "whole", why: "one-change" };
  return { kind: "hunks", hunks };
}

// ─── Decisions → one door call ───────────────────────────────────────────────

export interface HunkCounts {
  total: number;
  accepted: number;
  rejected: number;
  undecided: number;
}

export function hunkCounts(
  hunks: readonly DocumentHunk[],
  decisions: Readonly<Record<string, HunkDecision | undefined>>
): HunkCounts {
  const accepted = hunks.filter((h) => decisions[h.id] === "accept").length;
  const rejected = hunks.filter((h) => decisions[h.id] === "reject").length;
  return {
    total: hunks.length,
    accepted,
    rejected,
    undecided: hunks.length - accepted - rejected,
  };
}

/**
 * What the decisions on one request send (see the file's head):
 *   undecided       a hunk is still to decide: nothing;
 *   approve/reject  every hunk the same way: the request whole;
 *   partial         the accepted hunks' edits, for `revise` then `approve`;
 *   unexpressible   an accepted hunk's edit is no longer exactly once in the
 *                   document once the ones before it applied: decided whole.
 */
export type HunkPlan =
  | { kind: "undecided"; left: number }
  | { kind: "approve" }
  | { kind: "reject" }
  | { kind: "partial"; ops: ReplaceTextOp[] }
  | { kind: "unexpressible"; hunkId: string };

export function planHunkDecisions(
  live: string,
  hunks: readonly DocumentHunk[],
  decisions: Readonly<Record<string, HunkDecision | undefined>>
): HunkPlan {
  const counts = hunkCounts(hunks, decisions);
  if (counts.total === 0 || counts.undecided > 0)
    return { kind: "undecided", left: counts.undecided };
  if (counts.accepted === counts.total) return { kind: "approve" };
  if (counts.accepted === 0) return { kind: "reject" };
  const accepted = hunks.filter((h) => decisions[h.id] === "accept");
  const ops = accepted.map(toOp);
  const applied = applyReplaceOps(live, ops);
  if (!applied.ok)
    return { kind: "unexpressible", hunkId: accepted[applied.failed]!.id };
  return { kind: "partial", ops };
}

/**
 * The request's payload as stored: a pending proposal nests it under
 * `data.data`, an older one carries it flat. The same reading the pod's
 * `documentPatchPayload` (`services/document-patch/document-edit-undo.ts`)
 * makes when it applies the approval.
 */
function nested(envelope: Record<string, unknown>): boolean {
  return (
    !!envelope.data &&
    typeof envelope.data === "object" &&
    !Array.isArray(envelope.data) &&
    !Array.isArray(envelope.ops)
  );
}

/**
 * The `proposals.revise` data of a partial plan: the stored payload with its
 * ops replaced by the accepted hunks' edits and its preview by what they
 * change, at the level the payload is stored at (the revise door merges it
 * over the envelope's top level). Its base revision and every other field
 * are kept, so the approval checks the base the request was drafted on.
 */
export function revisedDocumentData(
  envelope: unknown,
  ops: readonly ReplaceTextOp[],
  /** How many changes the request had: what "Kept N of M" says after. */
  of: number
): Record<string, unknown> {
  const env = (envelope ?? {}) as Record<string, unknown>;
  const edit = {
    ops: [...ops],
    preview: ops.map((op) => ({
      sectionId: null,
      title: null,
      before: op.old,
      after: op.new,
    })),
  };
  // The decision outlives the revision: the ops now hold only what was kept,
  // so the total is recorded at the envelope's top level (`keptOfHunks`).
  const hunkReview = { kept: ops.length, of };
  // Nested: `data` is replaced whole by the merge, so it carries the rest of
  // the payload too. Flat: only the two fields that change.
  return nested(env)
    ? {
        data: { ...(env.data as Record<string, unknown>), ...edit },
        hunkReview,
      }
    : { ...edit, hunkReview };
}

/**
 * "Kept 2 of 3" for a document edit approved with some changes left out, read
 * from what `revisedDocumentData` recorded. The same `{ kept, of }` a board
 * change's `keptOfItems` gives, so the decided line says it with the one
 * `decided.kept` line. Null when the request applied whole.
 */
export function keptOfHunks(
  data: unknown
): { kept: number; of: number } | null {
  const r = (data as { hunkReview?: unknown } | null)?.hunkReview as
    { kept?: unknown; of?: unknown } | undefined;
  if (!r || typeof r.kept !== "number" || typeof r.of !== "number") return null;
  return Number.isInteger(r.kept) && Number.isInteger(r.of) && r.kept < r.of
    ? { kept: r.kept, of: r.of }
    : null;
}

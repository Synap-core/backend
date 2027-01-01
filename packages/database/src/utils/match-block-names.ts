/**
 * Which paragraph of a new text is which paragraph of the old one.
 *
 * Every named block of a markdown document has a lasting name, kept beside the
 * document (`document_block_names`), never inside its text. This module is the
 * pure half: it cuts a text into the blocks that get a name, and says which
 * old block each new block is. `keep-block-names.ts` stores the result.
 *
 * THE RULE: a name is never wrong; a lost name is fine. So every step below
 * links two blocks only on evidence, and leaves them apart when two answers
 * are close. Steps run from the strongest evidence to the weakest:
 *   1. identical text, found in one place before and one place after (a move
 *      included);
 *   2. identical text found several times (twins): told apart by neighbours
 *      already linked;
 *   3. a heading reworded between two unchanged neighbours;
 *   4. the exact text of a removed block coming back (undo, restore, a cut
 *      pasted one save later);
 *   5. a block split in two to four, or two to four joined;
 *   6. an edited block: most words shared, and clearly the best match both
 *      ways. A block of fewer than `MIN_WORDS` words never gets here: shared
 *      words mean little in a short text.
 *
 * Pure: no I/O, no clock, no randomness. The same input gives the same links.
 */
import { createHash } from "node:crypto";
import {
  isFrameFenceBlock,
  sectionContainerBody,
  splitMarkdownBlocks,
} from "@synap-core/markdown-core/diff";
import {
  closesFence,
  opensFence,
  parseContainerOpener,
  type FenceState,
} from "@synap-core/markdown-core/scan";

// ─── Blocks ──────────────────────────────────────────────────────────────────

/** A heading carries its level (`h1`…`h6`): a level is never edited across. */
export type BlockKind =
  | "section"
  | "embed"
  | "code"
  | "table"
  | "list"
  | "quote"
  | "paragraph"
  | `h${1 | 2 | 3 | 4 | 5 | 6}`;

export interface NamedBlock {
  kind: BlockKind;
  text: string;
  /** Of the kind and the text (a section: of its id, which outlives its title). */
  hash: string;
}

/** Sections nest; past this depth a section stays one block. */
const MAX_SECTION_DEPTH = 8;

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const CONTAINER_OPEN = /^\s{0,3}:{3,}\s*[A-Za-z]/;
const CONTAINER_CLOSE = /^\s{0,3}:{3,}\s*$/;
const TABLE_RULE = /^[|: \t-]+$/;
const LIST_ITEM = /^\s{0,3}(?:[-+*]|\d{1,9}[.)])(?:\s|$)/;

function kindOf(text: string): BlockKind {
  const [first = "", second] = text.split("\n", 2);
  const heading = ATX_HEADING.exec(first);
  if (heading) return `h${heading[1]!.length}` as BlockKind;
  if (CONTAINER_OPEN.test(first)) return "embed";
  if (opensFence(first)) return "code";
  if (first.includes("|") && second?.includes("-") && TABLE_RULE.test(second))
    return "table";
  if (LIST_ITEM.test(first)) return "list";
  if (/^\s{0,3}>/.test(first)) return "quote";
  return "paragraph";
}

function named(kind: BlockKind, text: string, key = text): NamedBlock {
  const lines = [key.replace(/[ \t]+$/gm, "")];
  const hash = createHash("sha256")
    .update(`${kind}\n${lines.join("\n")}`)
    .digest("base64url")
    .slice(0, 22);
  return { kind, text, hash };
}

const firstLine = (text: string) => text.split("\n", 1)[0]!.trim();

/**
 * `splitMarkdownBlocks` keeps `## Title` and the text on its next line in one
 * piece. Here a heading is a block of its own, outside code and containers.
 */
function cutAtHeadings(block: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let fence: FenceState | null = null;
  let depth = 0;
  const flush = () => {
    if (current.length > 0) out.push(current.join("\n"));
    current = [];
  };
  for (const line of block.split("\n")) {
    if (fence) {
      if (closesFence(line, fence)) fence = null;
    } else if ((fence = opensFence(line))) {
      // Inside a code sample `#` is not a heading.
    } else if (CONTAINER_OPEN.test(line)) {
      depth++;
    } else if (depth > 0 && CONTAINER_CLOSE.test(line)) {
      depth--;
    } else if (depth === 0 && ATX_HEADING.test(line)) {
      flush();
      out.push(line);
      continue;
    }
    current.push(line);
  }
  flush();
  return out;
}

/**
 * The blocks of a markdown text that get a name, in order: the blocks every
 * diff reads (`splitMarkdownBlocks`), with each heading on its own, and with
 * the content of a `synap-section` cut like the document's. The section itself
 * is a block too. The fence lines of columns are layout and get no name.
 */
export function splitNamedBlocks(markdown: string): NamedBlock[] {
  const out: NamedBlock[] = [];
  const walk = (text: string, depth: number) => {
    for (const block of splitMarkdownBlocks(text)) {
      if (isFrameFenceBlock(block)) continue;
      const opener = parseContainerOpener(firstLine(block));
      const body =
        opener?.name === "synap-section" && depth < MAX_SECTION_DEPTH
          ? sectionContainerBody(block)
          : block;
      if (opener && body !== block) {
        const id = opener.attributes.id;
        const line = firstLine(block);
        out.push(named("section", line, id ? `id:${id}` : line));
        walk(body, depth + 1);
        continue;
      }
      for (const piece of cutAtHeadings(block))
        out.push(named(kindOf(piece), piece));
    }
  };
  walk(markdown.replace(/\r\n?/g, "\n"), 0);
  return out;
}

// ─── Matching ────────────────────────────────────────────────────────────────

/** A block of the old text. Without `block` (its text is not at hand) only steps 1 and 2 can link it. */
export interface OldBlock {
  hash: string;
  block?: NamedBlock;
}

export type BlockLink =
  "same" | "twin" | "renamed" | "split" | "joined" | "edited" | "moved";

export interface BlockMatch {
  /** Per new block: the old block it is, or null. Each old block is used once. */
  from: Array<{ old: number; how: BlockLink } | null>;
  /** Per new block left apart: the removed block whose exact text it is. */
  back: Array<number | null>;
}

/** Fewer words than this: identical text or nothing. */
export const MIN_WORDS = 6;
/** Under this many words, a one-word difference weighs more: ask for more. */
const SHORT_WORDS = 12;
const EDITED = 0.6;
const EDITED_SHORT = 0.75;
/** An edited block found elsewhere in the document. */
const MOVED = 0.8;
const MOVED_MIN_WORDS = 8;
/** How far ahead of the second best a match must be. */
const MARGIN = 0.15;
/** A second new block this much like the old one: one of them is a copy. */
const SECOND_MAX = 0.4;
/** A text that holds the whole other one, unbroken: written on, or cut short. */
const CONTAINED = 0.9;
const CONTAINED_MIN_WORDS = 8;
/** Split and join: how much of the whole the parts must account for. */
const COVERED = 0.9;
const MAX_PARTS = 4;
/** A removed block comes back on its exact text, when that text is this long. */
const BACK_MIN_CHARS = 40;
/** Word look-ups before the edited step gives up: every block left is new. */
const MAX_WORK = 1_500_000;

interface Bag {
  kind: BlockKind;
  words: string[];
  counts: Map<string, number>;
  joined?: string;
}

function bagOf(block: NamedBlock): Bag {
  const words =
    block.text.toLowerCase().match(/[\p{Letter}\p{Number}]+/gu) ?? [];
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  return { kind: block.kind, words, counts };
}

function shared(a: Bag, b: Bag): number {
  const [small, large] = a.counts.size <= b.counts.size ? [a, b] : [b, a];
  let n = 0;
  for (const [w, c] of small.counts) n += Math.min(c, large.counts.get(w) ?? 0);
  return n;
}

const joinedWords = (bag: Bag) => (bag.joined ??= ` ${bag.words.join(" ")} `);

/** Words shared (0 to 1), and the score that ranks the pair. */
function score(a: Bag, b: Bag): { dice: number; rank: number } {
  const total = a.words.length + b.words.length;
  const n = shared(a, b);
  const dice = total === 0 ? 0 : (2 * n) / total;
  const [small, large] = a.words.length <= b.words.length ? [a, b] : [b, a];
  const contained =
    dice < CONTAINED &&
    n === small.words.length &&
    n >= CONTAINED_MIN_WORDS &&
    joinedWords(large).includes(joinedWords(small));
  return { dice, rank: contained ? CONTAINED : dice };
}

interface Run {
  hash: string;
  start: number;
  length: number;
}

/** Neighbouring identical blocks, taken as one: they cannot be told apart. */
function runsOf(blocks: readonly { hash: string }[]): Run[] {
  const runs: Run[] = [];
  blocks.forEach(({ hash }, i) => {
    const last = runs[runs.length - 1];
    if (last?.hash === hash) last.length++;
    else runs.push({ hash, start: i, length: 1 });
  });
  return runs;
}

interface Occurrences {
  runs: Run[];
  /** Blocks, all runs together. */
  blocks: number;
}

function byHash(runs: readonly Run[]): Map<string, Occurrences> {
  const map = new Map<string, Occurrences>();
  for (const run of runs) {
    let found = map.get(run.hash);
    if (!found) map.set(run.hash, (found = { runs: [], blocks: 0 }));
    found.runs.push(run);
    found.blocks += run.length;
  }
  return map;
}

/** The longest chain of links that keeps the document's order. */
function inOrder(from: BlockMatch["from"]): Array<[number, number]> {
  const links: Array<[number, number]> = [];
  from.forEach((link, j) => link && links.push([link.old, j]));
  const tails: number[] = [];
  const before: number[] = [];
  links.forEach(([old], at) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (links[tails[mid]!]![0] < old) lo = mid + 1;
      else hi = mid;
    }
    before[at] = lo > 0 ? tails[lo - 1]! : -1;
    tails[lo] = at;
  });
  const chain: Array<[number, number]> = [];
  for (let at = tails[tails.length - 1] ?? -1; at >= 0; at = before[at]!)
    chain.push(links[at]!);
  return chain.reverse();
}

/** Which gap between two chain links each position sits in. */
function gapsOf(length: number, anchors: readonly number[]): Int32Array {
  const gaps = new Int32Array(length);
  let passed = 0;
  for (let i = 0; i < length; i++) {
    while (passed < anchors.length && anchors[passed]! <= i) passed++;
    gaps[i] = passed;
  }
  return gaps;
}

/**
 * Link the blocks of a new text to those of the old one. `retired` holds the
 * hashes of blocks removed earlier.
 */
export function matchBlocks(
  before: readonly OldBlock[],
  after: readonly NamedBlock[],
  retired: readonly string[] = []
): BlockMatch {
  // Test-first, a second wrong rule: every name stays at its place.
  void retired;
  return {
    from: after.map((_, j) =>
      j < before.length ? { old: j, how: "same" as const } : null
    ),
    back: after.map(() => null),
  };
}

/**
 * Which paragraph of a new text is which paragraph of the old one.
 *
 * Every named block of a markdown document has a lasting name, kept beside the
 * document, never inside its text. This module is the pure half: it cuts a
 * text into the blocks that get a name, and says which old block each new
 * block is. `keep-block-names.ts` stores the result.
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
import { SECTION_DIRECTIVE } from "@synap-core/markdown-core/embeds";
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
  // Spaces at a line's end are not a change. By line, never one regex over
  // the text: on a long run of spaces that is quadratic.
  const lines = key.split("\n").map((line) => line.trimEnd());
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
        opener?.name === SECTION_DIRECTIVE && depth < MAX_SECTION_DEPTH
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
  const from: BlockMatch["from"] = after.map(() => null);
  const back: BlockMatch["back"] = after.map(() => null);
  const taken: boolean[] = before.map(() => false);
  const link = (old: number, j: number, how: BlockLink) => {
    from[j] = { old, how };
    taken[old] = true;
  };
  const linkRun = (old: Run, run: Run, how: BlockLink) => {
    for (let k = 0; k < run.length; k++)
      link(old.start + k, run.start + k, how);
  };

  // 1. Identical text in one place on each side.
  const oldRuns = byHash(runsOf(before));
  const newRuns = byHash(runsOf(after));
  const twins: Run[] = [];
  for (const [hash, now] of newRuns) {
    const old = oldRuns.get(hash);
    if (!old) continue;
    if (
      now.runs.length === 1 &&
      old.runs.length === 1 &&
      now.blocks === old.blocks
    )
      linkRun(old.runs[0]!, now.runs[0]!, "same");
    else twins.push(...now.runs);
  }

  // 2. Twins. A neighbour already linked points at one old run; both pointing
  //    at the same one settles it. One alone settles it only when no twin was
  //    added or removed: otherwise the missing one may be this one. Each link
  //    asks the runs beside it again, and the sure answers always go first.
  if (twins.length > 0) {
    const oldByStart = new Map<number, Run>();
    const oldByEnd = new Map<number, Run>();
    for (const { runs } of oldRuns.values())
      for (const run of runs) {
        oldByStart.set(run.start, run);
        oldByEnd.set(run.start + run.length, run);
      }
    const twinByStart = new Map(twins.map((run) => [run.start, run]));
    const twinByEnd = new Map(
      twins.map((run) => [run.start + run.length, run])
    );
    const fits = (old: Run | undefined, run: Run) =>
      old?.hash === run.hash && old.length === run.length && !taken[old.start]
        ? old
        : undefined;
    const settle = (run: Run, alone: boolean): boolean => {
      if (from[run.start]) return false;
      const end = run.start + run.length;
      const prev = run.start === 0 ? -1 : from[run.start - 1]?.old;
      const next = end === after.length ? before.length : from[end]?.old;
      const byPrev =
        prev === undefined ? undefined : fits(oldByStart.get(prev + 1), run);
      const byNext =
        next === undefined ? undefined : fits(oldByEnd.get(next), run);
      let old: Run | undefined;
      if (byPrev && byNext) old = byPrev === byNext ? byPrev : undefined;
      else if (
        alone &&
        newRuns.get(run.hash)!.blocks === oldRuns.get(run.hash)!.blocks
      )
        old = byPrev ?? byNext;
      if (!old) return false;
      linkRun(old, run, "twin");
      return true;
    };
    const both = [...twins];
    const alone = [...twins];
    while (both.length > 0 || alone.length > 0) {
      const sureOnly = both.length > 0;
      const run = (sureOnly ? both : alone).pop()!;
      if (!settle(run, !sureOnly)) continue;
      for (const beside of [
        twinByEnd.get(run.start),
        twinByStart.get(run.start + run.length),
      ])
        if (beside && !from[beside.start]) {
          both.push(beside);
          alone.push(beside);
        }
    }
  }

  // 3. A heading reworded: same level, and both neighbours are the very
  //    blocks they were. The document's start counts as an unchanged one.
  const exact = from.map((l) => l?.old);
  after.forEach((block, j) => {
    if (from[j] || !/^h[1-6]$/.test(block.kind) || j + 1 >= after.length)
      return;
    // Words the old text already had are another heading, moved or copied here.
    if (oldRuns.has(block.hash)) return;
    const old =
      j === 0 ? 0 : exact[j - 1] === undefined ? -1 : exact[j - 1]! + 1;
    if (old < 0 || old >= before.length || taken[old]) return;
    if (newRuns.has(before[old]!.hash)) return;
    if (before[old]!.block?.kind !== block.kind || exact[j + 1] !== old + 1)
      return;
    link(old, j, "renamed");
  });

  // 4. Removed earlier, and back word for word. Never for a copy of a block
  //    the old text still held.
  const removed = byHash(runsOf(retired.map((hash) => ({ hash }))));
  after.forEach((block, j) => {
    if (from[j] || block.text.length < BACK_MIN_CHARS) return;
    if (oldRuns.has(block.hash) || newRuns.get(block.hash)!.blocks !== 1)
      return;
    const gone = removed.get(block.hash);
    if (gone?.blocks === 1) back[j] = gone.runs[0]!.start;
  });

  const chain = inOrder(from);
  const oldGap = gapsOf(
    before.length,
    chain.map(([old]) => old)
  );
  const newGap = gapsOf(
    after.length,
    chain.map(([, j]) => j)
  );
  const oldBags = new Map<number, Bag>();
  const newBags = new Map<number, Bag>();
  const oldBag = (i: number): Bag | null => {
    const block = before[i]!.block;
    if (!block) return null;
    let bag = oldBags.get(i);
    if (!bag) oldBags.set(i, (bag = bagOf(block)));
    return bag;
  };
  const newBag = (j: number): Bag => {
    let bag = newBags.get(j);
    if (!bag) newBags.set(j, (bag = bagOf(after[j]!)));
    return bag;
  };
  const freeOld = () =>
    before.flatMap((b, i) =>
      !taken[i] && b.block && b.block.kind !== "section" ? [i] : []
    );
  const freeNew = () =>
    after.flatMap((b, j) =>
      !from[j] && back[j] === null && b.kind !== "section" ? [j] : []
    );

  // An embed is the object its first line names: same line, once on each
  // side, in the same place. Another line is another object, however alike.
  const embedsByLine = (blocks: ReadonlyArray<NamedBlock | undefined>) => {
    const at = new Map<string, number[]>();
    blocks.forEach((b, k) => {
      if (b?.kind !== "embed") return;
      const line = firstLine(b.text);
      const seen = at.get(line);
      if (seen) seen.push(k);
      else at.set(line, [k]);
    });
    return at;
  };
  const newEmbeds = embedsByLine(after);
  const oldEmbeds = embedsByLine(before.map((b) => b.block));
  for (const [line, [j, ...more]] of newEmbeds) {
    const [old, ...others] = oldEmbeds.get(line) ?? [];
    if (j === undefined || old === undefined) continue;
    if (more.length > 0 || others.length > 0 || !line.includes("{")) continue;
    if (
      !from[j] &&
      back[j] === null &&
      !taken[old] &&
      oldGap[old] === newGap[j]
    )
      link(old, j, "edited");
  }

  const words = (kind: BlockKind) => kind !== "embed" && kind !== "section";

  // 5. One block that became neighbours, or neighbours that became one. The
  //    part with the most words of the whole carries the name; the first one
  //    when equal. `whole` and the parts are on opposite sides.
  const partsOf = (
    whole: Bag,
    start: number,
    usable: (at: number) => Bag | null
  ): { length: number; largest: number } | null => {
    if (whole.words.length < SHORT_WORDS) return null;
    const left = new Map(whole.counts);
    let covered = 0;
    let total = 0;
    let largest = start;
    let most = 0;
    for (let k = 0; k < MAX_PARTS; k++) {
      const part = usable(start + k);
      if (!part || part.kind !== whole.kind || part.words.length === 0)
        return null;
      let here = 0;
      for (const w of part.words) {
        const n = left.get(w) ?? 0;
        if (n > 0) {
          left.set(w, n - 1);
          here++;
        }
      }
      // Cut, not reworded: a part with a word of its own may be a copy.
      if (here < part.words.length) return null;
      covered += here;
      total += part.words.length;
      if (here > most) {
        most = here;
        largest = start + k;
      }
      if (
        k > 0 &&
        covered / whole.words.length >= COVERED &&
        total / whole.words.length <= 2 - COVERED
      )
        return most >= MIN_WORDS ? { length: k + 1, largest } : null;
    }
    return null;
  };
  type Parts = { old: number[]; now: number[]; i: number; j: number };
  const found: Array<Parts & { how: BlockLink }> = [];
  const olds = freeOld().filter((i) => words(before[i]!.block!.kind));
  const news = freeNew().filter((j) => words(after[j]!.kind));
  const isOld = new Set(olds);
  const isNew = new Set(news);
  const newByGap = new Map<number, number[]>();
  for (const j of news) {
    const list = newByGap.get(newGap[j]!);
    if (list) list.push(j);
    else newByGap.set(newGap[j]!, [j]);
  }
  const span = (start: number, length: number) =>
    Array.from({ length }, (_, k) => start + k);
  /** Another part of `whole` outside the ones found: a copy is among them. */
  const more = (
    whole: Bag,
    found: readonly number[],
    all: readonly number[],
    bag: (at: number) => Bag | null
  ) =>
    all.some((at) => {
      if (found.includes(at)) return false;
      const other = bag(at)!;
      return (
        other.kind === whole.kind &&
        other.words.length > 0 &&
        shared(other, whole) / other.words.length >= 0.5
      );
    });
  let work = 0;
  const spend = (bag: Bag) => (work += bag.counts.size + 1) <= MAX_WORK;
  for (const i of olds) {
    const gap = oldGap[i]!;
    for (const j of newByGap.get(gap) ?? []) {
      const a = oldBag(i)!;
      const b = newBag(j);
      if (!spend(a) || !spend(b)) return { from, back };
      const split = partsOf(a, j, (at) =>
        isNew.has(at) && newGap[at] === gap ? newBag(at) : null
      );
      if (split && !more(a, span(j, split.length), news, newBag))
        found.push({
          old: [i],
          now: span(j, split.length),
          i,
          j: split.largest,
          how: "split",
        });
      const join = partsOf(b, i, (at) =>
        isOld.has(at) && oldGap[at] === gap ? oldBag(at) : null
      );
      if (join && !more(b, span(i, join.length), olds, oldBag))
        found.push({
          old: span(i, join.length),
          now: [j],
          i: join.largest,
          j,
          how: "joined",
        });
    }
  }
  // Every block of a split or a join is spoken for: none goes on to look like
  // an edit of something else. Two findings over one block stand only when
  // they name the same pair.
  const spokenOld = new Map<number, string | null>();
  const spokenNew = new Map<number, string | null>();
  const speak = (
    map: Map<number, string | null>,
    at: number,
    pair: string
  ): void => {
    map.set(at, !map.has(at) || map.get(at) === pair ? pair : null);
  };
  for (const f of found) {
    const pair = `${f.i}:${f.j}`;
    f.old.forEach((i) => speak(spokenOld, i, pair));
    f.now.forEach((j) => speak(spokenNew, j, pair));
  }
  for (const f of found)
    if (
      !from[f.j] &&
      f.old.every((i) => spokenOld.get(i)) &&
      f.now.every((j) => spokenNew.get(j))
    )
      link(f.i, f.j, f.how);

  // 6. Edited. Every pair is scored before any is linked, so a close second
  //    is always seen.
  const left = olds.filter(
    (i) => !spokenOld.has(i) && oldBag(i)!.words.length >= MIN_WORDS
  );
  const right = news.filter(
    (j) => !spokenNew.has(j) && newBag(j).words.length >= MIN_WORDS
  );
  interface Best {
    at: number;
    rank: number;
    dice: number;
    second: number;
  }
  const none = (): Best => ({ at: -1, rank: 0, dice: 0, second: 0 });
  const seen = (best: Best, at: number, s: { dice: number; rank: number }) => {
    if (s.rank > best.rank) {
      best.second = best.rank;
      best.at = at;
      best.rank = s.rank;
      best.dice = s.dice;
    } else if (s.rank > best.second) best.second = s.rank;
  };
  const forNew = new Map(right.map((j) => [j, none()]));
  const forOld = new Map(left.map((i) => [i, none()]));
  for (const i of left)
    for (const j of right) {
      const a = oldBag(i)!;
      const b = newBag(j);
      if (a.kind !== b.kind) continue;
      if (!spend(a.counts.size < b.counts.size ? a : b)) return { from, back };
      const scored = score(a, b);
      seen(forNew.get(j)!, i, scored);
      seen(forOld.get(i)!, j, scored);
    }
  const sure: Array<[number, number, BlockLink]> = [];
  for (const j of right) {
    const best = forNew.get(j)!;
    if (best.at < 0) continue;
    const i = best.at;
    const other = forOld.get(i)!;
    if (other.at !== j) continue;
    if (best.rank - Math.max(best.second, other.second) < MARGIN) continue;
    const a = oldBag(i)!;
    const b = newBag(j);
    const fewest = Math.min(a.words.length, b.words.length);
    const here = oldGap[i] === newGap[j];
    if (other.second >= SECOND_MAX) continue;
    // A short text says too little when something else is new beside it.
    if (
      here &&
      fewest < SHORT_WORDS &&
      news.some((k) => k !== j && newGap[k] === newGap[j])
    )
      continue;
    // Elsewhere only when its old place is left empty: with something new
    // there, that may be the block rewritten, and this one a copy of it.
    const enough = here
      ? best.rank >= (fewest < SHORT_WORDS ? EDITED_SHORT : EDITED)
      : best.dice >= MOVED &&
        fewest >= MOVED_MIN_WORDS &&
        !newByGap.has(oldGap[i]!);
    if (!enough) continue;
    // Written on, or cut short: another block beside it with half its words in
    // the same text makes it a join or a split nobody can settle.
    if (best.dice < EDITED) {
      const beside =
        a.words.length < b.words.length
          ? more(
              b,
              [i],
              olds.filter((k) => oldGap[k] === newGap[j]),
              oldBag
            )
          : more(
              a,
              [j],
              news.filter((k) => newGap[k] === newGap[j]),
              newBag
            );
      if (beside) continue;
    }
    // An edited COPY of a block that is still there is not the removed block
    // it happens to resemble.
    let copied = false;
    for (let k = 0; k < before.length && !copied; k++) {
      if (!taken[k] || before[k]!.block?.kind !== b.kind) continue;
      const c = oldBag(k)!;
      if (!spend(c.counts.size < b.counts.size ? c : b)) return { from, back };
      copied = best.rank - score(c, b).rank < MARGIN;
    }
    if (!copied) sure.push([i, j, here ? "edited" : "moved"]);
  }
  for (const [i, j, how] of sure) link(i, j, how);
  return { from, back };
}

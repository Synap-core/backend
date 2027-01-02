/**
 * The words of the recordings: the video is cut by them, and captioned with
 * them. They come from the recording's transcript in the pod and are never
 * stored in the edit; what the person corrected is (`fixes`).
 *
 * `attemptsOf` is for long recordings, where one sentence is often said several
 * times. It only SUGGESTS: nothing is cut until the person chooses.
 */
import { ms, type VideoEdit, type WordFix } from "./model.js";
import { cutSources, restoreSource } from "./ops.js";
import { timelineOf, type Timeline } from "./timing.js";

export interface Word {
  text: string;
  start: number;
  end: number;
}
export type WordsOf = Readonly<Record<string, readonly Word[]>>;

/** The room left before a word, when what was before it is cut. */
const LEAD = 0.05;
const TAIL = 0.08;

/** The stretch to take out to lose these words, and one of the two pauses around them. */
export function stretchOf(
  words: readonly Word[],
  first: number,
  last: number
): { from: number; to: number } | null {
  const a = words[first];
  const b = words[last];
  if (!a || !b) return null;
  const before = words[first - 1];
  const after = words[last + 1];
  return {
    from: ms(
      before
        ? Math.max(before.end, a.start - LEAD)
        : Math.max(0, a.start - LEAD)
    ),
    to: ms(after ? Math.max(b.end, after.start - LEAD) : b.end + TAIL),
  };
}

export function cutWords(
  video: VideoEdit,
  take: string,
  words: readonly Word[],
  first: number,
  last: number
): VideoEdit {
  const s = stretchOf(words, Math.min(first, last), Math.max(first, last));
  return s ? cutSources(video, take, [s]) : video;
}
export function restoreWords(
  video: VideoEdit,
  take: string,
  words: readonly Word[],
  first: number,
  last: number
): VideoEdit {
  const s = stretchOf(words, Math.min(first, last), Math.max(first, last));
  return s ? restoreSource(video, take, s.from, s.to) : video;
}

/** Whether a word is still heard: its middle is kept. */
export const isHeard = (t: Timeline, take: string, w: Word): boolean =>
  t.shownAt(take, (w.start + w.end) / 2) !== null;

/** The silences still in the video, after which word, and how long. */
export function pausesOf(
  timeline: Timeline,
  take: string,
  words: readonly Word[],
  longest = 0.55
): { after: number; from: number; to: number }[] {
  const found: { after: number; from: number; to: number }[] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    const from = (words[i] as Word).end;
    const to = (words[i + 1] as Word).start;
    if (to - from <= longest) continue;
    const a = timeline.shownAt(take, from + 0.01);
    const b = timeline.shownAt(take, to - 0.01);
    if (a !== null && b !== null && b - a > longest - 0.02)
      found.push({ after: i, from, to });
  }
  return found;
}

/** Leaves `keep` seconds of each silence. */
export function shortenPauses(
  video: VideoEdit,
  take: string,
  pauses: readonly { from: number; to: number }[],
  keep = 0.24
): VideoEdit {
  return cutSources(
    video,
    take,
    pauses.map((p) => ({ from: p.from + keep / 2, to: p.to - keep / 2 }))
  );
}

const fixKey = (take: string, at: number) => `${take}@${ms(at)}`;

/** Corrects how a word is written. Its own spelling again takes the correction off. */
export function fixWord(
  video: VideoEdit,
  take: string,
  word: Word,
  text: string
): VideoEdit {
  const at = ms(word.start);
  const rest = video.fixes.filter((f) => f.take !== take || f.at !== at);
  const fixed = text.trim();
  return {
    ...video,
    fixes:
      fixed === "" || fixed === word.text
        ? rest
        : [...rest, { take, at, words: fixed }],
  };
}

export interface Caption {
  at: number;
  end: number;
  words: { text: string; at: number; end: number }[];
}

/** What is written on the video, in its own time, a few words at once. */
export function captionsOf(
  video: VideoEdit,
  wordsOf: WordsOf,
  timeline = timelineOf(video)
): Caption[] {
  const fixes = new Map(
    video.fixes.map((f: WordFix) => [fixKey(f.take, f.at), f.words])
  );
  const captions: Caption[] = [];
  let open: Caption["words"] = [];
  const close = () => {
    const first = open[0];
    const last = open.at(-1);
    if (first && last)
      captions.push({ at: first.at, end: ms(last.end), words: open });
    open = [];
  };
  video.pieces.forEach((p, i) => {
    const words = wordsOf[p.take] ?? [];
    const base = (timeline.starts[i] as number) - p.from;
    let lo = 0;
    let hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const w = words[mid] as Word;
      if ((w.start + w.end) / 2 < p.from) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo; k < words.length; k++) {
      const w = words[k] as Word;
      if ((w.start + w.end) / 2 >= p.to) break;
      const text = fixes.get(fixKey(p.take, w.start)) ?? w.text;
      const at = ms(base + Math.max(w.start, p.from));
      const before = open.at(-1);
      if (before && at - before.end > 0.5) close();
      open.push({ text, at, end: ms(base + Math.min(w.end, p.to)) });
      if (open.length >= video.captions.together || /[.,;:!?…]$/.test(text))
        close();
    }
  });
  close();
  return captions;
}

export interface Sentence {
  take: string;
  /** Its first and last word, by rank. */
  first: number;
  last: number;
  start: number;
  end: number;
  text: string;
}

/** The recording's sentences: up to a full stop, or a long silence. */
export function sentencesOf(
  take: string,
  words: readonly Word[],
  silence = 0.9
): Sentence[] {
  const found: Sentence[] = [];
  let first = 0;
  words.forEach((w, i) => {
    const next = words[i + 1];
    if (next && !/[.!?…]$/.test(w.text) && next.start - w.end < silence) return;
    found.push({
      take,
      first,
      last: i,
      start: (words[first] as Word).start,
      end: w.end,
      text: words
        .slice(first, i + 1)
        .map((x) => x.text)
        .join(" "),
    });
    first = i + 1;
  });
  return found;
}

const plain = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** How much of the shorter one is in the other, in order: 0 to 1. */
function alike(a: readonly string[], b: readonly string[]): number {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length === 0) return 0;
  // The longest run of words in common, in order, gaps allowed.
  let row = new Array<number>(s.length + 1).fill(0);
  for (const w of l) {
    const next = [0];
    for (let j = 1; j <= s.length; j++)
      next.push(
        s[j - 1] === w
          ? (row[j - 1] as number) + 1
          : Math.max(row[j] as number, next[j - 1] as number)
      );
    row = next;
  }
  return (row[s.length] as number) / s.length;
}

export interface Attempts {
  /** The line of the script they are of, when there is a script. */
  line: string | null;
  sentences: Sentence[];
  /** The one to keep, by rank: the last that was said to its end. */
  keep: number;
}

const SAME = 0.7;
/** Under this, two sentences share words by chance. */
const ENOUGH = 3;
/** A sentence is said again soon after, not ten minutes later. */
const SOON = 12;

function pick(sentences: readonly Sentence[]): number {
  const sizes = sentences.map((s) => plain(s.text).length);
  const whole = Math.max(...sizes) * 0.8;
  return sizes.reduce((best, n, i) => (n >= whole ? i : best), 0);
}

/** Sentences said more than once, one after another. */
export function attemptsOf(sentences: readonly Sentence[]): Attempts[] {
  const groups: { at: number; tokens: string[]; sentences: Sentence[] }[] = [];
  sentences.forEach((s, at) => {
    const tokens = plain(s.text);
    if (tokens.length >= ENOUGH)
      for (let g = groups.length - 1; g >= 0; g--) {
        const group = groups[g] as (typeof groups)[number];
        if (at - group.at > SOON) break;
        if (
          group.tokens.length >= ENOUGH &&
          alike(tokens, group.tokens) >= SAME
        ) {
          group.sentences.push(s);
          // The fullest version is what the next one is compared with.
          if (tokens.length > group.tokens.length) group.tokens = tokens;
          group.at = at;
          // Kept in the order they were last said, so the search can stop.
          groups.splice(g, 1);
          groups.push(group);
          return;
        }
      }
    groups.push({ at, tokens, sentences: [s] });
  });
  return groups
    .filter((g) => g.sentences.length > 1)
    .map((g) => ({
      line: null,
      sentences: g.sentences,
      keep: pick(g.sentences),
    }))
    .sort(
      (a, b) =>
        sentences.indexOf(a.sentences[0] as Sentence) -
        sentences.indexOf(b.sentences[0] as Sentence)
    );
}

/** Every time each line of the script was said, in the order of the script. */
export function attemptsByLine(
  lines: readonly string[],
  sentences: readonly Sentence[]
): Attempts[] {
  const said = sentences.map((s) => plain(s.text));
  const asked = lines.map(plain);
  // Each sentence is of one line: the one it is most like.
  const found: Sentence[][] = lines.map(() => []);
  sentences.forEach((s, i) => {
    const tokens = said[i] as string[];
    if (tokens.length < ENOUGH) return;
    let best = -1;
    let score = 0;
    asked.forEach((line, l) => {
      // A few words of a long line are an attempt at it, a whole line found in
      // a longer sentence is too; the closest length wins between two.
      const near =
        Math.min(line.length, tokens.length) /
        Math.max(line.length, tokens.length, 1);
      const a = alike(tokens, line);
      if (a >= SAME && a + near / 10 > score)
        [best, score] = [l, a + near / 10];
    });
    if (best >= 0) (found[best] as Sentence[]).push(s);
  });
  return lines.map((line, l) => {
    const of = found[l] as Sentence[];
    return { line, sentences: of, keep: of.length ? pick(of) : -1 };
  });
}

/** Keeps one attempt and takes the others out. */
export function keepAttempt(
  video: VideoEdit,
  wordsOf: WordsOf,
  attempts: Attempts,
  keep: number
): VideoEdit {
  const chosen = attempts.sentences[keep];
  if (!chosen) return video;
  const words = (s: Sentence) => wordsOf[s.take] ?? [];
  let next = restoreWords(
    video,
    chosen.take,
    words(chosen),
    chosen.first,
    chosen.last
  );
  for (const s of attempts.sentences)
    if (s !== chosen) next = cutWords(next, s.take, words(s), s.first, s.last);
  return next;
}

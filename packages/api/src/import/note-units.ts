/**
 * A note cut into units, the passages a segment-first import labels one by
 * one (plan 4ad38d8f "segment first, the AI labels", founder decisions of 27
 * Dec 2026; decision 3 sets the unit edges). Pure: no AI, no pod.
 *
 * The cut follows the note's sections as `walkNoteSections` walks them (the
 * same walk as rule 6's `noteSections`), then cuts each section's text:
 * - a numbered point ("1." "2)", or an outline title, `opensOutlineSection`)
 *   is one unit with its sub-bullets ("point");
 * - a bullet group is one unit ("bullets"), or one unit per bullet when every
 *   bullet is a full sentence ("bullet"); a one-line lead-in ending in ":"
 *   ("3 offers:") belongs to the group it introduces;
 * - a run of "key: value" lines is one unit ("keyvalue");
 * - prose up to PROSE_UNIT_MAX_CHARS is one unit ("paragraph"); longer prose
 *   gives one unit per paragraph, and a paragraph longer than that gives
 *   units of 2 to SENTENCES_PER_UNIT_MAX sentences ("sentences");
 * - a heading with nothing under it and no deeper heading is a unit itself
 *   ("section").
 * A list line with a link and words of its own is a unit of its own
 * ("bullet"). A fenced code block is read as prose: nothing in it is a
 * heading, a list item or a label. No unit is longer than
 * LABEL_UNIT_TEXT_MAX (a longer one is cut into several, at line ends).
 * Front matter, blank lines, tags-only lines, rules ("---") and lone embeds
 * are no unit. A short note (under STUB_NOTE_MAX_CHARS characters, fewer than
 * STUB_NOTE_MIN_HEADINGS headings) stays a note: no unit. A list line with a
 * link AND words of its own lifts that rule: a short link list is a list of
 * separate things to read or do, not one small thought.
 */
import { createHash } from "node:crypto";
import {
  fencedLines,
  walkNoteSections,
  type WalkedSection,
} from "./extracted-records.js";

export type NoteUnitType =
  | "section"
  | "point"
  | "bullets"
  | "bullet"
  | "paragraph"
  | "keyvalue"
  | "sentences";

export interface NoteUnit {
  /** 1-based order in the note. */
  n: number;
  /**
   * Stable: a hash of the note path, the heading path and the unit's text
   * with whitespace collapsed. The same text under the same headings gives
   * the same key; a later copy of the same text in the same note is told
   * apart by its occurrence number.
   */
  key: string;
  type: NoteUnitType;
  /** The unit as written: `body.slice(start, end)`. */
  text: string;
  start: number;
  end: number;
  /** The "#" headings above it, outermost first. */
  headingPath: string[];
}

/**
 * The AI service refuses a longer unit text, and the whole batch with it
 * (synap-intelligence-service routes/import-label.ts). Wire contract: change
 * both together.
 */
export const LABEL_UNIT_TEXT_MAX = 8000;
/** The same refusal, for one entry of a unit's heading path. */
export const LABEL_HEADING_MAX = 300;
/** A note shorter than this, with few headings, stays a note (decision 3). */
export const STUB_NOTE_MAX_CHARS = 600;
/** ...unless it has at least this many headings. */
export const STUB_NOTE_MIN_HEADINGS = 2;
/** Prose up to this length is one unit; longer prose is cut. */
export const PROSE_UNIT_MAX_CHARS = 600;
/** A "sentences" unit holds at most this many sentences. */
export const SENTENCES_PER_UNIT_MAX = 4;
/** A full-sentence bullet has at least this many words. */
export const SENTENCE_BULLET_MIN_WORDS = 4;
/** A label ("About:", "**Approach**") has at most this many words. */
export const LABEL_MAX_WORDS = 6;
/** A lead-in ("We can offer:") has at most this many words. */
export const LEAD_IN_MAX_WORDS = 12;
/** The key of a "key: value" line has at most this many words. */
export const KEY_MAX_WORDS = 3;

const HEADING_MARK = /^\s*#{1,6}\s+/;
/** A list item: "-", "*", "+", "1." or "2)" then a space or the line end. */
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])(?:[ \t]|$)/;
/** A top-level numbered line, up to 3 spaces in (`opensOutlineSection`). */
const NUMBERED_LINE = /^ {0,3}\d{1,3}[.)](?:[ \t]|$)/;
/** A line shaped "key: value" (the key checked by `isKeyValueLine`). */
const KEY_VALUE = /^\s*[\p{L}\p{N}][\p{L}\p{N}_' -]{0,30}:[ \t]+\S/u;
/** A line of tags only: "#topic #other_topic". */
const TAGS_ONLY =
  /^\s*#[\p{L}\p{N}_][\p{L}\p{N}_/-]*(?:\s+#[\p{L}\p{N}_][\p{L}\p{N}_/-]*)*\s*$/u;
/** A web address. */
const URL_IN_TEXT = /https?:\/\/[^\s<>()[\]]+/gi;
/** A lone embed or image: "![[file.png]]", "![alt](url)". */
const EMBED_ONLY = /^\s*!\[\[[^\]\n]*\]\]\s*$|^\s*!\[[^\]\n]*\]\([^)\n]*\)\s*$/;
/** A sentence end: ".", "!", "?" or "…", then closing marks. */
const SENTENCE_END = /[.!?…]["'»”’)\]]*$/u;
/** A line wholly in bold: "**Approach**", "__Approach__". */
const BOLD_LINE = /^\s*(\*\*|__)[^*_\n]+\1\s*$/;

const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);
const wordCount = (text: string): number =>
  text.split(/\s+/).filter(hasWords).length;
/** The line without its list marker. */
const itemText = (line: string): string =>
  line.replace(/^\s*(?:[-*+]|\d{1,3}[.)])[ \t]*/, "").trim();

/**
 * Blank, tags-only, a rule ("---"), an empty item ("-", "7. ") or a lone
 * embed: never in a unit.
 */
const isBreakLine = (line: string): boolean =>
  TAGS_ONLY.test(line) || EMBED_ONLY.test(line) || !hasWords(itemText(line));

/** Does this text hold a link AND words of its own? */
const isDescribedLink = (text: string): boolean => {
  const rest = text.replace(URL_IN_TEXT, "");
  return rest !== text && hasWords(rest);
};

/** A list line that says something besides its link. */
const isDescribedLinkLine = (line: string): boolean =>
  LIST_ITEM.test(line) &&
  !EMBED_ONLY.test(line) &&
  isDescribedLink(itemText(line));

/** `at`, moved back one if it would split a surrogate pair. */
const wholeChar = (text: string, at: number): number =>
  /[\uD800-\uDBFF]/.test(text.charAt(at - 1)) ? at - 1 : at;

/** A heading-path entry within LABEL_HEADING_MAX, cut at a word. */
const clampHeading = (title: string): string => {
  if (title.length <= LABEL_HEADING_MAX) return title;
  const max = LABEL_HEADING_MAX - 1; // room for "…"
  const space = title.lastIndexOf(" ", max);
  const cut = space > 0 ? space : wholeChar(title, max);
  return `${title.slice(0, cut).trimEnd()}…`;
};

/**
 * A span of the body as spans of at most LABEL_UNIT_TEXT_MAX characters: cut
 * at the last line end that fits, and only a single longer line at a word.
 */
function boundedSpans(
  body: string,
  start: number,
  end: number
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let from = start;
  while (end - from > LABEL_UNIT_TEXT_MAX) {
    const window = body.slice(from, from + LABEL_UNIT_TEXT_MAX + 1);
    let cut = window.lastIndexOf("\n");
    if (cut <= 0) cut = window.search(/\s\S*$/);
    if (cut <= 0) cut = wholeChar(window, LABEL_UNIT_TEXT_MAX);
    out.push([from, from + window.slice(0, cut).trimEnd().length]);
    from += cut;
    while (from < end && /\s/.test(body.charAt(from))) from++;
  }
  out.push([from, end]);
  return out;
}

/** A one-line label: a few words ending in ":", or a line wholly in bold. */
const isLabelLine = (line: string): boolean => {
  const text = line.trim();
  if (LIST_ITEM.test(line) || wordCount(text) > LABEL_MAX_WORDS) return false;
  return text.endsWith(":") || BOLD_LINE.test(line);
};

/** A label, or a list line that is one ("+ Tool storage:"). */
const isTitleLine = (line: string): boolean => {
  if (isLabelLine(line)) return true;
  const text = itemText(line);
  return (
    LIST_ITEM.test(line) &&
    text.endsWith(":") &&
    wordCount(text) <= LABEL_MAX_WORDS
  );
};

/** A one-line lead-in to a list: a label, or a short line ending in ":". */
const isLeadInLine = (line: string): boolean =>
  isLabelLine(line) ||
  (!LIST_ITEM.test(line) &&
    line.trim().endsWith(":") &&
    wordCount(line) <= LEAD_IN_MAX_WORDS);

/** "runtime: bun": a key of at most KEY_MAX_WORDS words, a colon, a value. */
const isKeyValueLine = (line: string): boolean =>
  KEY_VALUE.test(line) &&
  wordCount(line.slice(0, line.indexOf(":"))) <= KEY_MAX_WORDS;

interface Block {
  type: "list" | "prose" | "break";
  /** Line indices, in order. */
  lines: number[];
  /** For a list: the line indices of each item. */
  items: number[][];
}

/** The sentences of a span of the body, as [start, end) offsets. */
function sentenceSpans(
  body: string,
  start: number,
  end: number
): Array<[number, number]> {
  const text = body.slice(start, end);
  const out: Array<[number, number]> = [];
  const boundary = /[.!?…]["'»”’)\]]*\s+/gu;
  let from = 0;
  // text[from, checked) is known to hold no word: a piece without one joins
  // the next sentence, and each character is read once.
  let checked = 0;
  for (const m of text.matchAll(boundary)) {
    const stop = m.index! + m[0].trimEnd().length;
    if (hasWords(text.slice(checked, stop))) {
      out.push([start + from, start + stop]);
      from = m.index! + m[0].length;
      checked = from;
    } else {
      checked = stop;
    }
  }
  if (hasWords(text.slice(checked))) out.push([start + from, end]);
  return out;
}

/**
 * The units of a note `body` at `notePath` (see the file header). Spans index
 * `body` as given: `body.slice(u.start, u.end) === u.text`. Pure.
 */
export function noteUnits(body: string, notePath: string): NoteUnit[] {
  const lines = body.split("\n");
  const lineStart: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStart.push(offset);
    offset += line.length + 1;
  }

  // Front matter: a "---" first line through the next "---" line.
  let bodyFrom = 0;
  if (lines[0]?.trim() === "---") {
    const close = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (close > 0) bodyFrom = close + 1;
  }

  const sections = walkNoteSections(body);
  const fenced = fencedLines(lines);
  const headings = sections.reduce(
    (count, s) =>
      count +
      s.roles.filter((r, j) => r === "heading" && s.first + j >= bodyFrom)
        .length,
    0
  );
  const content = lines.slice(bodyFrom).join("\n").normalize("NFC").trim();
  if (
    content.length < STUB_NOTE_MAX_CHARS &&
    headings < STUB_NOTE_MIN_HEADINGS &&
    !lines.some((l, i) => i >= bodyFrom && !fenced[i] && isDescribedLinkLine(l))
  )
    return [];

  /** Offset of the first non-space character of line i. */
  const lineFrom = (i: number): number =>
    lineStart[i]! + (lines[i]!.length - lines[i]!.trimStart().length);
  /** Offset just past the last non-space character of line i. */
  const lineTo = (i: number): number =>
    lineStart[i]! + lines[i]!.trimEnd().length;

  const drafts: Array<{
    type: NoteUnitType;
    start: number;
    end: number;
    headingPath: string[];
  }> = [];
  const add = (
    type: NoteUnitType,
    start: number,
    end: number,
    headingPath: string[]
  ) => {
    for (const [from, to] of boundedSpans(body, start, end))
      if (to > from && hasWords(body.slice(from, to)))
        drafts.push({ type, start: from, end: to, headingPath });
  };

  /** Prose blocks in a row: one unit, or cut when long. */
  const proseRun = (run: Block[], path: string[]) => {
    // A label with nothing after it introduces nothing here.
    while (run.length > 0) {
      const last = run[run.length - 1]!;
      if (last.lines.length === 1 && isLabelLine(lines[last.lines[0]!]!))
        run.pop();
      else break;
    }
    if (run.length === 0) return;
    const runStart = lineFrom(run[0]!.lines[0]!);
    const runEnd = lineTo(run[run.length - 1]!.lines.at(-1)!);
    if (runEnd - runStart <= PROSE_UNIT_MAX_CHARS) {
      add("paragraph", runStart, runEnd, path);
      return;
    }
    // Long prose: one unit per paragraph, a label read with the next one.
    let from: number | undefined;
    for (const block of run) {
      const first = block.lines[0]!;
      from ??= lineFrom(first);
      if (block.lines.length === 1 && isLabelLine(lines[first]!)) continue;
      const to = lineTo(block.lines.at(-1)!);
      if (to - from <= PROSE_UNIT_MAX_CHARS) add("paragraph", from, to, path);
      else sentenceUnits(from, to, path);
      from = undefined;
    }
  };

  /**
   * A long paragraph: units of 2 to SENTENCES_PER_UNIT_MAX sentences, as even
   * as the count allows, more units when the text is long (never under 2
   * sentences a unit).
   */
  const sentenceUnits = (start: number, end: number, path: string[]) => {
    const spans = sentenceSpans(body, start, end);
    if (spans.length === 0) return;
    const count = Math.min(
      Math.max(
        Math.ceil(spans.length / SENTENCES_PER_UNIT_MAX),
        Math.ceil((end - start) / PROSE_UNIT_MAX_CHARS)
      ),
      Math.max(1, Math.floor(spans.length / 2))
    );
    const type: NoteUnitType = count > 1 ? "sentences" : "paragraph";
    let from = 0;
    for (let g = 0; g < count; g++) {
      const to = Math.round(((g + 1) * spans.length) / count);
      add(type, spans[from]![0], spans[to - 1]![1], path);
      from = to;
    }
  };

  /** Two or more "key: value" lines in a row, nothing else. */
  const isKeyValueRun = (block: Block): boolean =>
    block.lines.length >= 2 &&
    block.lines.every((i) => isKeyValueLine(lines[i]!));

  /** Cut lines [from, to) of a section's text into units. */
  const cutText = (from: number, to: number, path: string[]) => {
    const blocks: Block[] = [];
    let current: Block | undefined;
    let blankBefore = false;
    for (let i = from; i < to; i++) {
      const line = lines[i]!;
      if (fenced[i]) {
        // Code: never an item or a label, and a blank line does not end it.
        if (!line.trim()) continue;
        const goesOn = !blankBefore || fenced[i - 1];
        if (current?.type === "list" && (/^\s/.test(line) || goesOn)) {
          current.lines.push(i);
          current.items[current.items.length - 1]!.push(i);
        } else if (current?.type === "prose" && goesOn) {
          current.lines.push(i);
        } else {
          current = { type: "prose", lines: [i], items: [] };
          blocks.push(current);
        }
        blankBefore = false;
        continue;
      }
      // An empty item ("-") inside a list is read as a blank line.
      if (!line.trim() || (LIST_ITEM.test(line) && !hasWords(itemText(line)))) {
        blankBefore = true;
        if (current?.type === "prose") current = undefined;
        continue;
      }
      if (isBreakLine(line)) {
        current = undefined;
        blocks.push({ type: "break", lines: [i], items: [] });
      } else if (LIST_ITEM.test(line)) {
        if (current?.type !== "list") {
          current = { type: "list", lines: [], items: [] };
          blocks.push(current);
        }
        current.lines.push(i);
        current.items.push([i]);
      } else if (
        current?.type === "list" &&
        (/^\s/.test(line) || !blankBefore)
      ) {
        // Indented, or straight under its item: the item goes on.
        current.lines.push(i);
        current.items[current.items.length - 1]!.push(i);
      } else if (current?.type === "prose" && !blankBefore) {
        current.lines.push(i);
      } else {
        current = { type: "prose", lines: [i], items: [] };
        blocks.push(current);
      }
      blankBefore = false;
    }

    let run: Block[] = [];
    for (const [b, block] of blocks.entries()) {
      if (block.type === "prose" && isKeyValueRun(block)) {
        proseRun(run, path);
        run = [];
        add(
          "keyvalue",
          lineFrom(block.lines[0]!),
          lineTo(block.lines.at(-1)!),
          path
        );
        continue;
      }
      if (block.type === "prose") {
        run.push(block);
        continue;
      }
      if (block.type === "break") {
        proseRun(run, path);
        run = [];
        continue;
      }
      const fullSentences =
        block.items.length >= 2 &&
        block.items.every((item) => {
          const text = item.map((i) => itemText(lines[i]!)).join(" ");
          return (
            SENTENCE_END.test(text.replace(/(?<![*_])[*_]+$/, "")) &&
            wordCount(text) >= SENTENCE_BULLET_MIN_WORDS
          );
        });
      if (fullSentences) {
        proseRun(run, path);
        run = [];
        for (const item of block.items)
          add("bullet", lineFrom(item[0]!), lineTo(item.at(-1)!), path);
        continue;
      }
      // A one-line lead-in ending in ":" belongs to the list it opens.
      const prev = b > 0 ? blocks[b - 1] : undefined;
      const leadIn =
        prev?.type === "prose" &&
        prev.lines.length === 1 &&
        isLeadInLine(lines[prev.lines[0]!]!)
          ? prev
          : undefined;
      if (leadIn) run.pop();
      proseRun(run, path);
      run = [];
      // One group, except that each described link is a unit of its own.
      const groups: Array<{ items: number[][]; link: boolean }> = [];
      for (const item of block.items) {
        const link = isDescribedLink(
          item.map((i) => itemText(lines[i]!)).join(" ")
        );
        const last = groups[groups.length - 1];
        if (last && !last.link && !link) last.items.push(item);
        else groups.push({ items: [item], link });
      }
      for (const [g, group] of groups.entries()) {
        const lead = g === 0 ? leadIn : undefined;
        add(
          !lead && group.items.length === 1 ? "bullet" : "bullets",
          lineFrom(lead ? lead.lines[0]! : group.items[0]![0]!),
          lineTo(group.items.at(-1)!.at(-1)!),
          path
        );
      }
    }
    proseRun(run, path);
  };

  /** The kind of list line i is: its marker, or "1" for any number. */
  const listKind = (i: number): string | undefined => {
    if (fenced[i] || !LIST_ITEM.test(lines[i]!)) return undefined;
    const indent = lines[i]!.length - lines[i]!.trimStart().length;
    const mark = lines[i]!.trimStart()[0]!;
    return `${indent}:${/\d/.test(mark) ? "1" : mark}`;
  };
  /** The next (step 1) or previous (step -1) line with text, if any. */
  const nextFilled = (i: number, step: 1 | -1): number | undefined => {
    for (let j = i + step; j >= bodyFrom && j < lines.length; j += step)
      if (lines[j]!.trim()) return j;
    return undefined;
  };
  /**
   * Does the outline title at line i go on with the list just above it? Then
   * it is an item of that list, not a title (decision 3: a bullet group is
   * one unit). A bullet goes on after any bullet at the same indent ("- b"
   * under "+ FACT" is its item), unless it ends in ":" (a title opening its
   * own group); a numbered line goes on after a numbered line at the same
   * indent, unless it is a point over bullets ("2. Treasurer", "- a").
   */
  const continuesList = (i: number): boolean => {
    const prev = nextFilled(i, -1);
    const kind = listKind(i);
    const before = prev === undefined ? undefined : listKind(prev);
    if (!kind || !before) return false;
    if (!NUMBERED_LINE.test(lines[i]!))
      return (
        before.split(":")[0] === kind.split(":")[0] &&
        !before.endsWith(":1") &&
        !lines[i]!.trim().endsWith(":")
      );
    if (before !== kind) return false;
    const next = nextFilled(i, 1);
    return next === undefined || !/^\s*[-*+][ \t]/.test(lines[next]!);
  };
  const parts: Array<{ first: number; roles: WalkedSection["roles"] }> = [];
  for (const section of sections) {
    const prev = parts[parts.length - 1];
    const roles = [...section.roles];
    if (prev && roles[0] === "outline" && continuesList(section.first)) {
      roles[0] = "text";
      prev.roles.push(...roles);
    } else parts.push({ first: section.first, roles });
  }

  const stack: Array<{ level: number; title: string }> = [];
  for (const section of parts) {
    let textFrom = section.first;
    let outline: number | undefined;
    let lastHeading: number | undefined;
    for (const [j, role] of section.roles.entries()) {
      const i = section.first + j;
      if (i < bodyFrom || role === "text") continue;
      textFrom = i + 1;
      if (role === "outline") {
        // A point opens at its first title ("1. Mapping" over "+ PROS").
        outline ??= i;
        continue;
      }
      const level = /^\s*(#{1,6})/.exec(lines[i]!)![1]!.length;
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level)
        stack.pop();
      const title = lines[i]!.replace(HEADING_MARK, "").trim();
      stack.push({ level, title: clampHeading(title) });
      lastHeading = i;
    }
    textFrom = Math.max(textFrom, bodyFrom);
    const sectionEnd = section.first + section.roles.length;
    const path = stack.map((h) => h.title);
    const before = drafts.length;

    if (outline !== undefined) {
      // A point with its sub-lines, up to the next top-level numbered line
      // when it is numbered; a label or list title left at its end
      // ("Shared rules:", "+ Tool storage:") opens what follows.
      let stop = sectionEnd;
      if (NUMBERED_LINE.test(lines[outline]!))
        for (let i = outline + 1; i < sectionEnd; i++)
          if (!fenced[i] && NUMBERED_LINE.test(lines[i]!)) {
            stop = i;
            break;
          }
      let last = stop - 1;
      while (
        last > outline &&
        !fenced[last] &&
        (isBreakLine(lines[last]!) || isTitleLine(lines[last]!))
      )
        last--;
      add("point", lineFrom(outline), lineTo(last), path);
      cutText(stop, sectionEnd, path);
    } else {
      cutText(textFrom, sectionEnd, path);
    }

    if (drafts.length === before && lastHeading !== undefined) {
      const line = lines[lastHeading]!;
      const at = lineStart[lastHeading]! + HEADING_MARK.exec(line)![0].length;
      add("section", at, lineTo(lastHeading), path.slice(0, -1));
    }
  }

  const seen = new Map<string, number>();
  return drafts.map((d, index) => {
    const text = body.slice(d.start, d.end);
    const base = [
      notePath.normalize("NFC"),
      ...d.headingPath.map((h) => h.normalize("NFC").replace(/\s+/g, " ")),
      text.normalize("NFC").replace(/\s+/g, " ").trim(),
    ].join("\n");
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    const key = createHash("sha256")
      .update(occurrence > 1 ? `${base}\n#${occurrence}` : base)
      .digest("hex")
      .slice(0, 32);
    return {
      n: index + 1,
      key,
      type: d.type,
      text,
      start: d.start,
      end: d.end,
      headingPath: d.headingPath,
    };
  });
}

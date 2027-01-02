/**
 * PUTTING THE DOCUMENT'S NEWEST WORDS INTO THE TEXTS OF AN EDITED PAGE. Pure.
 *
 * A page that follows its document holds, per text, the paragraphs it shows
 * (`PageFollows.places`). When the document has a paragraph under the same name
 * with another fingerprint, the lines of that paragraph are drawn again (as the
 * page draws them, `drawParagraph`) and replace the lines the paragraph had
 * INSIDE its text. Place, size, colour and order are not touched; a text typed
 * on the page (`s: "o"`) is never replaced.
 *
 * Nothing is guessed. A changed paragraph that cannot be put in with certainty
 * (it is split across two texts, it draws to something the text cannot hold,
 * its lines are not where the record says) stays as it is, whole, and the
 * others come in; when none can, the answer is `null`.
 */

import {
  drawParagraph,
  linesKey,
  tableKey,
  type DrawParagraphInput,
  type PageText,
} from "@synap-core/markdown-core/made-page";
import { hashWords, type FollowsPara, type PageFollows } from "./follows.js";

type TextLine = NonNullable<PageText["lines"]>[number];
type TableText = NonNullable<PageText["table"]>;

/** A paragraph of the document as it stands now. */
export interface CurrentParagraph {
  n: string;
  /** Its fingerprint in the names row. */
  h: string;
  /** Its markdown, read as the page reads it (embeds replaced). */
  markdown: string;
}

/** What a text shows after its changed paragraphs are put in. */
export interface BroughtText {
  lines?: TextLine[];
  table?: TableText;
}

export interface Brought {
  /** The new words of each text that changed. */
  texts: Map<string, BroughtText>;
  /** The record's places, with the fingerprints and lines of what came in. */
  places: PageFollows["places"];
}

/** Paragraphs of one text, grouped as they were tied (a loose list is one group). */
const unitsOf = (paras: readonly FollowsPara[]): FollowsPara[][] => {
  const units: FollowsPara[][] = [];
  for (const p of paras)
    if (p.g && units.length > 0) units.at(-1)!.push(p);
    else units.push([p]);
  return units;
};

/** The paragraphs of a record that the document has changed, by name. */
export function changedNames(
  places: PageFollows["places"],
  current: ReadonlyMap<string, CurrentParagraph>
): Set<string> {
  const out = new Set<string>();
  for (const paras of Object.values(places))
    for (const p of paras) {
      const now = current.get(p.n);
      if (p.s === "f" && now && now.h !== p.h) out.add(p.n);
    }
  return out;
}

/**
 * The texts with their changed paragraphs drawn again. Nothing is half done:
 * a paragraph is brought whole, in every text that shows it, or not at all.
 * One that cannot be put in with certainty stays as it is, with its old
 * fingerprint (so it is still counted as changed), and the others come in;
 * `left` says in how many texts that happened. Null when something changed and
 * NOTHING could be brought. `fromIndex` is the entry of `from` the new words
 * come from. Texts with nothing brought are not in the answer.
 *
 * A paragraph may show in several texts (a duplicated slide): when each holds
 * it whole (same number of lines, same words), it comes in every one. One
 * really split across two texts shows different words in each and stays out.
 * A text typed on the page never counts, either way.
 */
export function bringWords(input: {
  places: PageFollows["places"];
  texts: readonly PageText[];
  current: ReadonlyMap<string, CurrentParagraph>;
  draw: DrawParagraphInput;
  fromIndex: number;
}): (Brought & { left: number }) | null {
  const { places, current } = input;
  const changed = changedNames(places, current);
  // What each following text shows of a paragraph: its lines and its words.
  const shows = new Map<string, Set<string>>();
  for (const paras of Object.values(places))
    for (const unit of unitsOf(paras)) {
      const lead = unit[0]!;
      if (lead.s !== "f") continue;
      unit.forEach((p, i) => {
        const set = shows.get(p.n) ?? new Set<string>();
        set.add(`${lead.l}:${lead.d}:${i}`);
        shows.set(p.n, set);
      });
    }
  const blocked = new Set<string>();
  for (const [n, set] of shows)
    if (set.size > 1 && changed.has(n)) blocked.add(n);

  // Each pass brings what it can; the names of what it could not are left out
  // of every text, and the next pass starts again without them.
  for (;;) {
    const pass = compose(input, changed, blocked);
    if (pass.failed.size === 0) {
      const left = Object.entries(places).filter(([, paras]) =>
        unitsOf(paras).some(
          (u) =>
            u[0]!.s === "f" &&
            u.some((p) => changed.has(p.n)) &&
            u.some((p) => blocked.has(p.n))
        )
      ).length;
      if (pass.texts.size === 0 && left > 0) return null;
      return { texts: pass.texts, places: pass.next, left };
    }
    for (const n of pass.failed) blocked.add(n);
  }
}

function compose(
  input: {
    places: PageFollows["places"];
    texts: readonly PageText[];
    current: ReadonlyMap<string, CurrentParagraph>;
    draw: DrawParagraphInput;
    fromIndex: number;
  },
  changed: ReadonlySet<string>,
  blocked: ReadonlySet<string>
): {
  texts: Map<string, BroughtText>;
  next: PageFollows["places"];
  failed: Set<string>;
} {
  const { places, current, draw, fromIndex } = input;
  const texts = new Map<string, BroughtText>();
  const next: PageFollows["places"] = {};
  const failed = new Set<string>();
  const byAt = new Map(input.texts.map((t) => [t.at, t]));
  const wanted = (u: readonly FollowsPara[]) =>
    u[0]!.s === "f" &&
    u.every((p) => current.has(p.n)) &&
    u.some((p) => changed.has(p.n)) &&
    !u.some((p) => blocked.has(p.n));

  for (const [at, paras] of Object.entries(places)) {
    const text = byAt.get(at);
    const units = unitsOf(paras);
    if (!units.some(wanted)) {
      next[at] = paras.map((p) => ({ ...p }));
      continue;
    }
    const fail = (unit: readonly FollowsPara[]) => {
      for (const p of unit) failed.add(p.n);
    };
    if (!text || (!text.lines && !text.table)) {
      for (const u of units) if (wanted(u)) fail(u);
      continue;
    }
    const lines: TextLine[] = [...(text.lines ?? [])];
    let table: TableText | undefined;
    let offset = 0;
    const out: FollowsPara[] = [];
    let brought = false;
    for (const unit of units) {
      const lead = unit[0]!;
      const len = lead.l;
      if (!wanted(unit)) {
        out.push(...unit.map((p) => ({ ...p })));
        offset += len;
        continue;
      }
      const drawn = drawParagraph(
        unit.map((p) => current.get(p.n)!.markdown).join("\n\n"),
        draw
      );
      if (drawn === null || "note" in drawn) {
        fail(unit);
        continue;
      }
      const atoms =
        "heading" in drawn ? [{ line: drawn.heading.line }] : drawn.atoms;
      let words: string;
      let after: number;
      if (text.table) {
        // A table is replaced whole: its paragraph is all it shows.
        const only = atoms.length === 1 ? atoms[0]! : null;
        if (!only || !("table" in only) || units.length !== 1) {
          fail(unit);
          continue;
        }
        table = { align: only.table.align, rows: only.table.rows };
        words = tableKey(table);
        after = 1;
      } else {
        const fresh: TextLine[] = [];
        for (const a of atoms) if ("line" in a) fresh.push(a.line);
        if (
          fresh.length !== atoms.length ||
          fresh.length === 0 ||
          offset + len > lines.length
        ) {
          fail(unit);
          continue;
        }
        lines.splice(offset, len, ...fresh);
        words = fresh.map((l) => linesKey([l])).join("");
        after = fresh.length;
      }
      brought = true;
      out.push(
        ...unit.map((p, i) => ({
          ...p,
          h: current.get(p.n)!.h,
          d: i === 0 ? hashWords(words) : "",
          l: i === 0 ? after : 0,
          from: fromIndex,
        }))
      );
      offset += after;
    }
    if (brought) texts.set(at, text.table ? { table } : { lines });
    next[at] = out;
  }
  return { texts, next, failed };
}

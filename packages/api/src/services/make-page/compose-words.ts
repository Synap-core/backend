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
 * (it shows in two texts, it draws to something the text cannot hold, its
 * lines are not where the record says) makes the whole answer `null`: the
 * caller then brings nothing and says so.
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
 * The texts with their changed paragraphs drawn again, or null when one of
 * them cannot be put in. `fromIndex` is the entry of `from` the new words come
 * from. Texts with nothing changed are not in the answer.
 */
export function bringWords(input: {
  places: PageFollows["places"];
  texts: readonly PageText[];
  current: ReadonlyMap<string, CurrentParagraph>;
  draw: DrawParagraphInput;
  fromIndex: number;
}): Brought | null {
  const { places, current, draw, fromIndex } = input;
  const changed = changedNames(places, current);
  const texts = new Map<string, BroughtText>();
  const next: PageFollows["places"] = {};
  // A paragraph that shows on two texts is not put in by halves.
  const shownIn = new Map<string, number>();
  for (const paras of Object.values(places))
    for (const n of new Set(paras.map((p) => p.n)))
      shownIn.set(n, (shownIn.get(n) ?? 0) + 1);
  const byAt = new Map(input.texts.map((t) => [t.at, t]));

  for (const [at, paras] of Object.entries(places)) {
    const text = byAt.get(at);
    const units = unitsOf(paras);
    const touched = units.some(
      (u) =>
        u[0]!.s === "f" &&
        u.every((p) => current.has(p.n)) &&
        u.some((p) => changed.has(p.n))
    );
    if (!touched) {
      next[at] = paras.map((p) => ({ ...p }));
      continue;
    }
    if (!text || (!text.lines && !text.table)) return null;
    const lines: TextLine[] = [...(text.lines ?? [])];
    let table: TableText | undefined;
    let offset = 0;
    const out: FollowsPara[] = [];
    for (const unit of units) {
      const lead = unit[0]!;
      const len = lead.l;
      const bring =
        lead.s === "f" &&
        unit.every((p) => current.has(p.n)) &&
        unit.some((p) => changed.has(p.n));
      if (!bring) {
        out.push(...unit.map((p) => ({ ...p })));
        offset += len;
        continue;
      }
      if (unit.some((p) => shownIn.get(p.n)! > 1)) return null;
      const drawn = drawParagraph(
        unit.map((p) => current.get(p.n)!.markdown).join("\n\n"),
        draw
      );
      if (drawn === null || "note" in drawn) return null;
      const atoms =
        "heading" in drawn ? [{ line: drawn.heading.line }] : drawn.atoms;
      let words: string;
      let after: number;
      if (text.table) {
        // A table is replaced whole: its paragraph is all it shows.
        const only = atoms.length === 1 ? atoms[0]! : null;
        if (!only || !("table" in only) || units.length !== 1) return null;
        table = { align: only.table.align, rows: only.table.rows };
        words = tableKey(table);
        after = 1;
      } else {
        const fresh: TextLine[] = [];
        for (const a of atoms) {
          if (!("line" in a)) return null;
          fresh.push(a.line);
        }
        if (fresh.length === 0 || offset + len > lines.length) return null;
        lines.splice(offset, len, ...fresh);
        words = fresh.map((l) => linesKey([l])).join("");
        after = fresh.length;
      }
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
    texts.set(at, text.table ? { table } : { lines });
    next[at] = out;
  }
  return { texts, places: next };
}

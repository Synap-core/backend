/**
 * Round 30 (loss #2 of the round-29 review): a 732-word meeting note with no
 * "#" heading and 29 numbered points was cut to 5 records by the word limit
 * (`drawnRecordCap`: one per 400 words, at least 5), so 4 real ideas were
 * folded as "over-note-cap" although rule 6 (one record per section) already
 * bounds a note with sections. The limit is now at least the number of
 * sections; a note of one section keeps the word limit.
 *
 * The fixture has the real shape: numbered titles at column 0, bullets under
 * each, blank lines between, no heading; neutral words.
 */
import { describe, it, expect } from "vitest";
import {
  drawnRecordCap,
  noteSections,
  recordsOverCap,
} from "../extracted-records.js";

/** Words as the limit counts them: runs of letters or digits. */
const wordsOf = (text: string): string[] =>
  text.match(/[\p{L}\p{N}]+/gu) ?? [];

const bulletWords = (n: number): string =>
  Array.from({ length: n }, (_, i) => `word${i % 7}`).join(" ");

/** `points` numbered titles, each with 3 bullets of `words` words. */
const meetingNote = (points: number, words: number): string =>
  Array.from(
    { length: points },
    (_, p) =>
      `${p + 1}. Topic ${String.fromCharCode(97 + (p % 26))}${p}\n\n` +
      Array.from({ length: 3 }, () => `- ${bulletWords(words)}.`).join("\n")
  ).join("\n\n");

/** One long note of paragraphs, no heading, no list. */
const essay = (words: number): string =>
  Array.from(
    { length: Math.ceil(words / 20) },
    (_, i) => `${bulletWords(19)} end${i}.`
  ).join("\n\n");

const records = (n: number, signal = (_i: number) => 0) =>
  Array.from({ length: n }, (_, i) => ({
    weight: 1,
    counted: true,
    signal: signal(i),
  }));

describe("drawnRecordCap follows the sections of a note", () => {
  it("a heading-less meeting note of 12 numbered points gives one record per point", () => {
    const body = meetingNote(12, 18);
    expect(wordsOf(body).length).toBeGreaterThan(600);
    expect(wordsOf(body).length).toBeLessThan(800);
    expect(noteSections(body).filter((s) => s.collapsed).length).toBe(12);
    // The word limit alone is 5 (the floor).
    expect(drawnRecordCap(body)).toBe(12);
    // 12 counted records: none is over the limit now, 7 were before.
    expect(recordsOverCap(records(12), drawnRecordCap(body)).size).toBe(0);
    expect(recordsOverCap(records(12), 5).size).toBe(7);
  });

  it("a note of one section keeps the word limit", () => {
    const body = essay(2600);
    expect(noteSections(body).filter((s) => s.collapsed).length).toBe(1);
    expect(drawnRecordCap(body)).toBe(Math.ceil(wordsOf(body).length / 400));
    expect(drawnRecordCap(essay(300))).toBe(5);
  });

  it("a note of more words than sections keeps the word limit", () => {
    const body = meetingNote(3, 300);
    expect(noteSections(body).filter((s) => s.collapsed).length).toBe(3);
    expect(drawnRecordCap(body)).toBe(
      Math.max(5, Math.ceil(wordsOf(body).length / 400))
    );
  });

  it("when the limit binds, a record with signal is kept before a plain one", () => {
    const over = recordsOverCap(
      records(8, (i) => (i === 7 ? 1 : 0)),
      5
    );
    expect(over.has(7)).toBe(false);
    expect(over.size).toBe(3);
  });
});

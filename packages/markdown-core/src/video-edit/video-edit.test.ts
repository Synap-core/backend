/**
 * A video edited by hand: read strictly, cut by its words, and what is placed
 * on it still on its moment. An hour of recordings answers as fast as a minute.
 */
import { describe, expect, it } from "vitest";
import {
  addChapter,
  addPart,
  attemptsByLine,
  attemptsOf,
  captionsOf,
  chaptersOf,
  cutSource,
  cutWords,
  fixWord,
  isHeard,
  keepAttempt,
  lostBetween,
  movePiece,
  newVideo,
  pausesOf,
  readVideo,
  recut,
  removePiece,
  restoreWords,
  rowsOf,
  sentencesOf,
  setFraming,
  shortenPauses,
  splitAt,
  splitPart,
  timelineOf,
  trimPiece,
  updateParts,
  type MediaPart,
  type SoundPart,
  type VideoEdit,
  type Word,
} from "./index.js";

/** Lines said one after another: 0.25 s a word, 1.2 s between two lines. */
function say(lines: readonly string[], start = 0.4): Word[] {
  const words: Word[] = [];
  let at = start;
  for (const line of lines) {
    for (const text of line.split(" ")) {
      words.push({ text, start: round(at), end: round(at + 0.25) });
      at += 0.3;
    }
    at += 1.15;
  }
  return words;
}
const round = (n: number) => Math.round(n * 1000) / 1000;

const LINES = [
  "Your notes are spread over ten different apps.",
  "So I built one place for all of them.",
  "So I built one",
  "So I built one place that keeps all of them.",
  "Here is how it works in practice.",
];
const WORDS = say(LINES);
const LENGTH = 15;
const take = { id: "t1", file: "file-1", name: "Take", duration: LENGTH };
const clip = (over: Partial<MediaPart> = {}): MediaPart => ({
  id: "x1",
  kind: "clip",
  file: "file-2",
  name: "Clip",
  at: 5,
  duration: 2,
  spot: null,
  fill: false,
  from: 0,
  speed: 1,
  corners: "soft",
  shadow: false,
  zoom: "none",
  arrives: "fade",
  leaves: "none",
  ...over,
});
const sound = (over: Partial<SoundPart> = {}): SoundPart => ({
  id: "s1",
  kind: "sound",
  file: "file-3",
  name: "Whoosh",
  at: 5,
  duration: 1,
  from: 0,
  volume: 60,
  duck: false,
  fade: false,
  ...over,
});
const video = (...parts: (MediaPart | SoundPart)[]): VideoEdit =>
  parts.reduce(addPart, newVideo([take]));
const ok = (v: VideoEdit): VideoEdit => {
  const read = readVideo(JSON.parse(JSON.stringify(v)));
  if (!read.ok) throw new Error(read.problem);
  return read.video;
};
const heard = (v: VideoEdit) =>
  captionsOf(v, { t1: WORDS })
    .flatMap((c) => c.words.map((w) => w.text))
    .join(" ");

describe("reading a video", () => {
  it("gives back what was saved", () => {
    const v = setFraming(
      fixWord(
        addChapter(video(clip(), sound()), 3, "Why"),
        "t1",
        WORDS[1] as Word,
        "Notes"
      ),
      "p-t1",
      "close"
    );
    expect(ok(v)).toEqual(v);
  });

  it("keeps a cut to the millisecond, never to a tenth of a second", () => {
    const v = cutSource(video(), "t1", 2.347, 3.891);
    expect(ok(v).pieces.map((p) => [p.from, p.to])).toEqual([
      [0, 2.347],
      [3.891, LENGTH],
    ]);
  });

  it.each([
    ["a field it does not know", (v: any) => (v.pieces[0].speed = 2)],
    ["a piece past its recording", (v: any) => (v.pieces[0].to = 99)],
    ["a piece of no recording", (v: any) => (v.pieces[0].take = "t9")],
    ["two things with one id", (v: any) => (v.parts[0].id = "t1")],
    ["a part with no length", (v: any) => (v.parts[0].duration = 0)],
    ["a moment that is no number", (v: any) => (v.parts[0].at = null)],
    ["a video with nothing kept", (v: any) => (v.pieces = [])],
    ["a later version", (v: any) => (v.version = 2)],
  ])("refuses %s", (_, spoil) => {
    const v = JSON.parse(JSON.stringify(video(clip())));
    spoil(v);
    expect(readVideo(v).ok).toBe(false);
  });
});

describe("cutting by the words", () => {
  it("takes out the words chosen and no other", () => {
    const v = ok(cutWords(video(), "t1", WORDS, 2, 5));
    const t = timelineOf(v);
    expect(WORDS.flatMap((w, i) => (isHeard(t, "t1", w) ? [] : [i]))).toEqual([
      2, 3, 4, 5,
    ]);
    expect(t.total).toBeCloseTo(LENGTH - 1.2, 2);
  });

  it("puts them back as they were, in one piece", () => {
    const before = video(clip());
    const after = restoreWords(
      cutWords(before, "t1", WORDS, 2, 5),
      "t1",
      WORDS,
      2,
      5
    );
    expect(after.pieces).toEqual(before.pieces);
    expect(after.parts[0]?.at).toBeCloseTo(5, 2);
  });

  it("keeps a clip on the word it was placed on", () => {
    const before = video(clip({ at: 8 }));
    const after = cutWords(before, "t1", WORDS, 2, 5);
    const on = (v: VideoEdit) =>
      timelineOf(v).sourceAt(v.parts[0]?.at ?? 0).time;
    expect(on(after)).toBeCloseTo(on(before), 2);
    expect(after.parts[0]?.duration).toBe(2);
  });

  it("shortens a clip by what is cut under it, and takes out one with nothing left", () => {
    const before = video(clip());
    const part = cutSource(before, "t1", 6, 7.5);
    expect(part.parts[0]?.duration).toBeCloseTo(1, 2);
    const all = cutSource(before, "t1", 4.9, 7.2);
    expect(all.parts).toEqual([]);
    expect(lostBetween(before, all).map((p) => p.id)).toEqual(["x1"]);
  });

  it("keeps a sound whole, and takes it out with its moment", () => {
    const before = video(sound());
    expect(cutSource(before, "t1", 5.5, 7).parts[0]?.duration).toBe(1);
    expect(cutSource(before, "t1", 4.9, 5.2).parts).toEqual([]);
  });

  it("keeps what covers the whole video over the whole video", () => {
    const before = video(clip({ at: 0, duration: LENGTH }));
    const after = cutWords(before, "t1", WORDS, 2, 5);
    expect(after.parts[0]).toMatchObject({
      at: 0,
      duration: timelineOf(after).total,
    });
  });

  it("never leaves a video empty", () => {
    const v = video();
    expect(cutSource(v, "t1", 0, 99)).toBe(v);
    expect(removePiece(v, "p-t1")).toBe(v);
  });

  it("shortens the long silences and leaves the others", () => {
    const v = video();
    const pauses = pausesOf(timelineOf(v), "t1", WORDS);
    expect(pauses).toHaveLength(LINES.length - 1);
    const short = shortenPauses(v, "t1", pauses);
    expect(pausesOf(timelineOf(short), "t1", WORDS)).toEqual([]);
    expect(heard(short)).toBe(heard(v));
  });
});

describe("pieces and parts", () => {
  it("splits without losing anything, and trims both ways", () => {
    const v = splitAt(video(clip()), 6);
    expect(v.pieces.map((p) => [p.from, p.to])).toEqual([
      [0, 6],
      [6, LENGTH],
    ]);
    expect(v.parts).toEqual(video(clip()).parts);
    const last = v.pieces[1]?.id ?? "";
    const trimmed = trimPiece(v, last, "from", 7);
    expect(timelineOf(trimmed).total).toBe(LENGTH - 1);
    expect(timelineOf(trimPiece(trimmed, last, "from", 6)).total).toBe(LENGTH);
  });

  it("moves a piece and what is on it", () => {
    const v = splitAt(video(clip({ at: 7 })), 6);
    const moved = movePiece(v, v.pieces[1]?.id ?? "", 0);
    expect(moved.parts[0]?.at).toBeCloseTo(1, 2);
  });

  it("plays one music at a time, and as many as do not meet", () => {
    const music = (id: string, at: number, duration: number) =>
      sound({ id, kind: "music", at, duration });
    const v = video(music("m1", 0, 7), music("m2", 7, 8));
    expect(v.parts.map((p) => p.id)).toEqual(["m1", "m2"]);
    expect(addPart(v, music("m3", 2, 3)).parts.map((p) => p.id)).toEqual([
      "m2",
      "m3",
    ]);
  });

  it("splits a clip where it was, at its own speed", () => {
    const v = splitPart(video(clip({ speed: 2, from: 1 })), "x1", 5.5);
    expect(v.parts).toMatchObject([
      { at: 5, duration: 0.5, from: 1 },
      { at: 5.5, duration: 1.5, from: 2 },
    ]);
    expect(rowsOf(v.parts)).toHaveLength(1);
  });

  it("keeps a part inside the video", () => {
    const v = updateParts(video(clip()), ["x1"], (p) => ({ ...p, at: 14.5 }));
    expect(v.parts[0]).toMatchObject({ at: 14.5, duration: 0.5 });
  });
});

describe("captions", () => {
  it("writes what is heard, as corrected, a few words at once", () => {
    const v = fixWord(
      cutWords(video(), "t1", WORDS, 0, 7),
      "t1",
      WORDS[8] as Word,
      "Then"
    );
    const captions = captionsOf(v, { t1: WORDS });
    expect(captions[0]?.words.map((w) => w.text)).toEqual([
      "Then",
      "I",
      "built",
      "one",
    ]);
    expect(Math.max(...captions.map((c) => c.words.length))).toBe(4);
    expect(captions.every((c, i) => c.at >= (captions[i - 1]?.end ?? 0))).toBe(
      true
    );
  });

  it("takes a correction off when the word is its own again", () => {
    const w = WORDS[0] as Word;
    const v = fixWord(video(), "t1", w, "My");
    expect(v.fixes).toHaveLength(1);
    expect(fixWord(v, "t1", w, "Your").fixes).toEqual([]);
  });
});

describe("a long recording", () => {
  const sentences = sentencesOf("t1", WORDS);

  it("finds what was said several times and suggests the last whole one", () => {
    const [found, ...others] = attemptsOf(sentences);
    expect(others).toEqual([]);
    expect(found?.sentences.map((s) => s.text)).toEqual(LINES.slice(1, 4));
    expect(found?.keep).toBe(2);
  });

  it("suggests nothing for sentences that only share small words", () => {
    const other = say(["It is a good day for a walk.", "It is late for him."]);
    expect(attemptsOf(sentencesOf("t1", other))).toEqual([]);
  });

  it("keeps one attempt, and changes its mind", () => {
    const [found] = attemptsOf(sentences);
    if (!found) throw new Error("no attempts");
    const last = keepAttempt(video(), { t1: WORDS }, found, found.keep);
    expect(heard(last)).toBe([LINES[0], LINES[3], LINES[4]].join(" "));
    const first = keepAttempt(last, { t1: WORDS }, found, 0);
    expect(heard(first)).toBe([LINES[0], LINES[1], LINES[4]].join(" "));
  });

  it("puts every attempt under its line of the script, and says which was never said", () => {
    const lines = attemptsByLine(
      ["So I built one place for all of them", "A line nobody said at all"],
      sentences
    );
    expect(lines.map((l) => [l.sentences.length, l.keep])).toEqual([
      [3, 2],
      [0, -1],
    ]);
  });

  it("keeps chapters on their moment and drops one with nothing left", () => {
    const v = addChapter(addChapter(video(), 0, "Start"), 6, "How");
    expect(chaptersOf(v).map((c) => [c.at, c.end])).toEqual([
      [0, 6],
      [6, LENGTH],
    ]);
    expect(cutSource(v, "t1", 2, 4).chapters.map((c) => c.at)).toEqual([0, 4]);
    expect(cutSource(v, "t1", 0, 6).chapters.map((c) => c.title)).toEqual([
      "How",
    ]);
  });

  it("starts wide and without captions, where a short one is tall with them", () => {
    const long = newVideo([{ ...take, duration: 1_800 }]);
    expect([long.shape, long.captions.look]).toEqual(["wide", "off"]);
    expect([video().shape, video().captions.look]).toEqual(["tall", "boxed"]);
  });

  it("asks a timeline of thousands of pieces as little as one of a few", () => {
    // Counted, not timed: how many pieces one answer looks at.
    const looks = (count: number) => {
      let n = 0;
      const pieces = Array.from({ length: count }, (_, i) => {
        const p = { id: `p${i}`, take: "t", from: i, to: i + 0.5 };
        return new Proxy(p, { get: (o, k) => (n++, Reflect.get(o, k)) });
      });
      const t = timelineOf({ pieces });
      n = 0;
      t.shownAt("t", count / 2 + 0.2);
      t.sourceAt(count / 4);
      return n;
    };
    expect(looks(4_000)).toBeLessThanOrEqual(looks(40) + 4);
  });

  it("stays small enough to save with every silence of an hour cut", () => {
    const hour = { ...take, duration: 3_600 };
    const pieces = Array.from({ length: 1_200 }, (_, i) => ({
      id: `p${i}`,
      take: "t1",
      from: i * 3,
      to: i * 3 + 2.4,
    }));
    const v = recut(newVideo([hour]), pieces);
    expect(ok(v).pieces).toHaveLength(1_200);
    expect(JSON.stringify(v).length).toBeLessThan(150_000);
  });
});

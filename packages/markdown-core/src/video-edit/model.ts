/**
 * A video a person edits by hand: what is kept of the recordings, in order, and
 * what is placed over it. It holds no media and no transcript, only the files
 * they are in, so an hour of recordings is as light to save as a short one.
 *
 * Times are seconds. A PIECE is a stretch kept of one recording: `from` and
 * `to` are times in that recording. Everything else (`parts`, `chapters`) is
 * placed on the finished video, and follows its moment when a piece changes
 * (`recut` in `ops.ts`).
 *
 * `readVideo` is the one way in, and it is STRICT, as a page's reader is: what
 * it does not know it refuses, so nothing is lost in silence on the next save.
 */
import {
  Problem,
  fail,
  id,
  list,
  number,
  oneOf,
  record,
  words,
  type Raw,
} from "../structure/read.js";

/** The frame, as width over height. */
export const VIDEO_SHAPES = { tall: 9 / 16, square: 1, wide: 16 / 9 } as const;
export type VideoShape = keyof typeof VIDEO_SHAPES;

/** Where the person stands, and where something shown with them goes. */
export const VIDEO_TEMPLATES = [
  "talk",
  "full",
  "show",
  "bubble",
  "cutout",
  "words",
] as const;
export type VideoTemplate = (typeof VIDEO_TEMPLATES)[number];

export const VIDEO_FILTERS = ["natural", "warm", "crisp", "mono"] as const;
export const VIDEO_BACKGROUNDS = ["own", "glow", "plain", "blurred"] as const;
export const FRAMINGS = ["wide", "medium", "close"] as const;
export type Framing = (typeof FRAMINGS)[number];
export const CAPTION_LOOKS = [
  "boxed",
  "plain",
  "big",
  "marker",
  "outline",
  "off",
] as const;
export const SIZES = ["small", "medium", "large"] as const;
export const MOVES = ["none", "fade", "slide", "pop"] as const;
export const ZOOMS = ["none", "in", "out"] as const;
export const CORNERS = ["square", "soft", "round"] as const;
export const TEXT_LOOKS = ["plain", "boxed", "outline", "marker"] as const;
export const VIDEO_COLORS = ["light", "accent", "dark", "yellow"] as const;
export type VideoColor = (typeof VIDEO_COLORS)[number];
export const TEXT_KINDS = [
  "title",
  "opening",
  "name",
  "number",
  "contact",
] as const;
export type VideoTextKind = (typeof TEXT_KINDS)[number];

/** One recording. `file` is its record in the pod. */
export interface Take {
  id: string;
  file: string;
  name: string;
  duration: number;
}

/** A stretch kept of a recording. Without `framing`, the video's own. */
export interface Piece {
  id: string;
  take: string;
  from: number;
  to: number;
  framing?: Framing;
}

interface Placed {
  id: string;
  at: number;
  duration: number;
}
/** The middle of a thing and its width, in hundredths of the frame. */
export interface Spot {
  x: number;
  y: number;
  width: number;
}
interface Seen extends Placed {
  arrives: (typeof MOVES)[number];
  leaves: (typeof MOVES)[number];
}

/** A clip or a picture over the video. Without a `spot`, the template's. */
export interface MediaPart extends Seen {
  kind: "clip" | "picture";
  file: string;
  name: string;
  spot: Spot | null;
  /** The whole frame, whatever the spot says. */
  fill: boolean;
  /** Where it starts in its own file. */
  from: number;
  speed: number;
  corners: (typeof CORNERS)[number];
  shadow: boolean;
  zoom: (typeof ZOOMS)[number];
}
export interface TextPart extends Seen {
  kind: "text";
  text: VideoTextKind;
  words: string;
  /** The second line: a role, a website, what a number counts. */
  under: string;
  x: number;
  y: number;
  size: (typeof SIZES)[number];
  look: (typeof TEXT_LOOKS)[number];
  color: VideoColor;
}
export interface RingPart extends Seen {
  kind: "ring";
  x: number;
  y: number;
  size: (typeof SIZES)[number];
  color: VideoColor;
}
export interface SoundPart extends Placed {
  kind: "music" | "sound";
  file: string;
  name: string;
  from: number;
  volume: number;
  /** Quieter while the person speaks. */
  duck: boolean;
  fade: boolean;
}
export type VideoPart = MediaPart | TextPart | RingPart | SoundPart;
export type VideoPartKind = VideoPart["kind"];

export interface Chapter {
  id: string;
  at: number;
  title: string;
}

/**
 * A word the person corrected: the one that starts at `at` in the recording.
 * Kept by its time, not its rank, so writing the words again moves nothing.
 */
export interface WordFix {
  take: string;
  at: number;
  words: string;
}

export interface VideoEdit {
  kind: "video";
  version: 1;
  title: string;
  lang: "en" | "fr";
  shape: VideoShape;
  template: VideoTemplate;
  palette: string;
  filter: (typeof VIDEO_FILTERS)[number];
  background: (typeof VIDEO_BACKGROUNDS)[number];
  framing: Framing;
  zoom: (typeof ZOOMS)[number];
  captions: {
    look: (typeof CAPTION_LOOKS)[number];
    size: (typeof SIZES)[number];
    color: VideoColor;
    /** How many words are shown together. */
    together: number;
    /** From the top, in hundredths; null = the template's. */
    y: number | null;
  };
  voice: { volume: number; even: boolean };
  takes: Take[];
  pieces: Piece[];
  parts: VideoPart[];
  chapters: Chapter[];
  fixes: WordFix[];
}

export const MAX_TAKES = 200;
export const MAX_PIECES = 5_000;
export const MAX_PARTS = 2_000;
export const MAX_CHAPTERS = 200;
export const MAX_FIXES = 5_000;
/** A recording is at most this long: six hours. */
export const MAX_TAKE_SECONDS = 21_600;
/** Nothing kept or placed is shorter: under it a picture is not seen. */
export const MIN_SECONDS = 0.1;
export const MAX_VIDEO_CHARS = 1_000_000;

/** To the millisecond: what a moment is kept to. */
export const ms = (t: number): number => Math.round(t * 1000) / 1000;

export type ReadVideo =
  { ok: true; video: VideoEdit } | { ok: false; problem: string };

const flag = (v: unknown, what: string): boolean =>
  typeof v === "boolean" ? v : fail(`${what} is not yes or no.`);
/**
 * A moment, kept to the millisecond. `number` keeps a tenth, which is a whole
 * syllable: a cut read with it would land inside a word.
 */
const seconds = (
  v: unknown,
  what: string,
  max = MAX_TAKE_SECONDS,
  min = 0
): number => {
  number(v, what, min, max);
  return ms(v as number);
};
const share = (v: unknown, what: string) => number(v, what, -50, 150);
const file = (v: unknown, what: string): string => {
  const f = words(v, what, 2_000);
  return f === "" ? fail(`${what} is missing.`) : f;
};

const PLACED = ["id", "kind", "at", "duration"] as const;
const SEEN = [...PLACED, "arrives", "leaves"] as const;
const PART_FIELDS: Record<VideoPartKind, readonly string[]> = {
  clip: [
    ...SEEN,
    "file",
    "name",
    "spot",
    "fill",
    "from",
    "speed",
    "corners",
    "shadow",
    "zoom",
  ],
  picture: [
    ...SEEN,
    "file",
    "name",
    "spot",
    "fill",
    "from",
    "speed",
    "corners",
    "shadow",
    "zoom",
  ],
  text: [...SEEN, "text", "words", "under", "x", "y", "size", "look", "color"],
  ring: [...SEEN, "x", "y", "size", "color"],
  music: [...PLACED, "file", "name", "from", "volume", "duck", "fade"],
  sound: [...PLACED, "file", "name", "from", "volume", "duck", "fade"],
};
export const PART_KINDS = Object.keys(PART_FIELDS) as VideoPartKind[];

function readSpot(raw: unknown): Spot | null {
  if (raw === null) return null;
  const s = record(raw, "A place", ["x", "y", "width"]);
  return {
    x: share(s.x, "A place"),
    y: share(s.y, "A place"),
    width: number(s.width, "A width", 1, 200),
  };
}

function readPart(raw: unknown, taken: Set<string>): VideoPart {
  const kind = oneOf((raw as Raw | null)?.kind, "A part's kind", PART_KINDS);
  const p = record(raw, "A part", [...PART_FIELDS[kind]]);
  const placed = {
    id: id(p.id, "A part", taken),
    at: seconds(p.at, "A start"),
    duration: seconds(p.duration, "A length", MAX_TAKE_SECONDS, MIN_SECONDS),
  };
  if (kind === "music" || kind === "sound")
    return {
      ...placed,
      kind,
      file: file(p.file, "A sound's file"),
      name: words(p.name, "A name", 500),
      from: seconds(p.from, "A start"),
      volume: number(p.volume, "A volume", 0, 200),
      duck: flag(p.duck, "Quieter under the voice"),
      fade: flag(p.fade, "A fade"),
    };
  const seen = {
    ...placed,
    arrives: oneOf(p.arrives, "How it arrives", MOVES),
    leaves: oneOf(p.leaves, "How it leaves", MOVES),
  };
  if (kind === "clip" || kind === "picture")
    return {
      ...seen,
      kind,
      file: file(p.file, "A picture's file"),
      name: words(p.name, "A name", 500),
      spot: readSpot(p.spot),
      fill: flag(p.fill, "Filling the frame"),
      from: seconds(p.from, "A start"),
      speed: number(p.speed, "A speed", 0.25, 4),
      corners: oneOf(p.corners, "Corners", CORNERS),
      shadow: flag(p.shadow, "A shadow"),
      zoom: oneOf(p.zoom, "A zoom", ZOOMS),
    };
  const drawn = {
    ...seen,
    x: share(p.x, "A place"),
    y: share(p.y, "A place"),
    size: oneOf(p.size, "A size", SIZES),
    color: oneOf(p.color, "A colour", VIDEO_COLORS),
  };
  if (kind === "ring") return { ...drawn, kind };
  return {
    ...drawn,
    kind,
    text: oneOf(p.text, "A text's kind", TEXT_KINDS),
    words: words(p.words, "A text", 2_000),
    under: words(p.under, "A second line", 2_000),
    look: oneOf(p.look, "A text's look", TEXT_LOOKS),
  };
}

/** A video from a value that crossed a wire or a column, or what is wrong with it. */
export function readVideo(raw: unknown): ReadVideo {
  try {
    const v = record(raw, "A video", [
      "kind",
      "version",
      "title",
      "lang",
      "shape",
      "template",
      "palette",
      "filter",
      "background",
      "framing",
      "zoom",
      "captions",
      "voice",
      "takes",
      "pieces",
      "parts",
      "chapters",
      "fixes",
    ]);
    if (v.kind !== "video" || v.version !== 1)
      return fail("Not a video this pod knows.");
    if (JSON.stringify(raw).length > MAX_VIDEO_CHARS)
      return fail("This video has too many changes to save.");
    // One id, one thing, across recordings, pieces, parts and chapters.
    const taken = new Set<string>();
    const takes = list(v.takes, "A video", MAX_TAKES).map((rawT): Take => {
      const t = record(rawT, "A recording", ["id", "file", "name", "duration"]);
      return {
        id: id(t.id, "A recording", taken),
        file: file(t.file, "A recording's file"),
        name: words(t.name, "A name", 500),
        duration: seconds(
          t.duration,
          "A recording's length",
          MAX_TAKE_SECONDS,
          MIN_SECONDS
        ),
      };
    });
    const lengths = new Map(takes.map((t) => [t.id, t.duration]));
    const known = (take: unknown): string =>
      typeof take === "string" && lengths.has(take)
        ? take
        : fail("A piece of a recording this video does not have.");
    const pieces = list(v.pieces, "A video", MAX_PIECES).map((rawP): Piece => {
      const p = record(rawP, "A piece", [
        "id",
        "take",
        "from",
        "to",
        "framing",
      ]);
      const take = known(p.take);
      const from = seconds(p.from, "Where a piece starts");
      // A file's own length is rounded: a hair past its end is its end.
      const to = seconds(p.to, "Where a piece ends");
      if (to > (lengths.get(take) ?? 0) + 0.05)
        return fail("A piece ends after its recording.");
      if (to - from < MIN_SECONDS - 1e-6)
        return fail("A piece is too short to be seen.");
      return {
        id: id(p.id, "A piece", taken),
        take,
        from,
        to,
        ...(p.framing === undefined
          ? {}
          : { framing: oneOf(p.framing, "A framing", FRAMINGS) }),
      };
    });
    if (pieces.length === 0) return fail("A video keeps at least one piece.");
    const c = record(v.captions, "Captions", [
      "look",
      "size",
      "color",
      "together",
      "y",
    ]);
    const voice = record(v.voice, "The voice", ["volume", "even"]);
    const video: VideoEdit = {
      kind: "video",
      version: 1,
      title: words(v.title, "A title", 2_000),
      lang: oneOf(v.lang, "A video's language", ["en", "fr"] as const),
      shape: oneOf(
        v.shape,
        "A video's shape",
        Object.keys(VIDEO_SHAPES) as VideoShape[]
      ),
      template: oneOf(v.template, "A template", VIDEO_TEMPLATES),
      palette: words(v.palette, "Colours", 200),
      filter: oneOf(v.filter, "A filter", VIDEO_FILTERS),
      background: oneOf(v.background, "A background", VIDEO_BACKGROUNDS),
      framing: oneOf(v.framing, "A framing", FRAMINGS),
      zoom: oneOf(v.zoom, "A zoom", ZOOMS),
      captions: {
        look: oneOf(c.look, "Captions", CAPTION_LOOKS),
        size: oneOf(c.size, "A size", SIZES),
        color: oneOf(c.color, "A colour", VIDEO_COLORS),
        together: Math.round(number(c.together, "Words shown together", 1, 12)),
        y: c.y === null ? null : number(c.y, "A height", 0, 100),
      },
      voice: {
        volume: number(voice.volume, "A volume", 0, 200),
        even: flag(voice.even, "An even volume"),
      },
      takes,
      pieces,
      parts: list(v.parts, "A video", MAX_PARTS).map((p) => readPart(p, taken)),
      chapters: list(v.chapters, "A video", MAX_CHAPTERS).map((rawC) => {
        const h = record(rawC, "A chapter", ["id", "at", "title"]);
        return {
          id: id(h.id, "A chapter", taken),
          at: seconds(h.at, "Where a chapter starts"),
          title: words(h.title, "A chapter's title", 500),
        };
      }),
      fixes: list(v.fixes, "A video", MAX_FIXES).map((rawF) => {
        const f = record(rawF, "A correction", ["take", "at", "words"]);
        return {
          take: known(f.take),
          at: seconds(f.at, "A correction"),
          words: words(f.words, "A correction", 200),
        };
      }),
    };
    return { ok: true, video };
  } catch (error) {
    if (error instanceof Problem) return { ok: false, problem: error.message };
    throw error;
  }
}

/** A first version: every recording, whole, in order. */
export function newVideo(
  takes: readonly Take[],
  start: Partial<Pick<VideoEdit, "title" | "lang" | "shape" | "template">> = {}
): VideoEdit {
  const long = takes.reduce((sum, t) => sum + t.duration, 0) > 180;
  return {
    kind: "video",
    version: 1,
    title: start.title ?? takes[0]?.name ?? "",
    lang: start.lang ?? "en",
    // Long videos are watched wide and with their own player's captions.
    shape: start.shape ?? (long ? "wide" : "tall"),
    template: start.template ?? (long ? "full" : "talk"),
    palette: "night",
    filter: "natural",
    background: "own",
    framing: "wide",
    zoom: "none",
    captions: {
      look: long ? "off" : "boxed",
      size: "medium",
      color: "accent",
      together: 4,
      y: null,
    },
    voice: { volume: 100, even: false },
    takes: takes.map((t) => ({ ...t })),
    pieces: takes.map((t) => ({
      id: `p-${t.id}`,
      take: t.id,
      from: 0,
      to: t.duration,
    })),
    parts: [],
    chapters: [],
    fixes: [],
  };
}

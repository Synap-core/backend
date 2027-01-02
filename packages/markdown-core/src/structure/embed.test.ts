/**
 * Objects of the pod on a page and on a slide, and what a version keeps of a
 * thing it does not know: the same rules for both, so the same cases.
 */
import { describe, expect, it } from "vitest";
import { serializeEmbed } from "../embeds.js";
import { shownViews } from "../made-page/index.js";
import {
  addBlock,
  blockName,
  duplicateBlock,
  moveBlock,
  newBlock,
  readPage,
  removeBlocks,
  renderLayout,
  samePage,
  type PageLayout,
} from "../page-layout/index.js";
import { locateEmbeds } from "../readable.js";
import {
  addObject,
  moveObjects,
  pasteObjects,
  readDeck,
  removeObjects,
  renderDeck,
  sameDeck,
  type Deck,
} from "../slides/index.js";
import { embedOf } from "./embed.js";

const VIEW = "11111111-2222-4333-8444-555555555555";
const ITEM = "66666666-7777-4888-9999-000000000000";
const FILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
type Raw = Record<string, unknown>;

/** A page or a deck of one place, holding these, as they crossed the wire. */
const pageOf = (...blocks: unknown[]) => ({
  kind: "page",
  version: 1,
  title: "Plan",
  lang: "en",
  theme: "paper",
  numbered: false,
  sections: [
    {
      id: "s1",
      fill: "none",
      width: "narrow",
      top: 32,
      bottom: 32,
      line: false,
      rows: [
        {
          id: "r1",
          gap: 32,
          align: "top",
          columns: [{ id: "c1", width: 100, boxed: false, blocks }],
        },
      ],
    },
  ],
});
const deckOf = (...objects: unknown[]) => ({
  kind: "slides",
  version: 1,
  title: "Plan",
  lang: "en",
  size: "16:9",
  theme: "paper",
  showNotes: false,
  slides: [{ id: "s1", objects, notes: "" }],
});

const pageRead = (raw: unknown): PageLayout => {
  const read = readPage(JSON.parse(JSON.stringify(raw)));
  if (!read.ok) throw new Error(read.problem);
  return read.page;
};
const deckRead = (raw: unknown): Deck => {
  const read = readDeck(JSON.parse(JSON.stringify(raw)));
  if (!read.ok) throw new Error(read.problem);
  return read.deck;
};

const onPage = { width: 50, place: "left", above: 0, below: 16 };
const onSlide = { x: 10, y: 20, w: 300, h: 200, rot: 0, opacity: 100 };
/** Both editors, seen the same way. */
const BOTH = [
  {
    name: "a page",
    where: onPage as Raw,
    moved: { width: 80 } as Raw,
    ok: (...things: unknown[]) => readPage(pageOf(...things)).ok,
    read: (...things: unknown[]) =>
      pageRead(pageOf(...things)).sections[0]!.rows[0]!.columns[0]!
        .blocks as unknown as Raw[],
    print: (...things: unknown[]) => renderLayout(pageRead(pageOf(...things))),
  },
  {
    name: "a slide",
    where: onSlide as Raw,
    moved: { x: 400 } as Raw,
    ok: (...things: unknown[]) => readDeck(deckOf(...things)).ok,
    read: (...things: unknown[]) =>
      deckRead(deckOf(...things)).slides[0]!.objects as unknown as Raw[],
    print: (...things: unknown[]) => renderDeck(deckRead(deckOf(...things))),
  },
];

describe.each(BOTH)("on $name", ({ name, where, moved, ok, read, print }) => {
  const look = name === "a page" ? { height: 360 } : {};
  const view = {
    id: "v",
    ...where,
    kind: "view",
    viewId: VIEW,
    name: 'Salaries "2027" & <b>',
    caption: "",
    ...look,
  };
  const item = {
    id: "i",
    ...where,
    kind: "item",
    entityId: ITEM,
    name: "Ada Lovelace",
    caption: "",
  };
  /** A kind nobody has: what a newer version could have placed. */
  const hologram = {
    id: "h",
    ...where,
    kind: "hologram",
    beam: { angle: 40, of: [ITEM, null, "<script>x</script>"] },
    glow: true,
  };

  it("a view and an item come back as they were, and need a real id", () => {
    expect(read(view, item)).toEqual([view, item]);
    for (const id of ["../admin", "", 7, undefined]) {
      expect(ok({ ...view, viewId: id })).toBe(false);
      expect(ok({ ...item, entityId: id })).toBe(false);
    }
    expect(ok({ ...item, html: "<b>x</b>" })).toBe(false);
  });

  it("each is one embed of the document, written and read back the same", () => {
    const [v, i] = read(view, item) as { kind: string }[];
    const text = [v!, i!].map((o) => serializeEmbed(embedOf(o)!)).join("\n\n");
    expect(
      locateEmbeds(text).map(({ embed }) => [embed.directive, embed.ref])
    ).toEqual([
      ["synap-view", { viewId: VIEW }],
      ["synap-entity", { id: ITEM }],
    ]);
  });

  it("a reader gets the titles alone: no id, no address, no way in", () => {
    const html = print(view, { ...item, caption: "Our <i>first</i> hire" });
    expect(shownViews(html)).toEqual([
      'Salaries "2027" & <b>',
      "Our <i>first</i> hire",
    ]);
    expect(html).not.toMatch(/11111111|66666666|\/open\/|<i>|Ada/);
    expect(html).toContain('data-view-slot="v"');
    expect(html).toContain('data-item-slot="i"');
  });

  it("a kind this version does not know is kept whole, and refuses nothing", () => {
    const [kept, beside] = read(hologram, item);
    expect(beside).toEqual(item);
    const { id: _id, ...rest } = hologram;
    const own = Object.fromEntries(
      Object.entries(rest).filter(([field]) => !(field in where))
    );
    expect(kept).toEqual({ id: "h", ...where, kind: "unknown", was: own });
    // Saved and read again, any number of times: the same thing.
    expect(read(kept)).toEqual([kept]);
    expect(read(...read(kept))).toEqual([kept]);
  });

  it("it is said, and nothing of it is printed", () => {
    const html = print(hologram);
    expect(html).toContain("Not shown in this version of Synap");
    expect(html).not.toMatch(/hologram|beam|66666666|<script/);
    expect(shownViews(html)).toEqual([]);
  });

  it("once known, it is what it was, where it stands now", () => {
    const { id, ...rest } = item;
    const was = Object.fromEntries(
      Object.entries(rest).filter(([field]) => !(field in where))
    );
    const kept = { id, ...where, ...moved, kind: "unknown", was };
    expect(read(kept)).toEqual([{ ...item, ...moved }]);
  });

  it("known by now, yet not readable as that: still kept, never a refusal", () => {
    const kept = {
      id: "k",
      ...where,
      kind: "unknown",
      was: { kind: "item", entityId: "old-style", card: "wide" },
    };
    expect(read(kept)).toEqual([kept]);
  });

  it("what is kept is a thing with a kind and a place, never a way around the reading", () => {
    const kept = (was: unknown, more: Raw = {}) =>
      ok({ id: "k", ...where, kind: "unknown", was, ...more });
    expect(kept({ kind: "hologram" })).toBe(true);
    expect(kept({ kind: "hologram" }, { html: "<b>x</b>" })).toBe(false);
    expect(kept({ kind: "unknown", was: { kind: "hologram" } })).toBe(false);
    expect(kept({ kind: "hologram", id: "other" })).toBe(false);
    for (const was of [undefined, null, [], "x", {}, { kind: "<b>" }])
      expect(kept(was), JSON.stringify(was)).toBe(false);
    for (const kind of ["<b>", "", 4, null, undefined, "x".repeat(60)])
      expect(ok({ ...hologram, kind }), String(kind)).toBe(false);
    // Where it stands is still read, and an id is still one thing's.
    expect(ok({ ...hologram, id: '"><script>' })).toBe(false);
    expect(ok(hologram, { ...item, id: "h" })).toBe(false);
    const [size] = Object.keys(moved);
    expect(ok({ ...hologram, [size!]: "wide" })).toBe(false);
  });
});

describe("what a person does with them", () => {
  const hologram = { kind: "hologram", glow: true };

  it("on a page: placed, moved, copied, taken away", () => {
    const start = pageRead(pageOf({ id: "h", ...onPage, ...hologram }));
    const added = addBlock(
      start,
      { kind: "item", entityId: ITEM, name: "Ada" },
      { at: "block", id: "h", side: "right" }
    )!;
    expect(samePage(added.page, JSON.parse(JSON.stringify(added.page)))).toBe(
      true
    );
    const over = moveBlock(added.page, "h", {
      at: "block",
      id: added.id,
      side: "below",
    });
    const twice = duplicateBlock(over, "h")!;
    const all = pageRead(twice.page).sections[0]!.rows.flatMap((r) =>
      r.columns.flatMap((c) => c.blocks)
    );
    expect(all.map(blockName)).toEqual(["Ada", "", ""]);
    expect(all.slice(1).map((b) => b.kind === "unknown" && b.was)).toEqual([
      hologram,
      hologram,
    ]);
    const left = removeBlocks(twice.page, ["h", twice.id]);
    expect(renderLayout(left)).not.toContain('class="kept"');
  });

  it("on a slide: placed in the middle, moved, copied, taken away", () => {
    const start = deckRead(deckOf({ id: "h", ...onSlide, ...hologram }));
    const one = addObject(start, "s1", {
      kind: "view",
      viewId: VIEW,
      name: "Bookings",
    })!;
    const two = addObject(one.deck, "s1", {
      kind: "item",
      entityId: ITEM,
      name: "Ada",
    })!;
    const placed = two.deck.slides[0]!.objects;
    expect(placed.slice(1).map((o) => o.x + o.w / 2)).toEqual([480, 480]);
    expect(sameDeck(two.deck, JSON.parse(JSON.stringify(two.deck)))).toBe(true);
    const moved = moveObjects(two.deck, "s1", ["h"], 5, 5);
    const pasted = pasteObjects(moved, "s1", [moved.slides[0]!.objects[0]!]);
    const copy = deckRead(pasted.deck).slides[0]!.objects.at(-1)!;
    expect(copy).toMatchObject({
      x: 35,
      y: 45,
      kind: "unknown",
      was: hologram,
    });
    const left = removeObjects(pasted.deck, "s1", ["h", pasted.ids[0]!]);
    expect(renderDeck(left)).not.toContain('class="kept"');
  });
});

describe("a picture taken from the pod", () => {
  const picture = {
    ...newBlock({ kind: "picture" }, "p"),
    src: "data:image/png;base64,iVBORw0KGgo=",
  };

  it("remembers its file, which no reader is told", () => {
    const page = pageRead(pageOf({ ...picture, fileId: FILE }));
    expect(page.sections[0]!.rows[0]!.columns[0]!.blocks[0]).toMatchObject({
      fileId: FILE,
    });
    expect(renderLayout(page)).not.toContain("aaaaaaaa");
    expect(readPage(pageOf({ ...picture, fileId: "../x" })).ok).toBe(false);
  });

  it("one from a computer has none, and is no embed", () => {
    const block = pageRead(pageOf(picture)).sections[0]!.rows[0]!.columns[0]!
      .blocks[0]!;
    expect(block).not.toHaveProperty("fileId");
    expect(embedOf(block)).toBeNull();
  });
});

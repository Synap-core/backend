/**
 * A board holds no copy of the records its cards show. The card below is the
 * one the apps and the place door wrote until 2 Jan 2027 (synap-app
 * `useExpandNeighbors.ts` `linkedThing`, `placeResourcesOnWhiteboard.ts`).
 *
 * Each test names the line whose revert fails it.
 */
import { describe, expect, it } from "vitest";
import {
  PlaceOnBoardRequestSchema,
  boardTextWithoutRecordCopies,
  boardWithoutRecordCopies,
  withoutRecordCopy,
} from "./index.js";

const SECRET = "salary-91000";
const oldCard = {
  id: "shape:card",
  typeName: "shape",
  type: "entityCard",
  x: 10,
  y: 20,
  parentId: "page:page",
  props: {
    w: 240,
    h: 160,
    entityId: "e-1",
    entityType: "person",
    profileId: "p-1",
    title: "Ana",
    properties: { note: SECRET },
    status: SECRET,
    progress: 0,
    updatedAt: SECRET,
    brandColor: "#112233",
    brandMeta: { brandVoice: { tone: SECRET } },
  },
  meta: { placedAt: "2026-12-28T00:00:00Z", mine: "kept" },
};
const cleanCard = {
  ...oldCard,
  props: {
    w: 240,
    h: 160,
    entityId: "e-1",
    entityType: "person",
    profileId: "p-1",
    title: "Ana",
    properties: {},
    progress: 0,
    brandColor: "#112233",
  },
};
// A sticky a person wrote: its words are the board's, whatever they are.
const sticky = {
  id: "shape:note",
  typeName: "shape",
  type: "sticky",
  props: { content: "Call Ana", properties: { a: 1 }, status: "open" },
};

describe("withoutRecordCopy", () => {
  // Reverting line: `properties: {}` (to `properties`), or any name taken out
  // in the destructuring.
  it("keeps the pointer, the title and the card's own marks; nothing else of the record", () => {
    expect(withoutRecordCopy(oldCard)).toEqual(cleanCard);
  });

  // Reverting line: `if (clean) return record`.
  it("run again, or on any other record, it is the SAME object: nothing to write", () => {
    const once = withoutRecordCopy(oldCard);
    expect(withoutRecordCopy(once)).toBe(once);
    for (const other of [sticky, null, undefined, 3, { type: "entityCard" }])
      expect(withoutRecordCopy(other)).toBe(other);
  });

  // Reverting line: `BOARD_STATUSES` (to an empty set).
  it("keeps the mark of a card whose request waits or landed: it is the board's own", () => {
    for (const status of ["pending", "approved", "created"]) {
      const card = {
        type: "entityCard",
        props: { title: "A", properties: {}, status },
      };
      expect(withoutRecordCopy(card)).toBe(card);
    }
    // Reverting line: "active" put back in `BOARD_STATUSES`.
    expect(
      withoutRecordCopy({
        type: "entityCard",
        props: { title: "A", properties: {}, status: "active" },
      }).props
    ).toEqual({ title: "A", properties: {} });
  });
});

describe("boardWithoutRecordCopies: every form a body was stored in", () => {
  const records = { "shape:card": oldCard, "shape:note": sticky };
  const clean = { "shape:card": cleanCard, "shape:note": sticky };
  const schema = { schemaVersion: 2 };

  // Reverting line: `key === "store" ? boardWithoutRecordCopies(value)`.
  it.each<[string, object, object]>([
    ["bare", records, clean],
    ["a room's save", { store: records }, { store: clean }],
    [
      "a content save",
      { version: 1, category: "canvas", store: records, elements: [] },
      { version: 1, category: "canvas", store: clean, elements: [] },
    ],
    [
      "tldraw's snapshot in the store",
      { store: { store: records, schema }, kept: 1 },
      { store: { store: clean, schema }, kept: 1 },
    ],
  ])("%s", (_what, body, expected) => {
    const before = structuredClone(body);
    expect(boardWithoutRecordCopies(body)).toEqual(expected);
    // The caller's own object is left as it was.
    expect(body).toEqual(before);
    expect(boardWithoutRecordCopies(expected)).toBe(expected);
  });

  // Reverting line: `clean === body ? text : …`; `return null`.
  it("as text: byte for byte when there is nothing to take out, null when unreadable", () => {
    const text = '{ "store": { "shape:note": {"type":"sticky"} } }';
    expect(boardTextWithoutRecordCopies(text)).toBe(text);
    const cut = JSON.stringify({ store: records });
    expect(boardTextWithoutRecordCopies(cut)).not.toContain(SECRET);
    expect(boardTextWithoutRecordCopies(cut.slice(0, -5))).toBeNull();
  });
});

describe("the place door's input", () => {
  // Reverting line: resources.ts, `properties: props.optional()` put back.
  it("an entity's fields, state and date are not taken from the caller", () => {
    const parsed = PlaceOnBoardRequestSchema.parse({
      resources: [
        {
          kind: "entity",
          entityId: "7b1f0a8e-1d54-4c11-8f43-5f2d9d3a3b11",
          title: "Ana",
          properties: { note: SECRET },
          status: SECRET,
          updatedAt: SECRET,
        },
      ],
    });
    expect(JSON.stringify(parsed)).not.toContain(SECRET);
    expect(parsed.resources?.[0]).toMatchObject({ title: "Ana" });
  });
});

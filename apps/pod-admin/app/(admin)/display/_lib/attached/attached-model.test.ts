import { describe, expect, it } from "vitest";
import {
  attachedListRows,
  objectNounOf,
  slotWord,
  type PodAttachedRowLike,
} from "./attached-model";

const DEAL = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const PAGE = "33333333-3333-4333-8333-333333333333";
const BOARD = "44444444-4444-4444-8444-444444444444";

const row = (over: Partial<PodAttachedRowLike>): PodAttachedRowLike => ({
  linkId: "l1",
  anchor: {
    kind: "entity",
    id: DEAL,
    title: "Acme Corp",
    entityKind: "company",
  },
  surface: {
    type: "document",
    id: PAGE,
    body: "html",
    title: "Q4 investor update",
  },
  slot: "detail",
  workspaceId: "w1",
  attachedBy: { id: "u1", name: "Ada" },
  attachedAt: "2026-11-29T10:00:00.000Z",
  ...over,
});

const objectPage = (kind: string, id: string) => `/open/${kind}/${id}`;
const spaces = new Map([["w1", "Sales"]]);

describe("attachedListRows", () => {
  it("says the object, the surface, its space and who attached it", () => {
    const [r] = attachedListRows([row({})], spaces, objectPage);
    expect(r).toMatchObject({
      key: "l1",
      objectName: "Acme Corp",
      surfaceName: "Q4 investor update",
      objectNoun: "Company",
      surfaceNoun: "HTML artifact",
      spaceName: "Sales",
      slot: "detail",
      attachedBy: "Ada",
    });
  });

  it("opens the object ON its surface, and the object on its own page", () => {
    const [r] = attachedListRows([row({})], spaces, objectPage);
    expect(r!.openHref).toBe(`/open/entity/${DEAL}?surface=${PAGE}`);
    expect(r!.objectHref).toBe(`/open/entity/${DEAL}`);
    expect(r!.detach).toEqual({
      anchor: { kind: "entity", id: DEAL },
      surface: { type: "document", id: PAGE },
    });
  });

  it("names a non-entity object by its own kind", () => {
    const [r] = attachedListRows(
      [
        row({
          anchor: {
            kind: "project",
            id: PROJECT,
            title: "Display wave",
            entityKind: null,
          },
          surface: {
            type: "view",
            id: BOARD,
            body: "bento",
            title: "Wave cockpit",
          },
        }),
      ],
      spaces,
      objectPage
    );
    expect(r!.objectNoun).toBe(
      objectNounOf({
        kind: "project",
        id: PROJECT,
        title: "x",
        entityKind: null,
      })
    );
    expect(r!.surfaceNoun).toBe("Bento");
  });

  it("lists a gone surface without a door or a Detach the door would refuse", () => {
    const [r] = attachedListRows(
      [
        row({
          surface: { type: "document", id: PAGE, body: null, title: null },
        }),
      ],
      spaces,
      objectPage
    );
    expect(r).toMatchObject({
      surfaceName: null,
      surfaceNoun: null,
      openHref: null,
      detach: null,
    });
    // The object is still there: it still opens.
    expect(r!.objectHref).toBe(`/open/entity/${DEAL}`);
  });

  it("lists a gone object: the surface opens on its own page, no Detach", () => {
    const [r] = attachedListRows(
      [
        row({
          anchor: { kind: "entity", id: DEAL, title: null, entityKind: null },
        }),
      ],
      spaces,
      objectPage
    );
    expect(r).toMatchObject({
      objectName: null,
      objectHref: null,
      detach: null,
    });
    expect(r!.openHref).toBe(`/open/document/${PAGE}`);
  });

  it("a space it cannot name stays unnamed, never a raw id", () => {
    const [r] = attachedListRows(
      [row({ workspaceId: "w9" })],
      spaces,
      objectPage
    );
    expect(r!.spaceName).toBe(null);
  });
});

describe("slotWord", () => {
  const words = { detail: "Detail", card: "Card" };
  it("says the two slots in the page's words and any other made readable", () => {
    expect(slotWord("detail", words)).toBe("Detail");
    expect(slotWord("card", words)).toBe("Card");
    expect(slotWord("side_panel", words)).toBe("Side panel");
    expect(slotWord(null, words)).toBe(null);
  });
});

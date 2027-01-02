import { describe, expect, it } from "vitest";
import {
  BOARD_PLACEMENT_META_KEYS,
  BOARD_SHAPE_TYPES,
  PLACED_ASSET_ID_PREFIX,
  PLACED_BINDING_ID_PREFIX,
  placementCellCount,
  PLACED_SHAPE_ID_PREFIX,
  PlaceOnBoardRequestSchema,
  boardPlacementContext,
  boardFrameShapeId,
  boardRoomId,
  boardStoreMapName,
  buildPlacementRecords,
  indexAbove,
  isValidIndexKey,
  planBoardApply,
  placedShapeId,
  shapeRemovalIds,
  type BoardRecord,
} from "./index.js";

const PLACED_BY = { userId: "u-1", agentUserId: "agent-1" };
const AT = "2026-11-13T12:00:00.000Z";

function shape(
  id: string,
  over: Partial<BoardRecord> & { props?: Record<string, unknown> } = {}
): BoardRecord {
  return {
    id,
    typeName: "shape",
    type: "geo",
    x: 0,
    y: 0,
    rotation: 0,
    index: "a1",
    parentId: "page:p1",
    isLocked: false,
    opacity: 1,
    props: { w: 100, h: 50 },
    meta: {},
    ...over,
  };
}

const board = (...recs: BoardRecord[]) =>
  Object.fromEntries(
    [
      {
        id: "page:p1",
        typeName: "page",
        name: "Page 1",
        index: "a1",
        meta: {},
      },
      ...recs,
    ].map((r) => [r.id, r])
  );

/** The envelope tldraw 2.4.6 `createShapeValidator` checks, key for key. */
function expectTldrawShapeEnvelope(r: BoardRecord) {
  expect(Object.keys(r).sort()).toEqual(
    [
      "id",
      "typeName",
      "x",
      "y",
      "rotation",
      "index",
      "parentId",
      "type",
      "isLocked",
      "opacity",
      "props",
      "meta",
    ].sort()
  );
  expect(r.id.startsWith("shape:")).toBe(true);
  expect(isValidIndexKey(r.index)).toBe(true);
  expect(String(r.parentId)).toMatch(/^(page|shape):/);
  // JSON all the way down: `undefined` fails tldraw's jsonValue validator.
  expect(JSON.parse(JSON.stringify(r))).toEqual(r);
}

describe("frozen persisted names", () => {
  it("keeps the stored names boards already hold", () => {
    expect(BOARD_SHAPE_TYPES).toEqual({
      entityCard: "entityCard",
      view: "view",
      cell: "cell",
      sticky: "sticky",
      artboard: "artboard",
      // synap-app `BoardCardShapeUtil.type` (S2a): new, frozen from here on.
      boardCard: "boardCard",
      synapFrame: "synap-frame",
    });
    expect(BOARD_PLACEMENT_META_KEYS).toEqual({
      pending: "pending",
      placedBy: "placedBy",
      placedAt: "placedAt",
      fitToMedia: "fitToMedia",
      // How an agent left the piece (`asWritten`): new, frozen from here on.
      wrote: "wrote",
    });
    expect(boardRoomId("d1")).toBe("whiteboard-d1");
    expect(boardStoreMapName("d1")).toBe("tl_map_d1");
    expect(PLACED_SHAPE_ID_PREFIX).toBe("shape:synap-placed-");
    expect(PLACED_ASSET_ID_PREFIX).toBe("asset:synap-placed-");
  });
});

describe("indexAbove", () => {
  it("is tldraw's getIndexAbove (values checked against @tldraw/utils 2.4.6)", () => {
    expect(indexAbove(undefined)).toBe("a0");
    expect(indexAbove("a0")).toBe("a1");
    expect(indexAbove("a1V")).toBe("a2");
    expect(indexAbove("a9")).toBe("aA");
    expect(indexAbove("az")).toBe("b00");
    expect(indexAbove("Zz")).toBe("a0");
    expect(indexAbove("zzzzzzzzzzzzzzzzzzzzzzzzzzz")).toBe(
      "zzzzzzzzzzzzzzzzzzzzzzzzzzzV"
    );
  });
  it("refuses a key tldraw refuses", () => {
    expect(isValidIndexKey("a10")).toBe(false);
    expect(isValidIndexKey("")).toBe(false);
    expect(() => indexAbove("a10")).toThrow();
  });
});

describe("buildPlacementRecords", () => {
  const ctxOf = (recs: Record<string, unknown>) => boardPlacementContext(recs);

  it("places each kind as the shape the browser placer makes, marked pending", () => {
    const recs = board(shape("shape:a", { index: "a5" }));
    const built = buildPlacementRecords({
      resources: [
        { kind: "entity", entityId: "e-1", title: "Acme" },
        { kind: "view", viewId: "v-1", viewType: "kanban", title: "Plan" },
        {
          kind: "cellInstance",
          cellInstanceId: "c-1",
          cellKey: "html-embed",
          props: { url: "https://example.com", sourceDocumentId: "d-1" },
          title: "Plan",
          defaultSize: { w: 6, h: 4 },
        },
      ],
      placementKey: "k1",
      context: ctxOf(recs),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    expect(built.records.map((r) => r.type)).toEqual([
      "entityCard",
      "view",
      "cell",
    ]);
    for (const r of built.records) {
      expectTldrawShapeEnvelope(r);
      expect(r.parentId).toBe("page:p1");
      expect(r.meta).toMatchObject({
        pending: true,
        placedBy: PLACED_BY,
        placedAt: AT,
      });
    }
    // Stacked above what the page already holds, in order.
    expect(built.records.map((r) => r.index)).toEqual(["a6", "a7", "a8"]);
    const [card, view, cell] = built.records;
    // The pointer, the kind and the title: nothing else of the record.
    expect(card.props).toEqual({
      w: 240,
      h: 160,
      entityId: "e-1",
      entityType: "entity",
      profileId: null,
      title: "Acme",
      properties: {},
    });
    expect(card.meta).toMatchObject({ fitToMedia: true });
    expect(view.props).toEqual({
      w: 600,
      h: 400,
      referenceMode: "live",
      viewId: "v-1",
    });
    expect(cell.props).toEqual({
      w: 360,
      h: 240,
      cellInstanceId: "c-1",
      cellKey: "html-embed",
      cellProps: '{"sourceDocumentId":"d-1"}',
      title: "Plan",
    });
    expect(built.shapeIds).toEqual(built.records.map((r) => r.id));
  });

  it("fixes ids by the placement key: the same call yields the same ids", () => {
    const args = {
      resources: [{ kind: "entity" as const, entityId: "e-1" }],
      context: ctxOf(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    };
    const a = buildPlacementRecords({ ...args, placementKey: "same" });
    const b = buildPlacementRecords({ ...args, placementKey: "same" });
    const c = buildPlacementRecords({ ...args, placementKey: "other" });
    expect(a.shapeIds).toEqual(b.shapeIds);
    expect(a.shapeIds[0]).toBe(placedShapeId("same", 0));
    expect(a.shapeIds[0].startsWith(PLACED_SHAPE_ID_PREFIX)).toBe(true);
    expect(c.shapeIds[0]).not.toBe(a.shapeIds[0]);
  });

  it("does not mark a shape pending when asked not to (an approved proposal)", () => {
    const built = buildPlacementRecords({
      resources: [{ kind: "entity", entityId: "e-1" }],
      placementKey: "k",
      context: ctxOf(board()),
      placedBy: { ...PLACED_BY, proposalId: "p-1" },
      placedAt: AT,
      pending: false,
    });
    expect(built.records[0].meta).not.toHaveProperty("pending");
    expect(built.records[0].meta).toMatchObject({
      placedBy: { proposalId: "p-1" },
    });
  });

  it("lays an artboard deck out as one artboard per slide, each holding its html cell", () => {
    const recs = board(
      shape("shape:old-board", {
        type: "artboard",
        props: { w: 640, h: 360, pageIndex: 3 },
      })
    );
    const built = buildPlacementRecords({
      resources: [
        {
          kind: "artboard-deck-materialized",
          preset: "linkedin-carousel",
          title: "Launch",
          slides: [
            { cellInstanceId: "c-1", title: "One" },
            { cellInstanceId: "c-2" },
          ],
        },
      ],
      options: { x: 100, y: 200 },
      placementKey: "deck",
      context: ctxOf(recs),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const boards = built.records.filter((r) => r.type === "artboard");
    const cells = built.records.filter((r) => r.type === "cell");
    expect(boards).toHaveLength(2);
    expect(cells).toHaveLength(2);
    expect(built.shapeIds).toEqual(boards.map((b) => b.id));
    for (const r of built.records) expectTldrawShapeEnvelope(r);
    // Page index continues after the board's highest artboard page.
    expect(
      boards.map((b) => (b.props as { pageIndex: number }).pageIndex)
    ).toEqual([4, 5]);
    expect(boards[0].props).toMatchObject({
      presetId: "linkedin-carousel",
      outputWidth: 1080,
      outputHeight: 1350,
      w: 512,
      h: 640,
      background: "paper",
    });
    // Named by format and number; the slide's name is its page's, read by id.
    expect(boards.map((b) => (b.props as { title: string }).title)).toEqual([
      expect.stringMatching(/ 4$/),
      expect.stringMatching(/ 5$/),
    ]);
    expect(JSON.stringify(built.records)).not.toMatch(/Launch/);
    // Left to right from the anchor, `BOARD_SPACING.betweenGroups` apart.
    expect(boards[0].x).toBe(100);
    expect(boards[1].x).toBe(100 + 512 + 48);
    expect(boards[0].y).toBe(200);
    // Each cell is its artboard's child at (0,0), filling it.
    cells.forEach((cell, i) => {
      expect(cell.parentId).toBe(boards[i].id);
      expect(cell.x).toBe(0);
      expect(cell.y).toBe(0);
      expect(cell.props).toMatchObject({
        w: 512,
        h: 640,
        cellKey: "html-embed",
        cellInstanceId: `c-${i + 1}`,
      });
      // The slide's card reads its name off the shape; an unnamed one has none.
      expect((cell.props as { title?: string }).title).toBe(
        i === 0 ? "One" : undefined
      );
    });
  });

  it("places INTO a frame with coordinates relative to the frame", () => {
    const recs = board(
      shape("shape:frame", {
        type: "frame",
        x: 1000,
        y: 500,
        index: "a2",
        props: { w: 800, h: 600 },
      }),
      shape("shape:inside", { parentId: "shape:frame", index: "a3" })
    );
    const built = buildPlacementRecords({
      resources: [{ kind: "entity", entityId: "e-1" }],
      options: { x: 1200, y: 700, frameId: "shape:frame" },
      placementKey: "f",
      context: ctxOf(recs),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const [card] = built.records;
    expect(card.parentId).toBe("shape:frame");
    // The card's corner, minus the frame's page position.
    expect(card.x).toBe(1200 - 1000);
    expect(card.y).toBe(700 - 500);
    expect(card.index).toBe("a4");
  });

  it("refuses a frame the board does not hold", () => {
    expect(() =>
      buildPlacementRecords({
        resources: [{ kind: "entity", entityId: "e-1" }],
        options: { frameId: "shape:nope" },
        placementKey: "f",
        context: ctxOf(board()),
        placedBy: PLACED_BY,
        placedAt: AT,
        pending: true,
      })
    ).toThrow(/frameId/);
  });

  it("anchors to the right of what the board holds when no point is given", () => {
    const recs = board(
      shape("shape:a", { x: 0, y: 40, props: { w: 300, h: 100 } })
    );
    const built = buildPlacementRecords({
      resources: [{ kind: "entity", entityId: "e-1" }],
      placementKey: "k",
      context: ctxOf(recs),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    expect(built.records[0].x).toBe(300 + 120);
    expect(built.records[0].y).toBe(40);
  });

  it("writes a page record on a board that has none", () => {
    const built = buildPlacementRecords({
      resources: [{ kind: "entity", entityId: "e-1" }],
      placementKey: "k",
      context: boardPlacementContext({}),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    expect(built.records[0]).toEqual({
      id: "page:page",
      typeName: "page",
      name: "Page 1",
      index: "a1",
      meta: {},
    });
    expect(built.records[1].parentId).toBe("page:page");
    expect(built.shapeIds).toEqual([built.records[1].id]);
  });
});

describe("updates and removals", () => {
  const recs = board(
    shape("shape:frame", { type: "frame", props: { w: 500, h: 500 } }),
    shape("shape:child", { parentId: "shape:frame" }),
    shape("shape:grandchild", { parentId: "shape:child" }),
    shape("shape:other"),
    {
      id: "binding:b1",
      typeName: "binding",
      type: "arrow",
      fromId: "shape:arrow",
      toId: "shape:child",
    } as BoardRecord
  );

  it("removes a shape with everything it holds and the bindings pointing at them", () => {
    const { ids, missing } = shapeRemovalIds(recs, [
      "shape:frame",
      "shape:nope",
    ]);
    expect(missing).toEqual(["shape:nope"]);
    expect(ids.sort()).toEqual(
      ["binding:b1", "shape:child", "shape:frame", "shape:grandchild"].sort()
    );
  });
});

describe("PlaceOnBoardRequestSchema", () => {
  it("accepts every resource kind the browser placer accepts", () => {
    const parsed = PlaceOnBoardRequestSchema.safeParse({
      resources: [
        { kind: "entity", entityId: "00000000-0000-4000-8000-000000000001" },
        { kind: "view", viewId: "00000000-0000-4000-8000-000000000002" },
        {
          kind: "cellInstance",
          cellInstanceId: "00000000-0000-4000-8000-000000000003",
        },
        { kind: "cellDefinition", cellKey: "kpi" },
        { kind: "html", name: "Hi", html: "<p>hi</p>" },
        {
          kind: "artboard-deck",
          preset: "slide-16-9",
          slides: [{ html: "<p/>" }],
        },
        {
          kind: "automation",
          automationId: "00000000-0000-4000-8000-000000000004",
          mode: "flow",
        },
        { kind: "url", url: "https://example.com" },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("refuses an empty call", () => {
    expect(PlaceOnBoardRequestSchema.safeParse({}).success).toBe(false);
    expect(PlaceOnBoardRequestSchema.safeParse({ resources: [] }).success).toBe(
      false
    );
  });

  it("accepts a change-only call", () => {
    expect(
      PlaceOnBoardRequestSchema.safeParse({ remove: ["shape:a"] }).success
    ).toBe(true);
    expect(
      PlaceOnBoardRequestSchema.safeParse({ remove: ["not-a-shape"] }).success
    ).toBe(false);
  });

  it("refuses a lone options.x or options.y instead of dropping it", () => {
    const base = { remove: ["shape:a"] };
    for (const options of [{ x: 10 }, { y: 10 }]) {
      const parsed = PlaceOnBoardRequestSchema.safeParse({ ...base, options });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.path).toEqual(["options"]);
        expect(parsed.error.issues[0]?.message).toMatch(/x and options\.y/);
      }
    }
    expect(
      PlaceOnBoardRequestSchema.safeParse({ ...base, options: { x: 1, y: 2 } })
        .success
    ).toBe(true);
    expect(
      PlaceOnBoardRequestSchema.safeParse({ ...base, options: {} }).success
    ).toBe(true);
    expect(PlaceOnBoardRequestSchema.safeParse(base).success).toBe(true);
  });
});

describe("options.frame: a conversation frame made by the place door", () => {
  const ENTITY_ID = "7b1f0a8e-1d54-4c11-8f43-5f2d9d3a3b11";
  const ctxOf = (recs: Record<string, unknown>) => boardPlacementContext(recs);
  const place = (recs: Record<string, unknown>, at = AT) =>
    buildPlacementRecords({
      resources: [
        { kind: "entity", entityId: "e-1", title: "A" },
        { kind: "entity", entityId: "e-2", title: "B" },
      ],
      options: {
        frame: { key: "chan-1", title: "Plan the launch" },
        layout: "flow",
      },
      placementKey: "conv",
      context: ctxOf(recs),
      placedBy: PLACED_BY,
      placedAt: at,
      pending: true,
    });

  it("makes the frame when the board has none, and puts the shapes inside it", () => {
    const built = place(board(shape("shape:a", { props: { w: 100, h: 50 } })));
    const frame = built.records.find((r) => r.id === "shape:conv-chan-1");
    expect(boardFrameShapeId("chan-1")).toBe("shape:conv-chan-1");
    expect(frame).toMatchObject({
      type: "frame",
      parentId: "page:p1",
      props: { name: "Plan the launch" },
      meta: { channelId: "chan-1", lastActiveAt: AT, pending: true },
    });
    expectTldrawShapeEnvelope(frame!);
    const kids = built.records.filter((r) => r.parentId === frame!.id);
    expect(kids).toHaveLength(2);
    // Relative to the frame: 24 from its corner, the second one 272 to the right.
    expect([kids[0].x, kids[0].y]).toEqual([24, 24]);
    expect([kids[1].x, kids[1].y]).toEqual([24 + 240 + 32, 24]);
    // The frame holds both, with padding.
    expect(frame!.props).toMatchObject({
      w: 24 + 240 + 32 + 240 + 24,
      h: 24 + 160 + 24,
    });
    expect(built.shapeIds).toEqual(kids.map((k) => k.id));
    expect(built.touch).toEqual([]);
    for (const k of kids) expectTldrawShapeEnvelope(k);
  });

  it("reuses a frame the board holds and moves its lastActiveAt, making nothing twice", () => {
    const first = place(board());
    const recs = board(...first.records.filter((r) => r.typeName === "shape"));
    const again = place(recs, "2026-11-13T13:00:00.000Z");
    expect(again.records.some((r) => r.id === "shape:conv-chan-1")).toBe(false);
    expect(again.touch).toEqual([
      {
        shapeId: "shape:conv-chan-1",
        meta: { lastActiveAt: "2026-11-13T13:00:00.000Z" },
      },
    ]);
    // Same ids as the first call: a retry replaces, never duplicates.
    expect(again.shapeIds).toEqual(first.shapeIds);
    const plan = planBoardApply(recs, {
      create: again.records,
      patch: again.touch,
    });
    expect(plan.skipped).toEqual([]);
    const frame = plan.put.find((r) => r.id === "shape:conv-chan-1");
    expect(frame?.meta).toMatchObject({
      channelId: "chan-1",
      lastActiveAt: "2026-11-13T13:00:00.000Z",
    });
    const kids = plan.put.filter((r) => r.parentId === "shape:conv-chan-1");
    expect(kids).toHaveLength(2);
  });

  it("touches a frame the person's client drew first, and places into it", () => {
    const drawn = shape("shape:conv-chan-1", {
      type: "frame",
      x: 500,
      y: 500,
      props: { w: 800, h: 600, name: "x" },
      meta: { channelId: "chan-1", lastActiveAt: "old" },
    });
    const built = place(board(drawn));
    expect(built.records.every((r) => r.parentId === drawn.id)).toBe(true);
    expect(built.touch).toHaveLength(1);
    const plan = planBoardApply(board(drawn), {
      create: built.records,
      patch: built.touch,
    });
    // The person's frame is kept as it is (not reset) and only its meta moves.
    expect(plan.skipped).toEqual([]);
    expect(plan.put.find((r) => r.id === drawn.id)).toMatchObject({
      x: 500,
      props: { w: 800, h: 600, name: "x" },
      meta: { channelId: "chan-1", lastActiveAt: AT },
    });
  });

  it("lets frameId win when both are given, and refuses a missing frameId", () => {
    expect(() =>
      buildPlacementRecords({
        resources: [{ kind: "entity", entityId: "e-1" }],
        options: { frameId: "shape:nope", frame: { key: "k" } },
        placementKey: "k",
        context: ctxOf(board()),
        placedBy: PLACED_BY,
        placedAt: AT,
        pending: true,
      })
    ).toThrow(/frame_not_found|names no shape/);
  });

  it("accepts the option in the request and refuses a key that is not an id", () => {
    const ok = PlaceOnBoardRequestSchema.safeParse({
      resources: [{ kind: "entity", entityId: ENTITY_ID }],
      options: { frame: { key: "chan-1", title: "T" } },
    });
    expect(ok.success).toBe(true);
    const bad = PlaceOnBoardRequestSchema.safeParse({
      resources: [{ kind: "entity", entityId: ENTITY_ID }],
      options: { frame: { key: "a b/c" } },
    });
    expect(bad.success).toBe(false);
  });
});

describe("where a placement lands (plan 'boards per place' S1)", () => {
  const ctxOf = (recs: Record<string, unknown>) => boardPlacementContext(recs);
  const entity = (id: string) => ({ kind: "entity" as const, entityId: id });
  /** The page-space box of a built shape (its parent frame's offset added). */
  const boxOf = (
    r: BoardRecord,
    frameAt: { x: number; y: number } = { x: 0, y: 0 }
  ) => {
    const p = r.props as { w: number; h: number };
    const x = (r.x as number) + frameAt.x;
    const y = (r.y as number) + frameAt.y;
    return { x, y, w: p.w, h: p.h };
  };
  const overlaps = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number }
  ) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it("centres the first placement on an empty board on (0, 0)", () => {
    const built = buildPlacementRecords({
      resources: [entity("e-1")],
      placementKey: "first",
      context: ctxOf(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const card = built.records.find((r) => r.typeName === "shape")!;
    expect([card.x, card.y]).toEqual([-120, -80]);
  });

  it("centres a group, and a new section with it, on an empty board", () => {
    const flow = buildPlacementRecords({
      resources: [entity("e-1"), entity("e-2")],
      options: { layout: "flow" },
      placementKey: "group",
      context: ctxOf(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const [a, b] = flow.records.filter((r) => r.typeName === "shape");
    // Two 240-wide cards 32 apart: 512 wide, centred.
    expect(a!.x).toBe(-256);
    expect((b!.x as number) + 240).toBe(256);
    expect(a!.y).toBe(-80);

    const sectioned = buildPlacementRecords({
      resources: [entity("e-1")],
      options: { frame: { key: "s-1", title: "Plan" } },
      placementKey: "sectioned",
      context: ctxOf(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const frame = sectioned.records.find((r) => r.id === "shape:conv-s-1")!;
    const p = frame.props as { w: number; h: number };
    expect((frame.x as number) + p.w / 2).toBe(0);
    expect((frame.y as number) + p.h / 2).toBe(0);
  });

  it("does not move a placement the caller anchored on an empty board", () => {
    const anchored = buildPlacementRecords({
      resources: [entity("e-1")],
      options: { x: 500, y: 300 },
      placementKey: "k",
      context: ctxOf(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const card = anchored.records.find((r) => r.typeName === "shape")!;
    // Its top-left corner, the point `update` moves and the board reads back.
    expect([card.x, card.y]).toEqual([500, 300]);
  });

  it("a piece and a deck put at the same point share their corner", () => {
    const at = (
      resources: Parameters<typeof buildPlacementRecords>[0]["resources"]
    ) => {
      const built = buildPlacementRecords({
        resources,
        options: { x: 40, y: 60 },
        placementKey: "corner",
        context: ctxOf(board()),
        placedBy: PLACED_BY,
        placedAt: AT,
        pending: true,
      });
      const first = built.records.find((r) => r.id === built.shapeIds[0])!;
      return [first.x, first.y];
    };
    expect(at([entity("e-1")])).toEqual([40, 60]);
    expect(
      at([
        {
          kind: "artboard-deck-materialized",
          preset: "linkedin-carousel",
          slides: [{ cellInstanceId: "c-1" }],
        },
      ])
    ).toEqual([40, 60]);
  });

  describe("into a section the board holds", () => {
    const FRAME_AT = { x: 1000, y: 500 };
    const sectionBoard = () =>
      board(
        shape("shape:sec", {
          type: "frame",
          x: FRAME_AT.x,
          y: FRAME_AT.y,
          index: "a2",
          props: { w: 320, h: 200, name: "Session" },
        }),
        shape("shape:kept", {
          type: "entityCard",
          parentId: "shape:sec",
          x: 24,
          y: 24,
          index: "a1",
          props: { w: 240, h: 160 },
        })
      );
    const placeInto = (recs: Record<string, unknown>, key: string) =>
      buildPlacementRecords({
        resources: [entity(`e-${key}`)],
        options: { frameId: "shape:sec" },
        placementKey: key,
        context: ctxOf(recs),
        placedBy: PLACED_BY,
        placedAt: AT,
        pending: true,
      });

    it("takes the next free spot below what it holds, and the section grows to fit", () => {
      const built = placeInto(sectionBoard(), "one");
      const card = built.records.find((r) => r.typeName === "shape")!;
      expect(card.parentId).toBe("shape:sec");
      // Below the kept card (24 + 160) with the grid gap, at the padding.
      expect([card.x, card.y]).toEqual([24, 24 + 160 + 32]);
      expect(
        overlaps(boxOf(card, FRAME_AT), {
          x: FRAME_AT.x + 24,
          y: FRAME_AT.y + 24,
          w: 240,
          h: 160,
        })
      ).toBe(false);
      // The section grows to hold both, with padding; its width already fits.
      expect(built.touch).toEqual([
        { shapeId: "shape:sec", w: 320, h: 216 + 160 + 24 },
      ]);
      const plan = planBoardApply(sectionBoard(), {
        create: built.records,
        patch: built.touch,
      });
      expect(plan.put.find((r) => r.id === "shape:sec")?.props).toMatchObject({
        w: 320,
        h: 400,
        name: "Session",
      });
    });

    it("a second placement never overlaps the first; a retry stays where it was", () => {
      const first = placeInto(sectionBoard(), "one");
      const plan = planBoardApply(sectionBoard(), {
        create: first.records,
        patch: first.touch,
      });
      const after = { ...sectionBoard() } as Record<string, BoardRecord>;
      for (const r of plan.put) after[r.id] = r;

      const second = placeInto(after, "two");
      const a = first.records.find((r) => r.typeName === "shape")!;
      const b = second.records.find((r) => r.typeName === "shape")!;
      expect(overlaps(boxOf(a, FRAME_AT), boxOf(b, FRAME_AT))).toBe(false);
      expect(b.y).toBe((a.y as number) + 160 + 32);
      expect(second.touch).toEqual([
        { shapeId: "shape:sec", w: 320, h: 400 + 160 + 32 },
      ]);

      // The first call retried on the board that holds it: same spot, no growth.
      const retry = placeInto(after, "one");
      const r = retry.records.find((x) => x.typeName === "shape")!;
      expect([r.x, r.y]).toEqual([a.x, a.y]);
      expect(retry.touch).toEqual([]);
    });

    it("an artboard takes the next spot but keeps its size", () => {
      const recs = board(
        shape("shape:sec", {
          type: "artboard",
          x: 0,
          y: 0,
          props: { w: 320, h: 200 },
        }),
        shape("shape:kept", {
          parentId: "shape:sec",
          x: 24,
          y: 24,
          props: { w: 240, h: 160 },
        })
      );
      const built = placeInto(recs, "art");
      expect(built.touch).toEqual([]);
    });

    it("a section inside another grows, and the one that holds it with it", () => {
      // Revert: `growHolders(...)` in `buildPlacementRecords`.
      const frame = (w: number, h: number, over: Partial<BoardRecord> = {}) =>
        shape("shape:sec", { type: "frame", props: { w, h }, ...over });
      const recs = board(
        frame(400, 260, { id: "shape:out" }),
        frame(320, 208, { parentId: "shape:out", x: 24, y: 24 }),
        shape("shape:kept", {
          parentId: "shape:sec",
          x: 24,
          y: 24,
          props: { w: 240, h: 160 },
        }),
        shape("shape:under", { x: 0, y: 300 })
      );
      const built = placeInto(recs, "deep");
      expect(built.touch).toEqual([
        { shapeId: "shape:sec", w: 320, h: 400 },
        { shapeId: "shape:out", w: 400, h: 448 },
      ]);
      expect(built.covered).toEqual(["shape:under"]);
    });
  });
});

describe("image and document pieces become shapes the board draws (report 42c47956, #4)", () => {
  const SVG = "data:image/svg+xml;base64,PHN2Zy8+";
  const built = () =>
    buildPlacementRecords({
      resources: [
        {
          kind: "image",
          src: SVG,
          mimeType: "image/svg+xml",
          w: 1280,
          h: 640,
          name: "Diagram",
          fileSize: 2048,
        },
        { kind: "document", documentId: "d-1", title: "Brief" },
      ],
      placementKey: "pieces",
      context: boardPlacementContext(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });

  it("an SVG image is tldraw 2.4.6's image shape over its asset record, the asset first", () => {
    const { records, shapeIds } = built();
    const assetAt = records.findIndex((r) => r.typeName === "asset");
    const imageAt = records.findIndex(
      (r) => r.typeName === "shape" && r.type === "image"
    );
    expect(assetAt).toBeGreaterThan(-1);
    expect(assetAt).toBeLessThan(imageAt);
    const asset = records[assetAt]!;
    const image = records[imageAt]!;
    // `TLBaseAsset`: id `asset:…`, typeName, type, props, meta.
    expect(Object.keys(asset).sort()).toEqual(
      ["id", "typeName", "type", "props", "meta"].sort()
    );
    expect(asset.id.startsWith("asset:synap-placed-")).toBe(true);
    expect(asset.type).toBe("image");
    // `imageAssetValidator` props, key for key (fileSize is optional).
    expect(asset.props).toEqual({
      name: "Diagram",
      src: SVG,
      w: 1280,
      h: 640,
      mimeType: "image/svg+xml",
      isAnimated: false,
      fileSize: 2048,
    });
    expect(asset.meta).toEqual({});
    // `imageShapeProps`, key for key, pointing at the asset.
    expectTldrawShapeEnvelope(image);
    expect(image.props).toEqual({
      w: 640,
      h: 320,
      playing: true,
      url: "",
      assetId: asset.id,
      crop: null,
      flipX: false,
      flipY: false,
    });
    expect(image.meta).toMatchObject({ pending: true });
    expect(shapeIds).toContain(image.id);
    expect(shapeIds).not.toContain(asset.id);
  });

  it("a document is a cell shape of the `document` cell, inline, naming its document", () => {
    const { records } = built();
    const cell = records.find(
      (r) => r.type === BOARD_SHAPE_TYPES.cell && r.typeName === "shape"
    )!;
    expectTldrawShapeEnvelope(cell);
    expect(cell.props).toMatchObject({
      cellInstanceId: "",
      cellKey: "document",
      title: "Brief",
    });
    expect(
      JSON.parse(String((cell.props as Record<string, unknown>).cellProps))
    ).toEqual({
      documentId: "d-1",
    });
  });

  it("a board piece is S2a's boardCard shape naming the other board", () => {
    const { records } = buildPlacementRecords({
      resources: [{ kind: "board", viewId: "v-2", title: "Roadmap" }],
      placementKey: "board-card",
      context: boardPlacementContext(board()),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
    const card = records.find((r) => r.typeName === "shape")!;
    expectTldrawShapeEnvelope(card);
    expect(card.type).toBe("boardCard");
    // synap-app `BoardCardShape` props, key for key.
    expect(card.props).toEqual({
      w: 280,
      h: 120,
      viewId: "v-2",
      title: "Roadmap",
    });
  });

  it("an image piece names exactly one source", () => {
    const base = { kind: "image" as const };
    const parse = (r: Record<string, unknown>) =>
      PlaceOnBoardRequestSchema.safeParse({ resources: [r] }).success;
    expect(
      parse({ ...base, fileId: "00000000-0000-4000-8000-000000000001" })
    ).toBe(true);
    expect(parse({ ...base, svg: "<svg/>" })).toBe(true);
    expect(parse(base)).toBe(false);
    expect(
      parse({
        ...base,
        svg: "<svg/>",
        fileId: "00000000-0000-4000-8000-000000000001",
      })
    ).toBe(false);
  });
});

describe("notes, texts, sections and arrows", () => {
  const build = (
    resources: Parameters<typeof buildPlacementRecords>[0]["resources"],
    recs: Record<string, unknown> = board(),
    options?: Parameters<typeof buildPlacementRecords>[0]["options"]
  ) =>
    buildPlacementRecords({
      resources,
      options,
      placementKey: "pieces",
      context: boardPlacementContext(recs),
      placedBy: PLACED_BY,
      placedAt: AT,
      pending: true,
    });
  const propKeys = (r: BoardRecord) => Object.keys(r.props as object).sort();

  const column = () =>
    build([
      { kind: "section", title: "Ideas", ref: "s" },
      { kind: "note", text: "one", parent: "ref:s", ref: "a" },
      { kind: "text", text: "two", parent: "ref:s", ref: "b" },
      { kind: "arrow", from: "ref:a", to: "ref:b", label: "then" },
    ]);

  it("a note is the sticky tool's shape, with exactly its props", () => {
    const [note] = build([{ kind: "note", text: "Idea" }]).records;
    expect(note).toMatchObject({
      type: "sticky",
      props: { w: 240, h: 160, content: "Idea", color: "yellow" },
      meta: { pending: true, placedBy: PLACED_BY, placedAt: AT },
    });
    expect(propKeys(note!)).toEqual(["color", "content", "h", "w"]);
    expectTldrawShapeEnvelope(note!);
  });

  it("a text carries exactly tldraw 2.4.6's text props", () => {
    const [text] = build([{ kind: "text", text: "Hello" }]).records;
    expect(text!.type).toBe("text");
    expect(propKeys(text!)).toEqual(
      [
        "color",
        "size",
        "font",
        "textAlign",
        "w",
        "text",
        "scale",
        "autoSize",
      ].sort()
    );
    expectTldrawShapeEnvelope(text!);
  });

  it("a section is a frame with w, h and name only, holding its children", () => {
    const built = column();
    const [section, note, text] = built.records;
    expect(section!.type).toBe("frame");
    expect(propKeys(section!)).toEqual(["h", "name", "w"]);
    expect([note!.parentId, text!.parentId]).toEqual([
      section!.id,
      section!.id,
    ]);
    expect([note!.x, note!.y]).toEqual([24, 24]);
    // The arrow's label ("then") needs 160 between the two.
    // Each column is as wide as its own widest piece.
    expect([text!.x, text!.y]).toEqual([24 + 240 + 160, 24]);
    expect((section!.props as { w: number }).w).toBe(24 * 2 + 240 + 160 + 320);
  });

  const threeStickies = (arrow?: { label?: string }, to = "ref:b") =>
    build(
      [
        { kind: "section", title: "Loop", ref: "s" },
        { kind: "note", text: "one", parent: "ref:s", ref: "a" },
        { kind: "note", text: "two", parent: "ref:s", ref: "b" },
        { kind: "note", text: "three", parent: "ref:s" },
        ...(arrow
          ? [{ kind: "arrow" as const, from: "ref:a", to, ...arrow }]
          : []),
      ],
      board(shape("shape:a"))
    ).records.filter((r) => r.type === "sticky");

  it.each([
    ["no arrow", undefined, "ref:b", 32],
    ["a plain arrow", {}, "ref:b", 96],
    ["a labelled arrow", { label: "enables" }, "ref:b", 180],
    ["a very long label", { label: "x".repeat(100) }, "ref:b", 400],
    ["an arrow to a shape of the board", { label: "e" }, "shape:a", 32],
  ])("spaces a section's pieces for %s", (_case, arrow, to, gap) => {
    const [a, b, c] = threeStickies(arrow, to);
    expect((b!.x as number) - (a!.x as number)).toBe(240 + gap);
    expect((c!.y as number) - (a!.y as number)).toBe(160 + gap);
  });

  it("lays loose pieces side by side when an arrow joins them", () => {
    const [a, b] = build([
      { kind: "note", text: "one", ref: "a" },
      { kind: "note", text: "two", ref: "b" },
      { kind: "arrow", from: "ref:a", to: "ref:b", label: "enables" },
    ]).records.filter((r) => r.type === "sticky");
    expect([(b!.x as number) - (a!.x as number), b!.y]).toEqual([
      240 + 180,
      a!.y,
    ]);
  });

  it.each(["flow", "grid"] as const)(
    "keeps the arrow's gap in a %s layout",
    (layout) => {
      const [a, b] = build(
        [
          { kind: "note", text: "one", ref: "a" },
          { kind: "note", text: "two", ref: "b" },
          { kind: "arrow", from: "ref:a", to: "ref:b", label: "enables" },
        ],
        board(),
        { layout }
      ).records.filter((r) => r.type === "sticky");
      expect((b!.x as number) - (a!.x as number)).toBe(240 + 180);
    }
  );

  it("an empty section keeps its default size", () => {
    const [section] = build([{ kind: "section", title: "Empty" }]).records;
    expect(section!.props).toEqual({ w: 560, h: 360, name: "Empty" });
  });

  it("an arrow is tldraw 2.4.6's arrow and two binding records", () => {
    const built = column();
    const [, note, text] = built.records;
    const arrow = built.records.find(
      (r) => r.type === "arrow" && r.typeName === "shape"
    )!;
    expectTldrawShapeEnvelope(arrow);
    expect(propKeys(arrow)).toEqual(
      [
        "labelColor",
        "color",
        "fill",
        "dash",
        "size",
        "arrowheadStart",
        "arrowheadEnd",
        "font",
        "start",
        "end",
        "bend",
        "text",
        "labelPosition",
        "scale",
      ].sort()
    );
    // Both ends in one section: the arrow is in it too.
    expect(arrow.parentId).toBe(note!.parentId);
    const bindings = built.records.filter((r) => r.typeName === "binding");
    expect(bindings).toEqual(
      (["start", "end"] as const).map((terminal) => ({
        id: expect.stringContaining(PLACED_BINDING_ID_PREFIX),
        typeName: "binding",
        type: "arrow",
        fromId: arrow.id,
        toId: terminal === "start" ? note!.id : text!.id,
        props: {
          terminal,
          normalizedAnchor: { x: 0.5, y: 0.5 },
          isExact: false,
          isPrecise: false,
        },
        meta: {},
      }))
    );
    expect(built.shapeIds).toHaveLength(4);
    expect(built.shapeIds[3]).toBe(arrow.id);
  });

  it("an arrow binds a shape the board holds", () => {
    const built = build(
      [
        { kind: "note", text: "n", ref: "n" },
        { kind: "arrow", from: "shape:a", to: "ref:n" },
      ],
      board(shape("shape:a"))
    );
    expect(
      built.records.filter((r) => r.typeName === "binding").map((r) => r.toId)
    ).toEqual(["shape:a", built.shapeIds[0]]);
  });

  it("refuses an arrow to a shape neither the board nor the call holds", () => {
    for (const to of ["shape:nope", "ref:nope"]) {
      expect(() =>
        build([{ kind: "arrow", from: "shape:a", to }], board(shape("shape:a")))
      ).toThrow(expect.objectContaining({ reason: "shape_not_found" }));
    }
  });

  it("refuses an arrow whose two ends are the same shape", () => {
    expect(() =>
      build(
        [{ kind: "arrow", from: "shape:a", to: "shape:a" }],
        board(shape("shape:a"))
      )
    ).toThrow(expect.objectContaining({ reason: "bad_request" }));
  });

  it("refuses a parent that is no section of the call", () => {
    expect(() =>
      build([{ kind: "note", text: "n", parent: "ref:nope" }])
    ).toThrow(expect.objectContaining({ reason: "bad_request" }));
  });

  it("removing (rejecting) the section removes its children, arrow and bindings", () => {
    const built = column();
    const current = board(...built.records);
    const { ids } = shapeRemovalIds(current, [built.shapeIds[0]!]);
    expect(ids.sort()).toEqual(built.records.map((r) => r.id).sort());
  });

  it("removing an arrow alone removes its bindings", () => {
    const built = column();
    const { ids } = shapeRemovalIds(board(...built.records), [
      built.shapeIds[3]!,
    ]);
    expect(ids).toHaveLength(3);
  });

  it("a retried arrow replaces its bindings; a kept one is left alone", () => {
    const first = column();
    const current = board(...first.records);
    const retried = planBoardApply(current, { create: column().records });
    expect(retried.skipped).toEqual([]);
    expect(retried.created).toHaveLength(first.records.length);

    const arrowId = first.shapeIds[3]!;
    // The person kept the arrow and unbound its start.
    const kept = { ...current };
    kept[arrowId] = { ...(kept[arrowId] as BoardRecord), meta: {} };
    const start = first.records.find((r) => r.typeName === "binding")!.id;
    delete kept[start];
    const plan = planBoardApply(kept, { create: column().records });
    expect(plan.put.filter((r) => r.typeName === "binding")).toEqual([]);
    expect(plan.skipped).toContain(start);
  });

  it("a retried pending arrow drops a binding it was not written with", () => {
    const first = column();
    const arrowId = first.shapeIds[3]!;
    const current = board(...first.records, {
      id: "binding:person",
      typeName: "binding",
      type: "arrow",
      fromId: arrowId,
      toId: first.shapeIds[1],
      props: {},
      meta: {},
    });
    const plan = planBoardApply(current, { create: column().records });
    expect(plan.delete).toEqual(["binding:person"]);
  });

  it("skips a binding to a shape deleted between the read and the write", () => {
    const built = build(
      [{ kind: "arrow", from: "shape:a", to: "shape:b" }],
      board(shape("shape:a"), shape("shape:b"))
    );
    // shape:b was deleted on the live board after the API read it.
    const plan = planBoardApply(board(shape("shape:a")), {
      create: built.records,
    });
    const bindings = plan.put.filter((r) => r.typeName === "binding");
    expect(bindings.map((r) => r.toId)).toEqual(["shape:a"]);
    expect(plan.skipped).toHaveLength(1);
  });

  it("the four kinds make no cell", () => {
    expect(
      placementCellCount([
        { kind: "note" },
        { kind: "text" },
        { kind: "section" },
        { kind: "arrow" },
      ])
    ).toBe(0);
  });

  it("any kind names its section, one of the call or one on the board", () => {
    // Revert: `...structure` on the entity resource (zod drops `parent`).
    const entityId = "00000000-0000-4000-8000-000000000001";
    const parsed = PlaceOnBoardRequestSchema.parse({
      resources: [{ kind: "entity", entityId, parent: "shape:sec" }],
    });
    const recs = board(
      shape("shape:sec", { type: "frame", props: { w: 320, h: 200 } })
    );
    const [card] = build(
      parsed.resources as Parameters<typeof build>[0],
      recs
    ).records;
    expect(card).toMatchObject({ parentId: "shape:sec", x: 24, y: 24 });
    // A shape that is no section takes nothing in.
    expect(() =>
      build(
        [{ kind: "entity", entityId, parent: "shape:a" }],
        board(shape("shape:a"))
      )
    ).toThrow(expect.objectContaining({ reason: "bad_request" }));
  });

  it("refuses two main pieces", () => {
    // Revert: the "Mark at most one piece" refine.
    const note = (main: boolean) => ({ kind: "note", text: "n", main });
    const ok = (resources: unknown[]) =>
      PlaceOnBoardRequestSchema.safeParse({ resources }).success;
    expect(ok([note(true), note(false)])).toBe(true);
    expect(ok([note(true), note(true)])).toBe(false);
  });

  it("a note is as tall as its words need", () => {
    // Revert: `boardNoteHeight` in `sizeFor`.
    const [note] = build([{ kind: "note", text: "word ".repeat(80) }]).records;
    expect((note!.props as { h: number }).h).toBeGreaterThan(300);
  });

  it("the request schema takes the four kinds", () => {
    expect(
      PlaceOnBoardRequestSchema.safeParse({
        resources: [
          { kind: "section", title: "T", ref: "s" },
          { kind: "note", text: "n", color: "pink", parent: "ref:s" },
          { kind: "text", text: "t", color: "red", size: "l" },
          { kind: "arrow", from: "shape:a", to: "ref:s", label: "x" },
        ],
      }).success
    ).toBe(true);
    expect(
      PlaceOnBoardRequestSchema.safeParse({
        resources: [{ kind: "note", text: "n", color: "red" }],
      }).success
    ).toBe(false);
  });

  it("a conversation frame made by the door has no color prop", () => {
    const built = build([{ kind: "note", text: "n" }], board(), {
      frame: { key: "c", title: "T" },
    });
    expect(propKeys(built.records[0]!)).toEqual(["h", "name", "w"]);
  });
});

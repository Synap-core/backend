/**
 * Pod admin DELEGATES "which renderer draws this": every shared case
 * (`RENDERER_RESOLUTION_CASES`) runs through the adapter the hook calls
 * (`resolveForPodAdmin`) and gets its expected answer. Then this host's own
 * part: its fallback is the installed bundle's default, and only when that
 * cell is installed; a failed status read is FAILED (never "nothing to
 * draw"); a failed bindings read still resolves, marked `readFailed`.
 */
import { describe, expect, it, vi } from "vitest";
import {
  RENDERER_RESOLUTION_CASES,
  type RendererSubject,
} from "@synap-core/types/renderer-resolution";

vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import {
  bundleFallback,
  couldDrawHere,
  effectiveRenderersInput,
  framePackOf,
  objectRendererState,
  packOfCell,
  readRenderersStatus,
  readsBindings,
  readsEffective,
  resolveForPodAdmin,
  type RenderersStatus,
} from "./use-object-renderer";

describe("pod admin runs every shared resolution case through its adapter", () => {
  it("has cases to run (non-vacuity)", () => {
    expect(RENDERER_RESOLUTION_CASES.length).toBeGreaterThan(5);
  });
  for (const c of RENDERER_RESOLUTION_CASES) {
    it(c.name, () => {
      expect(resolveForPodAdmin(c.input)).toEqual(c.expected);
    });
  }
});

const BOARD = "cell:synap-renderers:board";
const CARD = "cell:synap-renderers:entity-card";
const ENTITY = "11111111-1111-4111-8111-111111111111";
const VIEW = "22222222-2222-4222-8222-222222222222";

const WIRE = {
  bundle: {
    slug: "synap-renderers",
    version: "1.0.0",
    setSha256: "abc",
    reactVersion: "19.2.3",
  },
  // By the bundle's cell KEY: the cell is `cell:<slug>:<key>`.
  defaults: {
    "entity-card": "entity-card",
    views: { board: "board", kanban: "board" },
  },
  installed: [
    {
      key: BOARD,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["board", "kanban"],
    },
    { key: CARD, runtime: "frame", contentKind: "entity-card", viewTypes: [] },
  ],
};

const board: RendererSubject = {
  kind: "view",
  viewId: VIEW,
  viewType: "board",
};
const card: RendererSubject = {
  kind: "entity",
  slot: "entity-card",
  entityId: ENTITY,
  profileSlug: "deal",
};
const ok = (data: unknown) => ({ isLoading: false, error: null, data });

describe("bundleFallback — the host's fallback is the bundle's installed default", () => {
  const status = readRenderersStatus(WIRE)!;

  it("a view type the bundle draws → its cell", () => {
    expect(bundleFallback(status, board)).toEqual({
      kind: "cell",
      cellKey: BOARD,
      props: {},
    });
  });

  it("an entity slot → the slot's default", () => {
    expect(bundleFallback(status, card)).toEqual({
      kind: "cell",
      cellKey: CARD,
      props: {},
    });
  });

  it("a default whose cell is not installed → nothing", () => {
    const partial: RenderersStatus = {
      ...status,
      installed: status.installed.filter((c) => c.key !== BOARD),
    };
    expect(bundleFallback(partial, board)).toBeNull();
  });

  it("no pack → nothing, whatever the defaults say", () => {
    expect(
      bundleFallback({ ...status, bundle: null, packs: [] }, board)
    ).toBeNull();
  });

  it("a view type with no default → nothing", () => {
    expect(
      bundleFallback(status, {
        ...board,
        viewType: "calendar",
      } as RendererSubject)
    ).toBeNull();
  });
});

describe("objectRendererState — the reads, end to end", () => {
  it("a board view with nothing bound is drawn by the bundle's board", () => {
    const state = objectRendererState({ subject: board, status: ok(WIRE) });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: {
        kind: "cell",
        ref: { cellKey: BOARD },
        via: "host-fallback",
        readFailed: false,
      },
    });
  });

  it("no bundle installed → nothing to draw (the page keeps its card)", () => {
    const state = objectRendererState({
      subject: board,
      status: ok({ bundle: null, defaults: {}, installed: [] }),
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "none", readFailed: false },
    });
  });

  it("a failed status read is FAILED, never 'nothing to draw'", () => {
    const retry = () => {};
    expect(
      objectRendererState({
        subject: board,
        status: { isLoading: false, error: new Error("x"), data: undefined },
        retry,
      })
    ).toEqual({ state: "failed", failure: { step: "resolve" }, retry });
  });

  it("a status answer that is not a status is failed too", () => {
    expect(
      objectRendererState({ subject: board, status: ok({ nope: true }) }).state
    ).toBe("failed");
  });

  it("a failed status read carries its cause: step, code and HTTP status", () => {
    const state = objectRendererState({
      subject: board,
      status: {
        isLoading: false,
        error: { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } },
        data: undefined,
      },
    });
    expect(state).toEqual({
      state: "failed",
      failure: {
        step: "resolve",
        code: "INTERNAL_SERVER_ERROR",
        httpStatus: 500,
      },
    });
    expect(
      objectRendererState({ subject: board, status: ok({ nope: true }) })
    ).toEqual({
      state: "failed",
      failure: { step: "resolve", unusable: true },
    });
  });

  it("loading while either read is in flight", () => {
    expect(
      objectRendererState({
        subject: board,
        status: { isLoading: true, error: null, data: undefined },
      }).state
    ).toBe("loading");
    expect(
      objectRendererState({
        subject: card,
        status: ok(WIRE),
        effective: { isLoading: true, error: null, data: undefined },
      }).state
    ).toBe("loading");
  });

  it("no frame cell that could draw it: resolved to nothing at once, the bindings never awaited", () => {
    const none = ok({ bundle: null, defaults: {}, installed: [] });
    const inFlight = { isLoading: true, error: null, data: undefined };
    expect(
      objectRendererState({ subject: card, status: none, effective: inFlight })
    ).toMatchObject({
      state: "resolved",
      resolution: { kind: "none", readFailed: false },
    });
    // A view type no installed cell declares, on a pod that has a bundle.
    expect(
      objectRendererState({
        subject: { ...board, viewType: "calendar" },
        status: ok(WIRE),
      })
    ).toMatchObject({ state: "resolved", resolution: { kind: "none" } });
  });

  it("couldDrawHere: any installed cell for a record; a declaring or default frame cell for a view", () => {
    const status = readRenderersStatus(WIRE)!;
    expect(couldDrawHere(status, card)).toBe(true);
    expect(couldDrawHere(status, board)).toBe(true);
    expect(couldDrawHere(status, { ...board, viewType: "calendar" })).toBe(
      false
    );
    const directOnly = readRenderersStatus({
      bundle: null,
      defaults: {},
      installed: [
        { key: "x", runtime: "direct", contentKind: null, viewTypes: [] },
      ],
    })!;
    // An HTML card (stored `iframe`, listed `direct`) runs in the page
    // frame with no bundle: a record may be drawn by it (founder dogfood,
    // 7 Dec 2026); a view is bound only to a frame cell.
    expect(couldDrawHere(directOnly, card)).toBe(true);
    expect(couldDrawHere(directOnly, board)).toBe(false);
  });

  it("readsBindings: a record's page is always read (its look may be an attached page); its card only when a cell could draw it", () => {
    const none = readRenderersStatus({
      bundle: null,
      defaults: {},
      installed: [],
    })!;
    const page: RendererSubject = { ...card, slot: "entity-detail" };
    expect(readsBindings(none, page)).toBe(true);
    expect(readsBindings(none, card)).toBe(false);
    expect(readsBindings(none, board)).toBe(false);
    expect(readsBindings(readRenderersStatus(WIRE)!, card)).toBe(true);
    // End to end: no bundle, the record's own look is a page → it opens on it.
    const state = objectRendererState({
      subject: page,
      status: ok({ bundle: null, defaults: {}, installed: [] }),
      effective: ok({
        attached: {
          "entity-detail": {
            surface: { type: "document", id: VIEW },
            body: "html",
          },
          "entity-card": null,
        },
      }),
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "surface", surface: { id: VIEW }, body: "html" },
    });
  });

  it("a failed bindings read still resolves, and says it read only part", () => {
    const state = objectRendererState({
      subject: card,
      status: ok(WIRE),
      effective: { isLoading: false, error: new Error("x"), data: undefined },
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: { kind: "cell", ref: { cellKey: CARD }, readFailed: true },
    });
  });

  it("a kind's own binding beats the bundle's default", () => {
    const state = objectRendererState({
      subject: card,
      status: ok({
        ...WIRE,
        installed: [
          ...WIRE.installed,
          {
            key: "cell:acme:deal-card",
            runtime: "frame",
            contentKind: "entity-card",
            viewTypes: [],
          },
        ],
      }),
      effective: ok({
        "entity-card": {
          kind: "cell",
          cellKey: "cell:acme:deal-card",
          props: {},
        },
        sources: { "entity-card": "profile" },
      }),
    });
    expect(state).toMatchObject({
      state: "resolved",
      resolution: {
        kind: "cell",
        ref: { cellKey: "cell:acme:deal-card" },
        via: "binding",
      },
    });
  });
});

describe("a document: the bundle's document cell, for text only", () => {
  const DOC_CELL = "cell:synap-renderers:document";
  const withDocument = readRenderersStatus({
    ...WIRE,
    defaults: { ...WIRE.defaults, document: "document" },
    installed: [
      ...WIRE.installed,
      {
        key: DOC_CELL,
        runtime: "frame",
        contentKind: "document",
        viewTypes: [],
      },
    ],
  })!;
  const docOf = (documentType: string): RendererSubject => ({
    kind: "document",
    documentId: ENTITY,
    documentType,
  });

  it("reads the bundle's `defaults.document`", () => {
    expect(withDocument.defaults.document).toBe("document");
  });

  it("a markdown or text document → the document cell", () => {
    for (const type of ["markdown", "text"]) {
      expect(bundleFallback(withDocument, docOf(type))).toEqual({
        kind: "cell",
        cellKey: DOC_CELL,
        props: {},
      });
      expect(couldDrawHere(withDocument, docOf(type))).toBe(true);
    }
  });

  it("an html page, a pdf or a Word file keeps its own reader", () => {
    for (const type of ["html", "pdf", "docx"]) {
      expect(bundleFallback(withDocument, docOf(type))).toBeNull();
      expect(couldDrawHere(withDocument, docOf(type))).toBe(false);
    }
  });

  it("a bundle without the document cell (an older one) draws nothing", () => {
    const older = readRenderersStatus(WIRE)!;
    expect(couldDrawHere(older, docOf("markdown"))).toBe(false);
    expect(
      objectRendererState({ subject: docOf("markdown"), status: ok(WIRE) })
    ).toMatchObject({
      state: "resolved",
      resolution: { kind: "none", readFailed: false },
    });
  });

  describe("its own look (Look picker slice 3): the cell attached in its detail slot", () => {
    const REPORT = "cell:acme:report";
    const wire = {
      ...WIRE,
      defaults: { ...WIRE.defaults, document: "document" },
      installed: [
        ...WIRE.installed,
        {
          key: DOC_CELL,
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
        {
          key: REPORT,
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
      ],
    };
    const looks = (cellKey: string | null) =>
      ok({
        attached: {
          "entity-detail": cellKey
            ? {
                surface: { type: "cell_instance", id: VIEW },
                body: "cell",
                cellKey,
                props: {},
              }
            : null,
          "entity-card": null,
        },
      });

    it("reads the look by the document's own id, under subject kind `document`", () => {
      expect(
        effectiveRenderersInput(docOf("markdown"), { workspaceId: "w1" })
      ).toEqual({
        target: { kind: "document", id: ENTITY },
        contentKind: "entity-detail",
        workspaceId: "w1",
      });
      expect(readsEffective(docOf("markdown"))).toBe(true);
      expect(readsBindings(readRenderersStatus(wire)!, docOf("pdf"))).toBe(
        true
      );
    });

    it("an attached, installed look draws the document", () => {
      expect(
        objectRendererState({
          subject: docOf("markdown"),
          status: ok(wire),
          effective: looks(REPORT),
        })
      ).toMatchObject({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { cellKey: REPORT },
          via: "attached-surface",
        },
      });
    });

    it("never waits on its look: the editor draws while the look is read, the look then takes its place", () => {
      const pending = objectRendererState({
        subject: docOf("markdown"),
        status: ok(wire),
        effective: { isLoading: true, error: null, data: undefined },
      });
      expect(pending).toMatchObject({
        state: "resolved",
        resolution: { kind: "cell", ref: { cellKey: DOC_CELL } },
      });
      expect(
        objectRendererState({
          subject: docOf("markdown"),
          status: ok(wire),
          effective: looks(REPORT),
        })
      ).toMatchObject({
        state: "resolved",
        resolution: { kind: "cell", ref: { cellKey: REPORT } },
      });
    });

    it("no look attached: the editor, exactly as before", () => {
      expect(
        objectRendererState({
          subject: docOf("markdown"),
          status: ok(wire),
          effective: looks(null),
        })
      ).toMatchObject({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { cellKey: DOC_CELL },
          via: "host-fallback",
          readFailed: false,
        },
      });
    });

    it("a look whose cell is no longer installed falls back to the editor (Read), never a failure", () => {
      const uninstalled = {
        ...wire,
        installed: wire.installed.filter((c) => c.key !== REPORT),
      };
      expect(
        objectRendererState({
          subject: docOf("markdown"),
          status: ok(uninstalled),
          effective: looks(REPORT),
        })
      ).toMatchObject({
        state: "resolved",
        resolution: {
          kind: "cell",
          ref: { cellKey: DOC_CELL },
          via: "host-fallback",
          readFailed: false,
        },
      });
    });
  });

  it("resolves through the one resolution to the host fallback", () => {
    const wire = {
      ...WIRE,
      defaults: { ...WIRE.defaults, document: "document" },
      installed: [
        ...WIRE.installed,
        {
          key: DOC_CELL,
          runtime: "frame",
          contentKind: "document",
          viewTypes: [],
        },
      ],
    };
    expect(
      objectRendererState({ subject: docOf("markdown"), status: ok(wire) })
    ).toMatchObject({
      state: "resolved",
      resolution: {
        kind: "cell",
        ref: { kind: "cell", cellKey: DOC_CELL, props: {} },
        via: "host-fallback",
      },
    });
  });
});

describe("several packs (decision d69849d3): the pack chosen for the type, then the default", () => {
  const GRID = "cell:acme-pack:grid";
  const TABLE_VIEW: RendererSubject = {
    kind: "view",
    viewId: VIEW,
    viewType: "table",
  };
  const PACKS_WIRE = {
    ...WIRE,
    defaults: {
      ...WIRE.defaults,
      views: { ...WIRE.defaults.views, table: "board" },
    },
    installed: [
      ...WIRE.installed,
      {
        key: GRID,
        runtime: "frame",
        contentKind: "collection",
        viewTypes: ["table"],
      },
    ],
    packs: [
      {
        slug: "synap-renderers",
        version: "1.0.0",
        versionInstalledAt: "2026-12-11T09:30:00.000Z",
        setSha256: "abc",
        source: "synap",
        defaults: {
          ...WIRE.defaults,
          views: { ...WIRE.defaults.views, table: "board" },
        },
        cells: [BOARD, CARD],
      },
      {
        slug: "acme-pack",
        version: "2.0.0",
        setSha256: "def",
        source: "synap",
        defaults: { views: { table: "grid" } },
        cells: [GRID],
      },
    ],
    choices: {
      default: "synap-renderers",
      types: { "views.table": "acme-pack" },
    },
  };

  it("reads the packs and the choices", () => {
    const status = readRenderersStatus(PACKS_WIRE)!;
    expect(status.packs.map((p) => p.slug)).toEqual([
      "synap-renderers",
      "acme-pack",
    ]);
    expect(status.choices).toEqual({
      default: "synap-renderers",
      types: { "views.table": "acme-pack" },
    });
  });

  it("reads when each pack's version was installed; a pack that does not say reads null", () => {
    const status = readRenderersStatus(PACKS_WIRE)!;
    expect(status.packs.map((p) => p.versionInstalledAt)).toEqual([
      "2026-12-11T09:30:00.000Z",
      null,
    ]);
  });

  it("a pod that predates packs reads its bundle as the only pack", () => {
    const status = readRenderersStatus(WIRE)!;
    expect(status.packs.map((p) => [p.slug, p.cells])).toEqual([
      ["synap-renderers", [BOARD, CARD]],
    ]);
    expect(status.choices).toEqual({ default: null, types: {} });
  });

  it("a type chosen for a pack is drawn by it; any other type by the default pack", () => {
    const status = readRenderersStatus(PACKS_WIRE)!;
    expect(bundleFallback(status, TABLE_VIEW)).toEqual(cellRef(GRID));
    expect(bundleFallback(status, board)).toEqual(cellRef(BOARD));
    expect(bundleFallback(status, card)).toEqual(cellRef(CARD));
  });

  it("two packs and no default chosen: an unchosen type is drawn by the oldest install, the pack marked Default", () => {
    const status = readRenderersStatus({
      ...PACKS_WIRE,
      choices: { default: null, types: { "views.table": "acme-pack" } },
    })!;
    expect(bundleFallback(status, TABLE_VIEW)).toEqual(cellRef(GRID));
    expect(bundleFallback(status, board)).toEqual(cellRef(BOARD));
  });

  it("framePackOf names only a pack other than the default", () => {
    const status = readRenderersStatus(PACKS_WIRE)!;
    expect(framePackOf(status, GRID)).toBe("acme-pack");
    expect(framePackOf(status, BOARD)).toBeUndefined();
    expect(framePackOf(status, "cell:mine:deal-page")).toBeUndefined();
  });

  it("packOfCell names the pack that owns a cell, nothing for any other cell", () => {
    const status = readRenderersStatus(PACKS_WIRE)!;
    expect(packOfCell(status, GRID)).toBe("acme-pack");
    expect(packOfCell(status, BOARD)).toBe("synap-renderers");
    expect(packOfCell(status, "cell:mine:deal-page")).toBeUndefined();
    expect(packOfCell(null, GRID)).toBeUndefined();
  });
});

function cellRef(cellKey: string) {
  return { kind: "cell", cellKey, props: {} };
}

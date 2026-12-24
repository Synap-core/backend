/**
 * An entity whose page slot is drawn by a cell that IS its page (frame
 * contract 37; founder, 16 Dec 2026: "the new renderer type should be used
 * also when rendering entities with a renderer"): `EntityView` places it with
 * `frame.page`, no object page around it; a cell that declares anything else,
 * the basic look, and a renderer still being chosen keep the record's object
 * page. Driven through the REAL `EntityView`; the reads are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

const ID = "11111111-1111-4111-8111-111111111111";
const CELL_KEY = "cell:acme:record-page";

const h = vi.hoisted(() => ({
  renderer: { state: "loading" } as
    | { state: "loading" }
    | { state: "resolved"; status: unknown; resolution: unknown },
  drawn: { cellKey: null as string | null, applied: null as unknown },
  presentation: "content" as string,
  asked: [] as string[],
}));

vi.mock("./entity-body", async (importOriginal) => {
  const real = await importOriginal<typeof import("./entity-body")>();
  return {
    ...real,
    useEntityRead: () => ({
      query: { isLoading: false, error: null, refetch() {} },
      data: {
        entity: {
          id: "11111111-1111-4111-8111-111111111111",
          title: "Acme deal",
          profileSlug: "deal",
          workspaceId: "ws-1",
          properties: {},
        },
        profile: { slug: "deal", displayName: "Deal" },
        effectiveProperties: [],
      },
      next: null,
    }),
    entityHeaderStatus: () => null,
    EntityBody: () => <p>ENTITY-BODY</p>,
  };
});

vi.mock("../../_lib/object/proposed/proposed-changes", () => ({
  useProposedChanges: () => ({ open: null }),
  ProposedChangesDoor: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("../../_lib/object/content/renderer-pick", () => ({
  useDrawnRenderer: () => ({ state: h.renderer, drawn: h.drawn }),
}));

vi.mock("../../_lib/object/content/use-object-renderer", () => ({
  framePackOf: () => undefined,
}));

vi.mock("../../_lib/object/content/page-cell-read", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../_lib/object/content/page-cell-read")
    >();
  return {
    ...real,
    WithCellPresentation: (props: {
      cellKey: string;
      children: (read: unknown) => ReactNode;
    }) => {
      h.asked.push(props.cellKey);
      return (
        <>{props.children({ state: "ready", presentation: h.presentation })}</>
      );
    },
  };
});

vi.mock("../../_lib/object/content/rendered-object", () => ({
  BasicLookDoor: () => <button type="button">BASIC</button>,
  CellByKey: (props: {
    cellKey: string;
    identity: { entityId?: string };
    page?: { placement: string; hostInset: { start: number; end: number } };
  }) => (
    <p>
      CELL {props.cellKey} of {props.identity.entityId} PLACED{" "}
      {props.page?.placement} {props.page?.hostInset.start}/
      {props.page?.hostInset.end}
    </p>
  ),
}));

vi.mock("../../_lib/object/content/renderer-switch", () => ({
  RendererSwitch: () => null,
}));
vi.mock("../../_lib/object/history/history-line", () => ({
  HistoryLine: () => null,
}));

import { EntityView } from "./entity-view";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";

const FRAME: ObjectFrame = {
  loading: () => <p>FRAME-LOADING</p>,
  failure: () => <p>FRAME-FAILURE</p>,
  object: (props) => (
    <section>
      FRAME-OBJECT {props.header.title}
      {props.children}
    </section>
  ),
  page: (page) => (
    <main>
      FRAME-PAGE {page.kind} {page.id} {page.title}
      {page.cell({ placement: "page", hostInset: { start: 48, end: 84 } })}
    </main>
  ),
};

const draw = (frame: ObjectFrame = FRAME) =>
  renderToStaticMarkup(<EntityView id={ID} frame={frame} />);

const resolved = () => {
  h.renderer = {
    state: "resolved",
    status: { bundle: null, installed: [] },
    resolution: { kind: "cell", readFailed: false },
  };
  h.drawn = { cellKey: CELL_KEY, applied: null };
};

beforeEach(() => {
  h.renderer = { state: "loading" };
  h.drawn = { cellKey: null, applied: null };
  h.presentation = "content";
  h.asked.length = 0;
});

describe("an entity drawn by a cell that IS its page", () => {
  it("is placed by frame.page: no object page, the cell told its place", () => {
    resolved();
    h.presentation = "page";
    const html = draw();
    expect(h.asked).toEqual([CELL_KEY]);
    expect(html).toContain(`FRAME-PAGE entity ${ID} Acme deal`);
    expect(html).not.toContain("FRAME-OBJECT");
    expect(html).not.toContain("ENTITY-BODY");
    expect(html).toContain(`CELL ${CELL_KEY} of ${ID} PLACED page 48/84`);
  });

  it("a detail cell that declares content keeps the record's object page", () => {
    resolved();
    h.presentation = "content";
    const html = draw();
    expect(html).toContain("FRAME-OBJECT Acme deal");
    expect(html).toContain("ENTITY-BODY");
    expect(html).not.toContain("FRAME-PAGE");
  });

  it("while the renderer is chosen, the record draws as always (its own content is complete)", () => {
    h.presentation = "page";
    const html = draw();
    expect(html).toContain("FRAME-OBJECT Acme deal");
    expect(h.asked).toEqual([]);
  });

  it("the person's basic look keeps the record's object page", () => {
    resolved();
    h.drawn = { cellKey: CELL_KEY, applied: { kind: "basic" } };
    h.presentation = "page";
    const html = draw();
    expect(html).toContain("FRAME-OBJECT Acme deal");
    expect(h.asked).toEqual([]);
  });

  it("a frame with no page member never asks which cell draws it", () => {
    resolved();
    h.presentation = "page";
    const html = draw({
      loading: FRAME.loading,
      failure: FRAME.failure,
      object: FRAME.object,
    });
    expect(html).toContain("FRAME-OBJECT Acme deal");
    expect(h.asked).toEqual([]);
  });
});

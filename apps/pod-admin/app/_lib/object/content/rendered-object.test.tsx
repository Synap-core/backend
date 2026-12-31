/**
 * Every state of an object drawn by a renderer, each its own drawing:
 * loading (a skeleton for a view; a record's OWN content, never a skeleton),
 * failed (an error with Try again, never the empty card), not installed (the
 * page's own card, told so), refused (a cell that needs what the bundle
 * lacks), a partial read (`readFailed`: one quiet line), and the cell itself
 * running in the frame. A pod with no frame cell that could draw the object
 * draws exactly the page's own content, at once. Driven through the real
 * hook, resolution and frame against a fake tRPC.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CELL_FRAME_REVIEW_SANDBOX,
  CELL_FRAME_SANDBOX,
  CELL_MODULE_FRAME_SANDBOX,
  hostShowsMapSelection,
  proposedDocumentCreate,
} from "@synap-core/types/cell-bridge";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import type { RendererSubject } from "@synap-core/types/renderer-resolution";

type Read = { isLoading?: boolean; error?: unknown; data?: unknown };
const { reads, query } = vi.hoisted(() => {
  const reads: {
    status: Read;
    effective: Read;
    cell: Read;
    modules: Read;
    asked: string[];
    /** Each input `renderers.hostModuleManifest` was asked with. */
    manifestInputs: unknown[];
  } = {
    status: {},
    effective: {},
    cell: {},
    modules: {},
    asked: [],
    manifestInputs: [],
  };
  const query = (pick: () => Read, name?: string, sink?: unknown[]) => ({
    useQuery: (input: unknown) => {
      if (name) reads.asked.push(`${name}:${JSON.stringify(input)}`);
      sink?.push(input);
      return {
        isLoading: false,
        error: null,
        data: undefined,
        refetch: () => {},
        ...pick(),
      };
    },
  });
  return { reads, query };
});

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    // The frame's context (contract v3): none to wear here.
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    renderers: {
      status: query(() => reads.status),
      hostModuleManifest: query(
        () => reads.modules,
        undefined,
        reads.manifestInputs
      ),
    },
    profiles: { getEffectiveRenderers: query(() => reads.effective) },
    widgetDefinitions: {
      get: query(() => reads.cell, "cell"),
      // No cell here waits for a website (`cell-sites.dom.test.tsx` does).
      sites: {
        useQuery: () => ({ isLoading: false, isError: false, data: null }),
      },
      setSites: { useMutation: () => ({}) },
    },
  },
}));

import {
  CellByKey,
  ModuleCell,
  cellPageInit,
  RenderedObject,
  RendererNotice,
  frameAnchorIdentity,
  type AttachedLookToDraw,
  type FallbackContext,
} from "./rendered-object";
import { forgetHostModules } from "./use-host-modules";
import { FIT_FRAME_INITIAL_HEIGHT, rememberFitHeight } from "./fit-height";
import { installHostModulesForTest } from "./host-modules-fixture";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const iframes = (m: string) => m.match(/<iframe\b[^>]*>/gi) ?? [];

const BOARD = "cell:synap-renderers:board";
const VIEW = "22222222-2222-4222-8222-222222222222";
const STATUS = {
  bundle: {
    slug: "synap-renderers",
    version: "1",
    setSha256: "s1",
    reactVersion: "19.2.3",
  },
  defaults: { views: { board: "board" } },
  installed: [
    {
      key: BOARD,
      runtime: "frame",
      contentKind: "collection",
      viewTypes: ["board"],
    },
  ],
};
/** The bundle's host modules, read through its manifest (decision a2e3315c). */
const MODULES = {
  react: "r",
  reactDom: "rd",
  reactDomClient: "rdc",
  jsxRuntime: "jsx",
  tokensCss: ":root{}",
};
const CELL = {
  typeKey: BOARD,
  rendererType: "frame",
  rendererSource: "export default function Board() { return null; }",
  workspaceId: "ws-1",
};
const board: RendererSubject = {
  kind: "view",
  viewId: VIEW,
  viewType: "board",
};
const FALLBACK = <p>IDENTITY-CARD</p>;
const told = ({ notInstalled }: FallbackContext) => (
  <p>IDENTITY-CARD{notInstalled ? " NOT-INSTALLED" : ""}</p>
);

function draw(subject = board) {
  return html(
    <RenderedObject
      subject={subject}
      workspaceId="ws-1"
      title="Pipeline"
      fill
      fallback={told}
    />
  );
}

const ENTITY = "11111111-1111-4111-8111-111111111111";
const detail: RendererSubject = {
  kind: "entity",
  slot: "entity-detail",
  entityId: ENTITY,
  profileSlug: "deal",
};
const drawRecord = (subject: RendererSubject = detail) =>
  html(
    <RenderedObject
      subject={subject}
      workspaceId="ws-1"
      title="Acme"
      fallback={FALLBACK}
    />
  );

beforeEach(async () => {
  forgetHostModules();
  reads.status = { data: STATUS };
  reads.effective = {};
  reads.cell = { data: CELL };
  reads.modules = { data: await installHostModulesForTest(MODULES) };
  reads.asked = [];
  // Emptied in place: the fake tRPC holds this very array.
  reads.manifestInputs.length = 0;
});

describe("RenderedObject — each state", () => {
  it("draws the resolved cell in the module frame", () => {
    const out = draw();
    const frames = iframes(out);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toContain(`sandbox="${CELL_MODULE_FRAME_SANDBOX}"`);
    expect(out).not.toContain("IDENTITY-CARD");
  });

  it("loading is a skeleton in the frame's shape, not the card", () => {
    reads.status = { isLoading: true };
    const out = draw();
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Drawing this view…");
    expect(out).not.toContain("IDENTITY-CARD");
    expect(iframes(out)).toHaveLength(0);
  });

  it("a failed status read is an error with Try again (and the page's door), never empty", () => {
    reads.status = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    const out = draw();
    expect(out).toContain("Couldn’t draw this view");
    expect(out).toContain("Try again");
    expect(out).toContain("IDENTITY-CARD");
    expect(iframes(out)).toHaveLength(0);
  });

  it("not installed: the page's card, told so (never a pill above it)", () => {
    reads.status = { data: { bundle: null, defaults: {}, installed: [] } };
    const out = draw();
    expect(out).toContain("IDENTITY-CARD NOT-INSTALLED");
    expect(out).not.toContain("Not drawn");
    expect(iframes(out)).toHaveLength(0);
    // Not asked for a source it could never run.
    expect(reads.asked).toEqual([]);
  });

  it("a binding to a cell this pod cannot run as a frame keeps the card, unread", () => {
    // The kind's binding names the desktop's own task detail: resolved, but
    // not one of this pod's frame cells.
    reads.effective = {
      data: {
        "entity-detail": {
          kind: "cell",
          cellKey: "entity-detail-task",
          props: {},
        },
        sources: { "entity-detail": "profile" },
      },
    };
    const out = draw({
      kind: "entity",
      slot: "entity-detail",
      entityId: ENTITY,
      profileSlug: "task",
    });
    expect(out).toContain("IDENTITY-CARD");
    expect(iframes(out)).toHaveLength(0);
    expect(reads.asked).toEqual([]);
  });

  it("a cell whose source read failed is an error first, the card (its door) under it", () => {
    reads.cell = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    const out = draw();
    expect(out).toContain("Couldn’t draw this view");
    expect(out).toContain("Try again");
    expect(out.indexOf("Couldn’t draw this view")).toBeLessThan(
      out.indexOf("IDENTITY-CARD")
    );
  });

  it("the bundle's modules failing to read is an error with Try again", () => {
    reads.modules = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    const out = draw();
    expect(out).toContain("Couldn’t draw this view");
    expect(out).toContain("Try again");
    expect(iframes(out)).toHaveLength(0);
  });

  it("a partial read (the bindings failed) is one quiet line, never an error row", () => {
    reads.effective = { error: { data: { code: "INTERNAL_SERVER_ERROR" } } };
    const out = drawRecord({ ...detail, slot: "entity-card" });
    expect(out).toContain(
      "Showing the default: couldn’t read this kind’s choice."
    );
    expect(out).not.toContain("Couldn’t draw");
    expect(out).not.toContain("Try again");
    expect(out).toContain("IDENTITY-CARD");
  });
});

describe("a failed draw names its step and its cause (finding 43a76bdd)", () => {
  const busy = { data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 } };
  /** What sits behind "Details", and only there. */
  const details = (out: string) => out.slice(out.indexOf(">Details<"));

  it("the renderer choice could not be read: that step, its code and status", () => {
    reads.status = { error: busy };
    const out = draw();
    expect(out).toContain("Couldn’t draw this view");
    expect(out).toContain("Couldn’t read which renderer draws this.");
    expect(details(out)).toContain("INTERNAL_SERVER_ERROR");
    expect(details(out)).toContain(">500<");
  });

  it("a status answer that is not a status says the answer was unusable", () => {
    reads.status = { data: { nope: true } };
    const out = draw();
    expect(out).toContain("Couldn’t read which renderer draws this.");
    expect(details(out)).toContain(
      "The pod answered, but not in a shape this page can use."
    );
  });

  it("the cell's code could not be read: that step, its code and status", () => {
    reads.cell = { error: busy };
    const out = draw();
    expect(out).toContain("Couldn’t load this renderer’s code.");
    expect(details(out)).toContain("INTERNAL_SERVER_ERROR");
    expect(details(out)).toContain(">500<");
  });

  it("the shared parts could not be read: that step, with the card under it", () => {
    reads.modules = {
      error: { data: { code: "SERVICE_UNAVAILABLE", httpStatus: 503 } },
    };
    const out = draw();
    expect(out).toContain("Couldn’t load the renderer’s shared parts.");
    expect(details(out)).toContain("SERVICE_UNAVAILABLE");
    expect(details(out)).toContain(">503<");
    expect(out).toContain("Try again");
    expect(out.indexOf("Couldn’t draw this view")).toBeLessThan(
      out.indexOf("IDENTITY-CARD")
    );
  });

  it("shared parts that are not a usable set say so", () => {
    reads.modules = { data: { notModified: false, setSha256: "s1" } };
    const out = draw();
    expect(out).toContain("Couldn’t load the renderer’s shared parts.");
    expect(details(out)).toContain(
      "The pod answered, but not in a shape this page can use."
    );
  });

  it("the headline stays one plain line: no code before Details", () => {
    reads.cell = { error: busy };
    const out = draw();
    const before = out.slice(0, out.indexOf(">Details<"));
    expect(before).not.toContain("INTERNAL_SERVER_ERROR");
    expect(before).not.toContain("500");
  });

  it("the step's words follow the locale", () => {
    setAmbientCatalogLocale("fr");
    try {
      reads.cell = { error: busy };
      const out = draw();
      expect(out).toContain(
        "Impossible de charger le code de ce moteur d’affichage."
      );
      expect(out).toContain(">Détails<");
      expect(out).not.toContain("Couldn’t load this renderer’s code.");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});

describe("a record's slot never waits on a renderer that cannot come", () => {
  it("no frame cell on this pod: exactly the page's own content, at once", () => {
    reads.status = { data: { bundle: null, defaults: {}, installed: [] } };
    // The bindings read would still be in flight: nothing waits on it.
    reads.effective = { isLoading: true };
    for (const slot of ["entity-detail", "entity-card"] as const) {
      expect(drawRecord({ ...detail, slot })).toBe("<p>IDENTITY-CARD</p>");
    }
  });

  it("while the reads load, a record draws its own content, never a skeleton", () => {
    reads.status = { isLoading: true };
    expect(drawRecord()).toBe("<p>IDENTITY-CARD</p>");
    reads.status = { data: STATUS };
    reads.effective = { isLoading: true };
    expect(drawRecord()).toBe("<p>IDENTITY-CARD</p>");
  });

  it("a view type no installed cell declares is its card at once", () => {
    const out = draw({ kind: "view", viewId: VIEW, viewType: "calendar" });
    expect(out).toBe("<p>IDENTITY-CARD</p>");
  });

  it("a cell that resolves starts hidden under the record's own content", () => {
    reads.effective = {
      data: {
        "entity-detail": { kind: "cell", cellKey: BOARD, props: {} },
        sources: { "entity-detail": "profile" },
      },
    };
    const out = drawRecord();
    expect(out).toContain("IDENTITY-CARD");
    expect(out).not.toContain('aria-busy="true"');
    const frames = iframes(out);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toContain('aria-hidden="true"');
  });
});

describe("a kind's HTML card on a record (founder dogfood, 7 Dec 2026)", () => {
  // The pod's own answer on build 74eafc2b: Company's card is bound to the
  // HTML cell `generated:company-card`, stored `iframe` (runtime `direct`),
  // written for the widget host and declaring no reads.
  const HTML_CARD = "generated:company-card";
  const CARD_PAGE = `<!DOCTYPE html><html><body><div id="root">Loading…</div><script>
SynapWidget.onInit(async function (init) {
  var res = await SynapWidget.query('entities.get', { id: init.context.entityId });
  document.getElementById('root').textContent = res.title;
});</script></body></html>`;
  const company: RendererSubject = {
    kind: "entity",
    slot: "entity-card",
    entityId: ENTITY,
    profileSlug: "company",
  };
  const unescape = (s: string) =>
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&amp;/g, "&");
  const srcdoc = (frame: string) =>
    unescape(/\ssrcdoc="([^"]*)"/i.exec(frame)?.[1] ?? "");

  beforeEach(() => {
    reads.status = {
      data: {
        ...STATUS,
        installed: [
          ...STATUS.installed,
          {
            key: HTML_CARD,
            runtime: "direct",
            contentKind: "entity-card",
            viewTypes: [],
          },
        ],
      },
    };
    reads.effective = {
      data: {
        "entity-card": { kind: "cell", cellKey: HTML_CARD },
        sources: { "entity-card": "pod" },
      },
    };
    reads.cell = {
      data: {
        typeKey: HTML_CARD,
        rendererType: "iframe",
        rendererSource: CARD_PAGE,
        reads: null,
        workspaceId: null,
      },
    };
  });

  it("draws the card in the page frame, asked as the cell, with the record as its widget context", () => {
    const out = drawRecord(company);
    const frames = iframes(out);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toContain(`sandbox="${CELL_FRAME_SANDBOX}"`);
    expect(frames[0]).toContain(`data-frame-reads="cell:${HTML_CARD}"`);
    const doc = srcdoc(frames[0]!);
    // The card's own code runs, after the widget host it calls.
    expect(doc).toContain("SynapWidget.onInit(async function (init)");
    expect(doc.indexOf("window.SynapWidget = {")).toBeLessThan(
      doc.indexOf("SynapWidget.onInit(async function (init)")
    );
    // `onInit`'s context is THIS record, in the record's space.
    expect(doc).toContain(`var ENTITY = "${ENTITY}";`);
    expect(doc).toContain('workspaceId: "ws-1"');
    // Never the preview's sample person.
    expect(doc).toContain("var SAMPLE = null;");
    expect(out).not.toContain("IDENTITY-CARD");
    expect(reads.asked).toEqual([`cell:{"typeKey":"${HTML_CARD}"}`]);
  });

  it("the same on the record's page (its detail slot)", () => {
    reads.effective = {
      data: {
        "entity-detail": { kind: "cell", cellKey: HTML_CARD },
        sources: { "entity-detail": "pod" },
      },
    };
    const frames = iframes(drawRecord({ ...company, slot: "entity-detail" }));
    expect(frames).toHaveLength(1);
    expect(srcdoc(frames[0]!)).toContain(`var ENTITY = "${ENTITY}";`);
  });

  it("the card fits its own height; the detail keeps the page's inline height (founder dogfood, 8 Dec 2026)", () => {
    // A 120 px company card sat in a 626 px frame: the card slot measures
    // its page and starts small, the detail slot is unchanged.
    const [card] = iframes(drawRecord(company));
    expect(card).toContain(` style="height:${FIT_FRAME_INITIAL_HEIGHT}px"`);
    expect(card).not.toContain("min-h-[420px]");
    expect(srcdoc(card!)).toContain('type: "synap:resize"');
    reads.effective = {
      data: {
        "entity-detail": { kind: "cell", cellKey: HTML_CARD },
        sources: { "entity-detail": "pod" },
      },
    };
    const [detail] = iframes(drawRecord({ ...company, slot: "entity-detail" }));
    expect(detail).toContain("min-h-[420px]");
    expect(detail).not.toMatch(/\sstyle="height:/);
    expect(srcdoc(detail!)).not.toContain('type: "synap:resize"');
  });

  it("the next card of the same cell starts at the height the last one took: a list does not jump", () => {
    rememberFitHeight(`cell:${HTML_CARD}`, 212);
    const [card] = iframes(drawRecord(company));
    expect(card).toContain(' style="height:212px"');
  });

  it("a page too large to run, or a cell with no source, keeps the record's own content", () => {
    reads.cell = {
      data: {
        typeKey: HTML_CARD,
        rendererType: "iframe",
        rendererSource: "",
        workspaceId: null,
      },
    };
    const noSource = drawRecord(company);
    expect(iframes(noSource)).toHaveLength(0);
    expect(noSource).toContain("<p>IDENTITY-CARD</p>");
    reads.cell = {
      data: {
        typeKey: HTML_CARD,
        rendererType: "iframe",
        rendererSource: `<!DOCTYPE html><p>${"x".repeat(2_100_000)}</p>`,
        workspaceId: null,
      },
    };
    const tooLarge = drawRecord(company);
    expect(iframes(tooLarge)).toHaveLength(0);
    expect(tooLarge).toContain("<p>IDENTITY-CARD</p>");
  });

  it("where an editor checks the look, a page too large to run says so above the record's own card", () => {
    reads.cell = {
      data: {
        typeKey: HTML_CARD,
        rendererType: "iframe",
        rendererSource: `<!DOCTYPE html><p>${"x".repeat(2_100_000)}</p>`,
        workspaceId: null,
      },
    };
    const checked = html(
      <RenderedObject
        subject={company}
        workspaceId="ws-1"
        title="Acme"
        fallback={FALLBACK}
        sayTooLarge
      />
    );
    expect(iframes(checked)).toHaveLength(0);
    expect(checked).toContain("Too large to draw here");
    expect(checked).toContain("<p>IDENTITY-CARD</p>");
    // A reader's record page keeps the card alone.
    expect(drawRecord(company)).not.toContain("Too large to draw here");
  });

  it("a module card on the same record still runs in the module frame, unchanged", () => {
    reads.effective = {
      data: {
        "entity-card": { kind: "cell", cellKey: BOARD, props: {} },
        sources: { "entity-card": "profile" },
      },
    };
    reads.cell = { data: CELL };
    const out = drawRecord(company);
    const frames = iframes(out);
    expect(frames).toHaveLength(1);
    expect(frames[0]).toContain(`sandbox="${CELL_MODULE_FRAME_SANDBOX}"`);
    // Hidden under the record's own content until it is ready, as before.
    expect(frames[0]).toContain('aria-hidden="true"');
    expect(out).toContain("IDENTITY-CARD");
  });

  it("a proposed state never runs the card (it declared no `proposed` input)", () => {
    const out = html(
      <RenderedObject
        subject={company}
        workspaceId="ws-1"
        title="Acme"
        fallback={FALLBACK}
        proposed={{
          op: "update",
          fields: [
            {
              path: "title",
              op: "change",
              before: "Acme",
              after: "Acme 2",
              drift: "unchanged",
            },
          ],
        }}
      />
    );
    expect(iframes(out)).toHaveLength(0);
    expect(out).toContain("<p>IDENTITY-CARD</p>");
  });
});

describe("a record that opens on a page attached to it (its kind's attached page)", () => {
  const PAGE = "33333333-3333-4333-8333-333333333333";
  const opensOnPage = {
    data: {
      "entity-detail": null,
      sources: { "entity-detail": "default" },
      attached: {
        "entity-detail": {
          surface: { type: "document", id: PAGE },
          body: "html",
          title: "Storage page, 3 variants",
        },
        "entity-card": null,
      },
    },
  };
  const drawWithLook = (
    look?: (l: AttachedLookToDraw) => ReactElement | null
  ) =>
    html(
      <RenderedObject
        subject={detail}
        workspaceId="ws-1"
        title="Acme"
        fallback={FALLBACK}
        {...(look ? { attachedLook: look } : {})}
      />
    );
  const showPage = (l: AttachedLookToDraw) => (
    <p>
      PAGE:{l.surface.id}:{l.body}:{l.title}
    </p>
  );

  it("the page's drawing of the attached page replaces its own content", () => {
    reads.effective = opensOnPage;
    expect(drawWithLook(showPage)).toBe(
      `<p>PAGE:${PAGE}:html:Storage page, 3 variants</p>`
    );
  });

  it("on a pod with no renderer bundle too: the page needs no cell", () => {
    reads.status = { data: { bundle: null, defaults: {}, installed: [] } };
    reads.effective = opensOnPage;
    expect(drawWithLook(showPage)).toBe(
      `<p>PAGE:${PAGE}:html:Storage page, 3 variants</p>`
    );
  });

  it("a page that does not draw it (null), or one with no drawing, keeps its own content", () => {
    reads.effective = opensOnPage;
    expect(drawWithLook(() => null)).toBe("<p>IDENTITY-CARD</p>");
    expect(drawWithLook()).toBe("<p>IDENTITY-CARD</p>");
  });
});

describe("ModuleCell — refused and not installed", () => {
  const source = {
    code: 'import { Card } from "@synap/kit";\nexport default function C() { return null; }',
    workspaceId: "ws-1",
  };

  it("refused: a cell that needs the kit this bundle lacks says so, with its door", () => {
    const out = html(
      <ModuleCell
        source={source}
        identity={{ typeKey: "generated:card" }}
        title="Card"
        door={<a href="/open/cell/x">DOOR</a>}
      />
    );
    expect(iframes(out)).toHaveLength(0);
    expect(out).toContain("This needs parts this pod doesn’t have.");
    expect(out).toContain("DOOR");
  });

  it("not installed: NOT_FOUND from the bundle says so, with its door", () => {
    reads.modules = { error: { data: { code: "NOT_FOUND" } } };
    const out = html(
      <ModuleCell
        source={{ ...source, code: CELL.rendererSource }}
        identity={{ typeKey: "generated:card" }}
        title="Card"
        door={<a href="/open/cell/x">DOOR</a>}
      />
    );
    expect(out).toContain("Synap’s renderers aren’t on this pod.");
    expect(out).toContain("DOOR");
  });
});

describe("the page that shows the selected step asks its frame for it", () => {
  const ANCHOR = { kind: "playbook" as const, id: "p-1" };

  it("says so in the frame's filters, the host filter a map frame reads", () => {
    expect(frameAnchorIdentity(ANCHOR, true)).toEqual({
      anchor: ANCHOR,
      filters: { selection: "host" },
    });
    expect(
      hostShowsMapSelection(frameAnchorIdentity(ANCHOR, true).filters)
    ).toBe(true);
  });

  it("any other page's frame carries no filter: it draws as it always did", () => {
    expect(frameAnchorIdentity(ANCHOR)).toEqual({ anchor: ANCHOR });
    expect(frameAnchorIdentity(null)).toEqual({});
  });
});

describe("RendererNotice", () => {
  it("says the renderers are not on this pod, beside its door", () => {
    const out = html(<RendererNotice action={<a href="/x">DOOR</a>} />);
    expect(out).toContain("Synap’s renderers aren’t on this pod.");
    expect(out).toContain("DOOR");
  });
});

describe("a proposed state (frame contract v9): only a cell that declared it draws it", () => {
  const PROPOSED = {
    op: "update" as const,
    fields: [
      {
        path: "properties.website",
        op: "change" as const,
        before: "https://old.example",
        after: "https://acme.example",
        drift: "unchanged" as const,
      },
    ],
  };
  const bound = () => {
    reads.effective = {
      data: {
        "entity-detail": { kind: "cell", cellKey: BOARD, props: {} },
        sources: { "entity-detail": "profile" },
      },
    };
  };
  const drawProposed = () =>
    html(
      <RenderedObject
        subject={detail}
        workspaceId="ws-1"
        title="Acme"
        fallback={FALLBACK}
        proposed={PROPOSED}
      />
    );

  it("a cell that did not declare it is never mounted: the page's own drawing", () => {
    bound();
    const out = drawProposed();
    // The page's own drawing, in the resolved cell's place; no frame at all.
    expect(out).toContain("<p>IDENTITY-CARD</p>");
    expect(iframes(out)).toHaveLength(0);
    expect(out).not.toContain('aria-busy="true"');
    // A declaration anywhere but its stored config does not count.
    reads.cell = { data: { ...CELL, inputs: ["proposed"] } };
    expect(iframes(drawProposed())).toHaveLength(0);
    reads.cell = {
      data: { ...CELL, defaultConfig: { inputs: ["proposed", "draft"] } },
    };
    expect(iframes(drawProposed())).toHaveLength(0);
  });

  it("a cell that declared it runs, under the page's own drawing until ready", () => {
    bound();
    reads.cell = {
      data: { ...CELL, defaultConfig: { inputs: ["proposed"] } },
    };
    const out = drawProposed();
    expect(iframes(out)).toHaveLength(1);
    expect(out).toContain("IDENTITY-CARD");
  });

  it("the same cell draws the object as it is when no proposed state is asked", () => {
    bound();
    expect(iframes(drawRecord())).toHaveLength(1);
  });
});

describe("a cell's declared presentation: the host reads it once, call sites only place", () => {
  const drawCell = () =>
    html(
      <CellByKey
        cellKey={BOARD}
        identity={{ anchor: { kind: "workspace", id: "ws-1" } }}
        workspaceId="ws-1"
        title="Picker"
        fallback={FALLBACK}
        initialHeight={240}
      />
    );
  const RING = "ring-1 ring-inset";

  it("a content cell (nothing declared) keeps the card's ring", () => {
    const out = drawCell();
    expect(iframes(out)).toHaveLength(1);
    expect(out).toContain(RING);
  });

  it("a cell that declared control is shown directly: no ring, with no flag at the call site", () => {
    reads.cell = {
      data: { ...CELL, defaultConfig: { presentation: "control" } },
    };
    const out = drawCell();
    expect(iframes(out)).toHaveLength(1);
    expect(out).not.toContain(RING);
  });

  it("a declaration anywhere but its stored config, or an unknown one, does not count", () => {
    for (const data of [
      { ...CELL, presentation: "control" },
      { ...CELL, defaultConfig: { presentation: "card" } },
    ]) {
      reads.cell = { data };
      expect(drawCell()).toContain(RING);
    }
  });
});

describe("a page cell's place rides its init (frame contract 37)", () => {
  const PLACE = {
    placement: "page" as const,
    hostInset: { start: 48, end: 84 },
  };

  it("a cell that declared page, placed by a page: told where it sits", () => {
    expect(
      cellPageInit({ ...CELL, defaultConfig: { presentation: "page" } }, PLACE)
    ).toEqual(PLACE);
  });

  it("any other cell, or a page cell no page placed, is told nothing", () => {
    for (const presentation of [undefined, "content", "control", "bogus"]) {
      const data = {
        ...CELL,
        ...(presentation ? { defaultConfig: { presentation } } : {}),
      };
      expect(cellPageInit(data, PLACE), String(presentation)).toBeNull();
    }
    expect(
      cellPageInit({ ...CELL, defaultConfig: { presentation: "page" } }, null)
    ).toBeNull();
    expect(cellPageInit(undefined, PLACE)).toBeNull();
  });
});

describe("a document a request would create (frame contract 11): no id, its body handed over", () => {
  const DOC_CELL = "cell:synap-renderers:document";
  const created: RendererSubject = {
    kind: "document",
    documentId: "",
    documentType: "markdown",
  };
  const drawCreate = () =>
    html(
      <RenderedObject
        subject={created}
        workspaceId="ws-1"
        title="Launch plan"
        fallback={FALLBACK}
        proposed={proposedDocumentCreate({
          title: "Launch plan",
          markdown: "# Launch plan",
        })}
      />
    );
  beforeEach(() => {
    reads.status = {
      data: {
        ...STATUS,
        defaults: { document: "document" },
        installed: [
          {
            key: DOC_CELL,
            runtime: "frame",
            contentKind: "document",
            viewTypes: [],
          },
        ],
      },
    };
  });

  it("the document cell runs only when it declared the proposed input; else the page's own drawing", () => {
    reads.cell = { data: { ...CELL, typeKey: DOC_CELL } };
    let out = drawCreate();
    expect(iframes(out)).toHaveLength(0);
    expect(out).toContain("IDENTITY-CARD");
    reads.cell = {
      data: {
        ...CELL,
        typeKey: DOC_CELL,
        defaultConfig: { inputs: ["proposed"] },
      },
    };
    out = drawCreate();
    expect(iframes(out)).toHaveLength(1);
    expect(out).not.toContain("IDENTITY-CARD");
    expect(reads.asked).toContain(
      `cell:${JSON.stringify({ typeKey: DOC_CELL })}`
    );
  });
});

describe("several packs (decision d69849d3): a frame runs on its own pack's set", () => {
  const ACME_BOARD = "cell:acme-pack:board";
  const PACKS_STATUS = {
    ...STATUS,
    installed: [
      ...STATUS.installed,
      {
        key: ACME_BOARD,
        runtime: "frame",
        contentKind: "collection",
        viewTypes: ["board"],
      },
    ],
    packs: [
      {
        slug: "synap-renderers",
        version: "1",
        setSha256: "s1",
        source: "synap",
        defaults: { views: { board: "board" } },
        cells: [BOARD],
      },
      {
        slug: "acme-pack",
        version: "2",
        setSha256: "s2",
        source: "synap",
        defaults: { views: { board: "board" } },
        cells: [ACME_BOARD],
      },
    ],
    choices: {
      default: "synap-renderers",
      types: { "views.board": "acme-pack" },
    },
  };

  it("a view type chosen for another pack draws its cell on that pack's modules", () => {
    reads.status = { data: PACKS_STATUS };
    reads.cell = { data: { ...CELL, typeKey: ACME_BOARD } };
    const frames = iframes(draw());
    expect(frames).toHaveLength(1);
    expect(reads.manifestInputs).toContainEqual({ bundleSlug: "acme-pack" });
  });

  it("the default pack's cell reads the set as before, with no pack named", () => {
    reads.status = {
      data: {
        ...PACKS_STATUS,
        choices: { default: "synap-renderers", types: {} },
      },
    };
    iframes(draw());
    expect(reads.manifestInputs.length).toBeGreaterThan(0);
    expect(reads.manifestInputs.every((i) => i === undefined)).toBe(true);
  });
});

describe("a look previewed in review mode (the Look picker): it never acts as the live cell", () => {
  const drawLook = (review?: boolean) =>
    html(
      <CellByKey
        cellKey={BOARD}
        identity={{ documentId: "d1" }}
        workspaceId="ws-1"
        title="Look"
        fallback={FALLBACK}
        roomDocumentId="d1"
        {...(review
          ? {
              review: {
                source: "pod" as const,
                sample: async () => null,
                withMyData: true,
              },
            }
          : {})}
      />
    );

  it("review: the frame runs in the review sandbox; without it, the module frame's own", () => {
    expect(iframes(drawLook())[0]).toContain(
      `sandbox="${CELL_MODULE_FRAME_SANDBOX}"`
    );
    const reviewed = iframes(drawLook(true));
    expect(reviewed).toHaveLength(1);
    expect(reviewed[0]).toContain(`sandbox="${CELL_FRAME_REVIEW_SANDBOX}"`);
  });
});

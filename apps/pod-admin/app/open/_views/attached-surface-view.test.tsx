/**
 * An object's page opened on a surface (`?surface=`), rendered from the wire
 * shapes the reads answer (`surfaces.forObject`, `entities.get`):
 *
 * - the surface is gone (or hidden): the SURFACE is what is missing. The page
 *   keeps the object's own header with no "not found" mark on it, says the
 *   surface no longer exists here, and its one action opens the object by
 *   name; an untitled entity reads as its profile, never as "Entity";
 * - the surface is there: its body page draws it, with the object as the
 *   first crumb of its own trail (one way back, no second "Back to" link);
 * - the page waits for the object's name instead of renaming itself.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

/** What the reads answer; each test sets them. */
const read = vi.hoisted(() => ({
  surfaces: { rows: [], unavailable: [] } as unknown,
  entity: { entity: { title: "Acme deal" } } as unknown,
  entityLoading: false,
  project: { project: { name: "Launch" } } as unknown,
  document: { document: { title: "Board memo" } } as unknown,
  bodies: [] as Array<{ body: string; id: string; breadcrumb: unknown }>,
  answered: (data: () => unknown, loading: () => boolean = () => false) => ({
    useQuery: (_input: unknown, opts?: { enabled?: boolean }) => {
      const off = opts?.enabled === false;
      return {
        data: off || loading() ? undefined : data(),
        error: null,
        isLoading: !off && loading(),
        refetch: () => {},
      };
    },
  }),
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    surfaces: { forObject: read.answered(() => read.surfaces) },
    entities: {
      get: read.answered(
        () => read.entity,
        () => read.entityLoading
      ),
    },
    focusSessions: { get: read.answered(() => undefined) },
    tracks: { get: read.answered(() => undefined) },
    playbooks: { process: read.answered(() => undefined) },
    projects: { get: read.answered(() => read.project) },
    documents: { get: read.answered(() => read.document) },
    workspaces: {
      list: read.answered(() => [
        { id: "55555555-5555-4555-8555-555555555555", name: "Brand" },
      ]),
    },
  },
}));

// The body pages are their own tested units: here, only what they are handed.
vi.mock("./view-view", () => ({
  ViewView: (p: { id: string; breadcrumb: unknown }) => {
    read.bodies.push({ body: "view", id: p.id, breadcrumb: p.breadcrumb });
    return <p>the view body</p>;
  },
}));
vi.mock("./document-view", () => ({
  DocumentView: (p: { id: string; breadcrumb: unknown }) => {
    read.bodies.push({ body: "document", id: p.id, breadcrumb: p.breadcrumb });
    return <p>the document body</p>;
  },
}));
vi.mock("./cell-view", () => ({
  CellView: (p: { id: string; breadcrumb: unknown }) => {
    read.bodies.push({ body: "cell", id: p.id, breadcrumb: p.breadcrumb });
    return <p>the cell body</p>;
  },
}));

import { AttachedSurfaceView } from "./attached-surface-view";

const E = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const S = "11111111-2222-4333-8444-555555555555";
const draw = () =>
  renderToStaticMarkup(
    <AttachedSurfaceView anchor={{ kind: "entity", id: E }} surfaceId={S} />
  );

beforeEach(() => {
  setAmbientCatalogLocale("en");
  read.surfaces = { rows: [], unavailable: [] };
  read.entity = { entity: { title: "Acme deal" } };
  read.entityLoading = false;
  read.bodies.length = 0;
});

describe("AttachedSurfaceView: a surface no longer on the object", () => {
  it("says the surface is missing, not the object, and opens the object by name", () => {
    const html = draw();
    expect(html).toContain("Acme deal");
    expect(html).toContain("This surface no longer exists here");
    expect(html).toContain(`href="/open/entity/${E}"`);
    expect(html).toContain("Open Acme deal");
    // No state mark on the object's header: the object is not missing.
    expect(html).not.toContain("Not found");
    // (the state pill's dot: any status pill on the header draws one)
    expect(html).not.toContain("bg-status-unknown");
    // The section's name is not a state.
    expect(html).not.toContain(">Surfaces<");
  });

  it("an untitled entity reads as its profile, never as Entity", () => {
    read.entity = {
      entity: { title: "  ", profileSlug: "person" },
      profile: { slug: "person", displayName: "Person" },
    };
    const html = draw();
    expect(html).toContain("Open Person");
    expect(html).not.toMatch(/\bEntity\b/);
  });

  it("an entity with no profile known reads as an item", () => {
    read.entity = { entity: { title: "" } };
    const html = draw();
    expect(html).toContain("Open Item");
    expect(html).not.toMatch(/\bEntity\b/);
  });

  it("waits for the object's name rather than renaming itself", () => {
    read.entityLoading = true;
    const html = draw();
    expect(html).not.toContain("Open ");
    expect(html).not.toContain("This surface no longer exists here");
  });
});

describe("AttachedSurfaceView: the surface is there", () => {
  const attached = (over: Record<string, unknown>) => ({
    rows: [
      {
        id: S,
        body: "view",
        relation: "attached",
        anchor: { kind: "entity", id: E },
        title: "Investor radar",
        openUrl: `/open/entity/${E}?surface=${S}`,
        readOnly: false,
        source: "attaches",
        ...over,
      },
    ],
    unavailable: [],
  });

  it("its body page draws it, the object first in its trail, no second breadcrumb", () => {
    read.surfaces = attached({});
    const html = draw();
    expect(html).toContain("the view body");
    expect(read.bodies).toEqual([
      {
        body: "view",
        id: S,
        breadcrumb: [
          { label: "Acme deal", href: `/open/entity/${E}` },
          { label: "Investor radar" },
        ],
      },
    ]);
    expect(html).not.toContain("Back to");
    expect(html).not.toContain(`href="/open/entity/${E}"`);
  });

  it("an HTML artifact opens in the document page with the same trail", () => {
    read.surfaces = attached({ body: "html", title: "" });
    draw();
    expect(read.bodies[0]).toEqual({
      body: "document",
      id: S,
      breadcrumb: [
        { label: "Acme deal", href: `/open/entity/${E}` },
        { label: "Untitled" },
      ],
    });
  });
});

describe("AttachedSurfaceView: a session's output document", () => {
  const output = (relation: string) => ({
    rows: [
      {
        id: S,
        body: "document",
        relation,
        anchor: { kind: "entity", id: E },
        title: "Plan",
        openUrl: `/open/document/${S}`,
        readOnly: false,
        source: "outputs",
      },
    ],
    unavailable: [],
  });

  it("opens a surface filed as the object's session-output", () => {
    read.surfaces = output("session-output");
    const html = draw();
    expect(html).toContain("the document body");
    expect(html).not.toContain("This surface no longer exists here");
    expect(read.bodies[0]?.id).toBe(S);
  });

  it("still says missing for a relation that is no page of its own", () => {
    read.surfaces = output("renders");
    expect(draw()).toContain("This surface no longer exists here");
  });
});

describe("AttachedSurfaceView: a project's surface (lane G2: a project is hosted)", () => {
  const P = "33333333-3333-4333-8333-333333333333";
  it("names the project by its own read, never as a bare kind", () => {
    const html = renderToStaticMarkup(
      <AttachedSurfaceView anchor={{ kind: "project", id: P }} surfaceId={S} />
    );
    expect(html).toContain("Open Launch");
    expect(html).toContain(`href="/open/project/${P}"`);
  });
});

describe("AttachedSurfaceView: the link setting a Home hands back", () => {
  const home = (body: string) => ({
    rows: [
      {
        id: S,
        body,
        relation: "home",
        slot: "detail",
        title: "Cockpit",
        source: "attaches",
      },
    ],
    unavailable: [],
  });
  it.each([
    ["workspace", "55555555-5555-4555-8555-555555555555"],
    ["project", "33333333-3333-4333-8333-333333333333"],
    ["track", "66666666-6666-4666-8666-666666666666"],
  ] as const)("a %s's Home opens, it is not missing", (kind, id) => {
    read.surfaces = home("bento");
    const html = renderToStaticMarkup(
      <AttachedSurfaceView anchor={{ kind, id }} surfaceId={S} />
    );
    expect(html).toContain("the view body");
    expect(html).not.toContain("This surface no longer exists here");
  });

  it("a Home that is a website opens as the link document it is", () => {
    read.surfaces = home("app");
    draw();
    expect(read.bodies[0]).toMatchObject({ body: "document", id: S });
  });

  it("names the space by the reader's own list", () => {
    const html = renderToStaticMarkup(
      <AttachedSurfaceView
        anchor={{
          kind: "workspace",
          id: "55555555-5555-4555-8555-555555555555",
        }}
        surfaceId={S}
      />
    );
    expect(html).toContain("Open Brand");
  });
});

describe("AttachedSurfaceView: a document's look (Look picker slice 3)", () => {
  const D = "44444444-4444-4444-8444-444444444444";
  it("names the document by its own read, never as a bare kind", () => {
    const html = renderToStaticMarkup(
      <AttachedSurfaceView anchor={{ kind: "document", id: D }} surfaceId={S} />
    );
    expect(html).toContain("Open Board memo");
    expect(html).toContain(`href="/open/document/${D}"`);
  });
});

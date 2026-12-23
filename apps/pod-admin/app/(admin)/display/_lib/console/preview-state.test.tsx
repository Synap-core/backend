/**
 * A Display preview without a drawing is ONE of three states, each its own
 * (founder, 7 Dec 2026), never one as another:
 *   - nothing to show (invite): a cell made for a subject the preview does
 *     not give it (the Board renderer opened bare "was opened without
 *     anything to show" and read as "Couldn't draw this");
 *   - couldn't read it (explain + Try again);
 *   - not drawn here (reassure, no door to another app).
 * And the console's "Open as its own page" is one small named icon in the
 * canvas's switch row, never a ⋯ item.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  get: {
    data: null as unknown,
    isLoading: false,
    isError: false,
    refetch: () => {},
  },
}));

vi.mock("../../../../../lib/trpc", () => ({
  trpc: { widgetDefinitions: { get: { useQuery: () => h.get } } },
}));
vi.mock("../../../../open/_views/cell-view", () => ({
  CellRun: ({ typeKey }: { typeKey: string }) => <i data-cell-run={typeKey} />,
  cellRunsHere: (data: unknown) =>
    (data as { source?: string } | null)?.source === "module",
}));
vi.mock("../../../../../lib/use-media-query", () => ({
  LG_UP: "(min-width: 1024px)",
  useMediaQuery: () => true,
}));

import { Box } from "lucide-react";
import { en } from "../copy";
import { CellPreview } from "./cell-preview";
import { cellSubjectOf } from "./cell-subject";
import { ObjectConsole } from "./object-console";

beforeEach(() => {
  h.get = { data: null, isLoading: false, isError: false, refetch: () => {} };
});

const state = (out: string) =>
  out.match(/data-preview-state="([a-z]+)"/g) ?? [];

describe("what a cell is made to draw", () => {
  it("reads a subject from the content kinds that draw one, none for a widget", () => {
    expect(cellSubjectOf("entity-card")).toBe("card");
    expect(cellSubjectOf("entity-detail")).toBe("detail");
    expect(cellSubjectOf("entity-profile")).toBe("profile");
    expect(cellSubjectOf("collection")).toBe("collection");
    expect(cellSubjectOf("document")).toBe("document");
    expect(cellSubjectOf("widget")).toBeNull();
    expect(cellSubjectOf(null)).toBeNull();
    expect(cellSubjectOf(undefined)).toBeNull();
  });
});

describe("a cell's preview states", () => {
  it("draws a cell made to stand alone", () => {
    h.get.data = { source: "module", contentKind: "widget" };
    const out = renderToStaticMarkup(
      <CellPreview cellKey="cell:x" title="X" />
    );
    expect(out).toContain('data-cell-run="cell:x"');
    expect(state(out)).toEqual([]);
  });

  it("says nothing to show for a cell made for a view, with its invite, never runs it bare", () => {
    h.get.data = { source: "module", contentKind: "collection" };
    const out = renderToStaticMarkup(
      <CellPreview
        cellKey="cell:synap-renderers:board"
        title="Board"
        invite={{ label: "See where it is used", onPress: () => {} }}
      />
    );
    expect(out).not.toContain("data-cell-run");
    expect(state(out)).toEqual(['data-preview-state="empty"']);
    expect(out).toContain(en["state.empty.title"]);
    expect(out).toContain("a view of many records");
    expect(out).toContain("See where it is used");
    expect(out).not.toContain(en["preview.failed"]);
  });

  it("says a failed read with Try again, never nothing to show", () => {
    h.get = { ...h.get, data: undefined, isError: true };
    const out = renderToStaticMarkup(
      <CellPreview cellKey="cell:x" title="X" />
    );
    expect(state(out)).toEqual(['data-preview-state="failed"']);
    expect(out).toContain(en["preview.failed"]);
    expect(out).not.toContain(en["state.empty.title"]);
    expect(out).not.toContain(en["state.app.title"]);
  });

  it("reassures for a cell pod admin cannot draw, with no door to another app", () => {
    // A built-in: no stored row.
    h.get.data = null;
    const out = renderToStaticMarkup(
      <CellPreview cellKey="kanban" title="Kanban" />
    );
    expect(state(out)).toEqual(['data-preview-state="app"']);
    expect(out).toContain(en["state.app.title"]);
    expect(out).not.toContain("synap://");
    expect(out).not.toContain("<a ");
    expect(out).not.toContain(en["state.empty.title"]);
  });
});

describe("the console's own-page door", () => {
  const render = (pageHref: string | null) =>
    renderToStaticMarkup(
      <ObjectConsole<"preview" | "code">
        back={{
          href: "/building-blocks/cells",
          label: "Cells",
          section: "cells",
        }}
        Icon={Box}
        title="Board"
        views={[
          { key: "preview", label: "Preview" },
          { key: "code", label: "Code" },
        ]}
        view="preview"
        onView={() => {}}
        pageHref={pageHref}
        canvas={({ openInspector }) => <i data-canvas={typeof openInspector} />}
        inspector={[{ key: "settings", label: "Settings", content: null }]}
      />
    );

  it("is one named icon link in the switch row, and no ⋯ menu", () => {
    const out = render("/open/cell/cell%3Asynap-renderers%3Aboard");
    expect(out).toContain(`aria-label="${en["console.openPage"]}"`);
    expect(out).toContain('href="/open/cell/cell%3Asynap-renderers%3Aboard"');
    expect(out).not.toContain(en["console.more"].replace("{name}", "Board"));
    // The canvas is handed the inspector door.
    expect(out).toContain('data-canvas="function"');
  });

  it("is absent when the item has no page of its own", () => {
    expect(render(null)).not.toContain(en["console.openPage"]);
  });

  it("draws no desktop trail or sibling menu: ONE phone-only Back link naming the section", () => {
    const out = render(null);
    // The nav is hidden from 768 px up; its one link is the section, with its filters.
    expect(out).toMatch(
      /<nav aria-label="Breadcrumb" class="md:hidden"><a [^>]*href="\/building-blocks\/cells"[^>]*>.*Cells<\/span><\/a><\/nav>/
    );
    // The old trail drew a sibling menu: "Other items in Cells".
    expect(out).not.toContain("Other items");
  });
});

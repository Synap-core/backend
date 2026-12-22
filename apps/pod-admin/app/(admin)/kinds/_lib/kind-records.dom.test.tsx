/**
 * The Records tab draws the kind's SAVED views through the renderer bundle
 * (`RenderedObject`), never by hand (founder, 22 Dec 2026): Table, Board and
 * Grid each hand the frame the kind's own view, and no hand-made row or column
 * is drawn.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  view: null as string | null,
  views: [] as unknown[],
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (k: string) => (k === "view" ? h.view : null),
  }),
}));
vi.mock("../../../../lib/use-replace-params", () => ({
  useReplaceParams: () => () => {},
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ views: { list: { invalidate: () => {} } } }),
    views: {
      list: {
        useQuery: () => ({
          isSuccess: true,
          isError: false,
          isFetching: false,
          error: null,
          data: { items: h.views },
          refetch: () => {},
        }),
      },
      create: {
        useMutation: () => ({
          mutate: () => {},
          reset: () => {},
          isError: false,
          isPending: false,
        }),
      },
      update: { useMutation: () => ({ mutate: () => {} }) },
    },
  },
}));
vi.mock("../../../_lib/object/content/rendered-object", () => ({
  RenderedObject: ({ subject }: { subject: object }) => (
    <div data-testid="frame" data-subject={JSON.stringify(subject)} />
  ),
}));

import { KindRecordsTab } from "./kind-records";
import type { KindCtx } from "./kind-context";

const ctx = {
  slug: "finding",
  profileId: "00000000-0000-4000-8000-000000000001",
  name: "Finding",
  role: false,
  fields: [],
  reads: {
    none: false,
    lifecycle: { isLoading: false, data: { options: [] } },
  },
} as unknown as KindCtx;

const draw = () =>
  renderToStaticMarkup(<KindRecordsTab ctx={ctx} />).replace(/&quot;/g, '"');

beforeEach(() => {
  h.view = null;
  h.views = [
    { id: "v-table", type: "table", config: { profileSlug: "finding" } },
    { id: "v-pipe", type: "pipeline", config: { profileSlug: "finding" } },
    { id: "v-grid", type: "gallery", config: { profileSlug: "finding" } },
    { id: "v-other", type: "pipeline", config: { profileSlug: "deal" } },
  ];
});

describe("the Records tab", () => {
  it("draws Board as the kind's saved pipeline in the frame, not by hand", () => {
    h.view = "board";
    const html = draw();
    expect(html).toContain('"viewId":"v-pipe"');
    expect(html).toContain('"viewType":"pipeline"');
    expect(html).not.toContain("v-other");
    // The old hand-drawn columns: a stray column named "Other status", a
    // stage section, a card button.
    expect(html).not.toContain("Other status");
    expect(html).not.toContain("<section");
    expect(html).not.toContain("aria-pressed");
  });
  it("draws Table and Grid as the kind's table and gallery views", () => {
    expect(draw()).toContain('"viewId":"v-table"');
    h.view = "grid";
    expect(draw()).toContain('"viewId":"v-grid"');
    expect(draw()).toContain('"viewType":"gallery"');
  });
  it("offers no Board to a kind that has neither a lifecycle nor a choice field", () => {
    const none = {
      ...ctx,
      reads: { none: true, lifecycle: { isLoading: false, data: undefined } },
    } as unknown as KindCtx;
    h.view = "board";
    const html = renderToStaticMarkup(<KindRecordsTab ctx={none} />);
    expect(html).not.toContain("Board");
    expect(html).not.toContain("v-pipe");
  });
});

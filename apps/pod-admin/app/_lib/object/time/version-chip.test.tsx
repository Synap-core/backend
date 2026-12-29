/**
 * The version chip on a document's page header: it says where the versions
 * stand (the release, no release yet, nothing saved) in the version line's
 * own marks and says the same in words, in any window (where it opens the
 * history is `version-chip.dom.test.tsx`). Its reads are the panel's own, so
 * one cache answers both.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { VersionListRow } from "./versions-model";

const { state } = vi.hoisted(() => ({
  state: {
    wide: true,
    beside: true,
    waiting: undefined as undefined | { items: unknown[] },
    rows: undefined as undefined | unknown[],
    canRelease: false,
    failed: false,
    asked: [] as unknown[],
  },
}));

vi.mock("../../beside/beside-host", () => ({
  useBeside: () => (state.beside ? { on: true, open: () => undefined } : null),
}));

vi.mock("../../../../lib/use-media-query", () => ({
  SM_UP: "(min-width: 640px)",
  useMediaQuery: () => state.wide,
}));

vi.mock("../../../../lib/trpc", () => {
  const page = (versions: unknown[]) => ({
    versions,
    nextCursor: null,
    currentReleaseId: null,
    canRelease: state.canRelease,
  });
  const read = (data: unknown) => ({
    data,
    isError: state.failed,
    refetch: () => undefined,
  });
  const releases = (rows: unknown[]) =>
    rows.filter((r) => (r as { kind: string }).kind === "release");
  return {
    trpc: {
      proposals: {
        list: {
          useQuery: (input: unknown) => {
            state.asked.push(input);
            return { data: state.waiting };
          },
        },
      },
      documents: {
        versions: {
          list: {
            useQuery: () => read(state.rows && page(releases(state.rows))),
            useInfiniteQuery: () =>
              read(state.rows && { pages: [page(state.rows)] }),
          },
        },
      },
    },
  };
});

import { VersionChip } from "./version-chip";
import { pendingChangesInput } from "../proposed/proposed-changes-model";

const DOC = "66666666-6666-4666-8666-666666666666";
const render = (reading: string | null = null) =>
  renderToStaticMarkup(<VersionChip documentId={DOC} reading={reading} />);

function row(id: string, over: Partial<VersionListRow> = {}): VersionListRow {
  return {
    id,
    kind: "draft",
    releaseNumber: null,
    label: null,
    releasedBy: null,
    releasedByName: null,
    releasedAt: null,
    isCurrentRelease: false,
    authorKind: "ai",
    authorId: "ag-1",
    authorName: "Claude",
    createdAt: "2026-12-01T12:00:00.000Z",
    message: null,
    ...over,
  };
}
const R2 = row("r-2", {
  kind: "release",
  releaseNumber: 2,
  label: "Pricing agreed",
});

beforeEach(() => {
  state.wide = true;
  state.beside = true;
  state.waiting = { items: [] };
  state.rows = [R2];
  state.canRelease = false;
  state.failed = false;
  state.asked = [];
});

describe("the version chip", () => {
  it("shows the release, and names it in words after what is seen", () => {
    const html = render();
    expect(html).toContain('data-version-chip="release"');
    expect(html).toMatch(/aria-label="v2\. Release 2 · Pricing agreed\. /);
    expect(html).not.toContain("data-version-chip-drafts");
  });

  it("agent drafts since the release are dots, at most three, said in words", () => {
    state.rows = [
      ...["a-4", "a-3", "a-2", "a-1"].map((id) => row(id)),
      R2,
      row("a-0"),
    ];
    const html = render();
    const dots = html.slice(html.indexOf("data-version-chip-drafts"));
    expect(dots.match(/<svg/g)).toHaveLength(3);
    expect(html).toContain("An agent saved drafts since");
  });

  it("reading an older release: names that one, with a dot for the newer", () => {
    state.rows = [
      row("a-1"),
      R2,
      row("r-1", { kind: "release", releaseNumber: 1 }),
    ];
    expect(render()).not.toContain("data-version-chip-newer");
    expect(render("r-2")).not.toContain("data-version-chip-newer");
    const html = render("r-1");
    expect(html).toContain('data-version-chip-newer="r-2"');
    expect(html).toContain(
      'aria-label="v1. Release 1. A newer release exists: v2. '
    );
    expect(html).toContain('title="A newer release exists: v2."');
    // The drafts since are the newer release's, not this one's.
    expect(html).not.toContain("data-version-chip-drafts");
  });

  it("no release yet: invites only who may make one", () => {
    state.rows = [row("a-1")];
    state.canRelease = true;
    expect(render()).toContain("No release yet");
    state.canRelease = false;
    const html = render();
    expect(html).not.toContain("No release yet");
    expect(html).toContain('data-version-chip="draft"');
  });

  it("nothing saved says so; loading and a failed read claim nothing", () => {
    state.rows = [];
    expect(render()).toContain("No version yet");
    state.rows = undefined;
    expect(render()).toContain('data-version-chip="unread"');
    state.failed = true;
    const html = render();
    expect(html).toContain('data-version-chip="unread"');
    expect(html).not.toContain("No version yet");
  });

  it("a change waits: a ring that pulses only with motion allowed, said in words", () => {
    expect(render()).not.toContain("data-version-waits");
    state.waiting = { items: [{ id: "p1" }] };
    const html = render();
    expect(html).toContain("data-version-waits");
    expect(html).toContain("motion-safe:animate-ping");
    expect(html).toContain("A change waits for you");
  });

  it("reads the waiting changes through the object door's own read", () => {
    render();
    expect(state.asked).toEqual([pendingChangesInput(DOC)]);
  });

  it("is drawn whatever the window and the side panel switch", () => {
    state.wide = false;
    expect(render()).toContain("data-version-chip");
    state.beside = false;
    expect(render()).toContain("data-version-chip");
  });
});

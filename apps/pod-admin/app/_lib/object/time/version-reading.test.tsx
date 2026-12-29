/**
 * A past version on the document's page: read through `documents.getAt`,
 * READ-ONLY under one bar that says which version it is and that it is not
 * the latest, with Back to working copy; a draft also offers Make release to
 * whoever may edit; a ref naming no version says so; a compare draws the
 * counts first and the changes only on demand.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const state = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  errors: {} as Record<string, unknown>,
  asked: [] as unknown[],
}));

vi.mock("../../../../lib/i18n/locale-provider", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const i18n = await import("@synap-core/types/i18n");
  return {
    ...actual,
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof i18n.createT>[1]) =>
      i18n.createT("en", catalogs),
  };
});

// The markdown body loads lazily (`next/dynamic`), so a static render would
// show its skeleton; draw the real view in its place, as the sibling tests
// of the content renderer do (`proposed-changes.test.tsx`).
vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } = await import("../content/markdown-view");
  return { default: () => MarkdownView };
});

const page = {
  versions: [] as unknown[],
  nextCursor: null,
  currentReleaseId: null as string | null,
};

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({}),
    documents: {
      getAt: {
        useQuery: (input: { at: string }) => {
          state.asked.push(input);
          const error = state.errors[input.at] ?? null;
          return {
            data: error ? undefined : state.answers[input.at],
            error,
            isLoading: false,
            isFetching: false,
            refetch: () => undefined,
          };
        },
      },
      versions: {
        list: {
          useQuery: () => ({ data: page, isError: false, refetch() {} }),
          useInfiniteQuery: () => ({
            data: { pages: [page] },
            isError: false,
            refetch() {},
            hasNextPage: false,
            isFetchingNextPage: false,
            fetchNextPage() {},
          }),
        },
        promote: {
          useMutation: () => ({
            mutate() {},
            reset() {},
            isPending: false,
            error: null,
          }),
        },
      },
    },
  },
}));

import { en } from "./copy";
import { VersionReading } from "./version-reading";
import type { VersionAddress } from "./version-address";

const DOC = {
  id: "d-1",
  type: "markdown",
  mimeType: "text/markdown",
  workspaceId: null,
};
const answer = (
  content: string,
  at: {
    isLatest?: boolean;
    versionId?: string | null;
    createdAt?: string | null;
    release?: { number: number; label: string | null } | null;
  }
) => ({
  document: DOC,
  content,
  format: "raw",
  at: {
    isLatest: false,
    versionId: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    release: null,
    ...at,
  },
});

function draw(address: VersionAddress, canRelease = false) {
  return renderToStaticMarkup(
    <VersionReading
      documentId="d-1"
      address={address}
      go={() => undefined}
      canRelease={canRelease}
      title="Plan"
      viewerId={null}
    />
  );
}

beforeEach(() => {
  state.answers = {};
  state.errors = {};
  state.asked = [];
  page.versions = [];
  page.currentReleaseId = null;
});

describe("reading a past version", () => {
  it("reads a release through getAt, read-only, saying it is not the latest", () => {
    state.answers["r-2"] = answer("# Plan\n\nPrice is 11.", {
      versionId: "r-2",
      release: { number: 2, label: null },
    });
    const html = draw({ at: "r-2", compare: null }, true);
    expect(state.asked).toContainEqual({
      documentId: "d-1",
      at: "r-2",
      format: "raw",
    });
    expect(html).toContain(en["reading.release"].replace("{n}", "2"));
    expect(html).toContain(en["reading.readOnly"]);
    expect(html).toContain(en["reading.back"]);
    expect(html).toContain("Price is 11.");
    // A release is not made again here; nothing offers an edit.
    expect(html).not.toContain("data-make-release");
    expect(html).not.toMatch(/contenteditable/i);
  });

  it("says a newer release exists, with its door, only on an older one", () => {
    const released = (id: string, n: number) => ({
      id,
      kind: "release",
      releaseNumber: n,
      label: null,
      releasedBy: "u-1",
      releasedByName: "Antoine",
      releasedAt: "2026-12-02T10:00:00.000Z",
      isCurrentRelease: n === 3,
      authorKind: "user",
      authorId: "u-1",
      authorName: "Antoine",
      createdAt: "2026-12-01T10:00:00.000Z",
      message: null,
    });
    page.versions = [released("r-3", 3), released("r-2", 2)];
    page.currentReleaseId = "r-3";
    for (const n of [2, 3])
      state.answers[`r-${n}`] = answer("Text", {
        versionId: `r-${n}`,
        release: { number: n, label: null },
      });
    const older = draw({ at: "r-2", compare: null });
    expect(older).toContain("A newer release exists: v3.");
    expect(older).toContain('data-version-newer="r-3"');
    expect(draw({ at: "r-3", compare: null })).not.toContain(
      "A newer release exists"
    );
  });

  it("a draft offers Make release to whoever may edit, and only to them", () => {
    state.answers["v-7"] = answer("Draft text", { versionId: "v-7" });
    expect(draw({ at: "v-7", compare: null }, true)).toContain(
      'data-make-release="v-7"'
    );
    expect(draw({ at: "v-7", compare: null }, false)).not.toContain(
      "data-make-release"
    );
  });

  it("a ref naming no version says so, never shows the working copy", () => {
    state.errors["9"] = {
      message: "This document has no release 9.",
      data: { code: "NOT_FOUND" },
    };
    const html = draw({ at: "9", compare: null });
    expect(html).toContain('data-version-failed="missing"');
    expect(html).toContain(en["reading.missing"]);
    expect(html).toContain(en["reading.back"]);
  });

  it("compares: the counts first, the changes only on demand", () => {
    state.answers["r-1"] = answer("Price is 10.\n\nShip in May.", {
      versionId: "r-1",
      release: { number: 1, label: null },
    });
    state.answers.latest = answer("Price is 11.\n\nShip in May.", {
      isLatest: true,
      createdAt: null,
    });
    const html = draw({ at: null, compare: "r-1" });
    expect(html).toContain('data-version-reading="compare"');
    expect(html).toContain("Changes from release 1 to the working copy");
    expect(html).toContain("1 line added, 1 line removed");
    expect(html).toContain(en["compare.show"]);
    expect(html).not.toContain("data-text-diff");
  });

  it("two equal versions say they are the same", () => {
    state.answers["r-1"] = answer("Same", {
      versionId: "r-1",
      release: { number: 1, label: null },
    });
    state.answers.latest = answer("Same", { isLatest: true, createdAt: null });
    expect(draw({ at: null, compare: "r-1" })).toContain(en["compare.same"]);
  });
});

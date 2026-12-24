/**
 * The Versions section, rendered (react-dom/server) in every state: the
 * working copy first, releases newest first with their label and who released
 * them, "Show all revisions" closed by default, no release yet (the one-line
 * why), loading, failed (Try again), stale (the rows kept, said), Make
 * release only for whoever may edit, every version a door that names what it
 * opens, and French. A refusal of the release is the pod's reason under our
 * words.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createT } from "@synap-core/types/i18n";

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      documents: {
        versions: { list: { invalidate: () => undefined } },
        getAt: { invalidate: () => undefined },
      },
    }),
    documents: {
      versions: {
        promote: {
          useMutation: () => ({
            mutate: () => undefined,
            reset: () => undefined,
            isPending: false,
            error: null,
          }),
        },
      },
    },
  },
}));

import { TIME_CATALOGS, en, fr } from "./copy";
import { releaseFailure } from "./make-release";
import {
  VersionsSection,
  openRowName,
  type VersionsSectionProps,
} from "./versions-section";
import type { VersionsModel } from "./versions-model";
import { WORKING_COPY } from "./version-address";

const t = createT("en", TIME_CATALOGS);
const AGO = (mins: number) =>
  new Date(Date.now() - mins * 60_000).toISOString();
const ME = { kind: "person", name: "Antoine", you: true } as const;

const model: VersionsModel = {
  status: "ok",
  stale: false,
  retry: null,
  lastSaved: { id: "a-3", at: AGO(10) },
  current: { id: "r-2", number: 2, label: "Pricing agreed" },
  newerThanCurrent: true,
  releases: [
    {
      id: "r-2",
      number: 2,
      label: "Pricing agreed",
      by: ME,
      at: AGO(100),
      current: true,
      previousId: "r-1",
      previousNumber: 1,
    },
    {
      id: "r-1",
      number: 1,
      label: null,
      by: ME,
      at: AGO(300),
      current: false,
      previousId: null,
      previousNumber: null,
    },
  ],
  revisions: [],
  moreRevisions: false,
  nextReleaseNumber: 3,
};

function draw(over: Partial<VersionsSectionProps> = {}, tr = t) {
  return renderToStaticMarkup(
    <VersionsSection
      documentId="d-1"
      model={model}
      t={tr}
      locale="en"
      canRelease={false}
      reading={WORKING_COPY}
      capped
      onOpen={() => undefined}
      loadMore={() => undefined}
      loadingMore={false}
      landedId={null}
      onReleased={() => undefined}
      {...over}
    />
  );
}

describe("the Versions section", () => {
  it("draws the working copy first, then releases newest first", () => {
    const html = draw();
    expect(html).toContain('data-versions="ok"');
    const working = html.indexOf('data-version-row="working"');
    const two = html.indexOf('data-release-number="2"');
    const one = html.indexOf('data-release-number="1"');
    expect(working).toBeGreaterThan(-1);
    expect(two).toBeGreaterThan(working);
    expect(one).toBeGreaterThan(two);
    expect(html).toContain("Release 2 · Pricing agreed");
    expect(html).toContain(en["versions.working"]);
    expect(html).toContain(en["versions.working.mark"]);
    // "you" inside the sentence, never "You" (dogfood, 18 Dec 2026).
    expect(html).toContain("Released by you");
    expect(html).not.toContain("Released by You");
    // The current release says so in words, never a colour alone.
    expect(html).toContain("data-release-current");
    expect(html).toContain(en["versions.release.current"]);
  });

  it("each release's Compare says which release it compares (dogfood)", () => {
    const html = draw();
    expect(html).toContain('aria-label="Compare release 2 (Pricing agreed)"');
  });

  it("every version is a door that names what it opens; the one read is marked", () => {
    const html = draw({ reading: { at: "r-2", compare: null } });
    // The accessible name starts with the visible text, then says what it opens.
    expect(html).toMatch(
      /aria-label="[^"]+\. Read release 2 \(Pricing agreed\)"/
    );
    expect(html).toMatch(/aria-label="[^"]+\. Read the working copy"/);
    expect(html).toMatch(
      /aria-label="[^"]+\. Read release 2 \(Pricing agreed\)" aria-current="page"/
    );
    expect(html).toContain("data-release-compare");
  });

  it("drafts wait behind Show all revisions, closed by default", () => {
    const html = draw();
    expect(html).toContain('data-versions-part="revisions-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(en["versions.revisions.show"]);
    expect(html).not.toContain('data-versions-part="revisions"');
  });

  it("Make release is offered only to whoever may edit, on the working copy", () => {
    expect(draw()).not.toContain("data-make-release");
    const html = draw({ canRelease: true });
    expect(html).toContain('data-make-release="a-3"');
    expect(html).toContain('aria-label="Make release 3 from the working copy"');
  });

  it("no Make release when the last save is already a release, with the reason", () => {
    const html = draw({
      canRelease: true,
      model: { ...model, lastSaved: { id: "r-2", at: AGO(10) } },
    });
    expect(html).not.toContain("data-make-release");
    expect(html).toContain('data-release-already="r-2"');
    expect(html).toContain("This save is already release 2.");
  });

  it("caps the releases beside the feed and offers Show all", () => {
    const many: VersionsModel = {
      ...model,
      releases: [5, 4, 3, 2, 1].map((n) => ({
        ...model.releases[1]!,
        id: `r-${n}`,
        number: n,
        current: n === 5,
      })),
    };
    const capped = draw({ model: many });
    expect(capped).toContain('data-release-number="3"');
    expect(capped).not.toContain('data-release-number="2"');
    expect(capped).toContain("Show all 5 releases");
    expect(draw({ model: many, capped: false })).toContain(
      'data-release-number="1"'
    );
  });

  it("no release yet: says what a release is, and the working copy keeps Make release", () => {
    const html = draw({
      model: { ...model, releases: [], current: null, nextReleaseNumber: 1 },
      canRelease: true,
    });
    expect(html).toContain('data-versions-part="no-release"');
    expect(html).toContain(en["versions.none.title"]);
    expect(html).toContain(en["versions.none.body"]);
    expect(html).toContain("Make release 1 from the working copy");
  });

  it("loading keeps its shape; a failed read says so with Try again", () => {
    expect(draw({ model: { ...model, status: "loading" } })).toContain(
      'data-versions="loading"'
    );
    const failed = draw({
      model: { ...model, status: "failed", retry: () => undefined },
    });
    expect(failed).toContain('data-versions="failed"');
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(en.retry);
    expect(failed).not.toContain("Release 2");
  });

  it("stale keeps the rows read before, and says they may be out of date", () => {
    const html = draw({
      model: { ...model, stale: true, retry: () => undefined },
    });
    expect(html).toContain('data-versions-part="stale"');
    expect(html).toContain(en["versions.stale"]);
    expect(html).toContain("Release 2 · Pricing agreed");
  });

  it("speaks French", () => {
    const html = draw({ locale: "fr" }, createT("fr", TIME_CATALOGS));
    expect(html).toContain(fr["versions.working"]);
    expect(html).toContain("Version validée 2 · Pricing agreed");
    expect(html).not.toContain(en["versions.revisions.show"]);
  });
});

describe("a refused release", () => {
  it("says the pod's refusal under our words; any other failure says nothing was released", () => {
    expect(
      releaseFailure(
        {
          message:
            "Only an owner or admin of this document's space can make a release.",
          data: { code: "FORBIDDEN" },
        },
        t
      )
    ).toEqual({
      headline: en["release.refused"],
      detail:
        "Only an owner or admin of this document's space can make a release.",
    });
    expect(fr["release.refused"]).not.toBe(en["release.refused"]);
    expect(
      releaseFailure(
        { message: "boom", data: { code: "INTERNAL_SERVER_ERROR" } },
        t
      )
    ).toEqual({ headline: en["release.failed"], detail: null });
    expect(releaseFailure(null, t)).toBeNull();
  });
});

describe("a version row's accessible name", () => {
  it("starts with the visible text and then says what it opens", () => {
    const visible = "Release 2 · Pricing agreed";
    const name = openRowName(visible, "release 2 (Pricing agreed)", t);
    expect(name.startsWith(visible)).toBe(true);
    expect(name).toContain("Read release 2 (Pricing agreed)");
  });
});

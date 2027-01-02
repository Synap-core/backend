// @vitest-environment jsdom
/**
 * The versions as a column, newest first: a numbered circle per release with
 * its drafts folded under it, a dot per draft, a row for a change waiting on
 * the person. A row is one button: a press opens it inline (one at a time) to
 * its full message, Open and Compare. The release door shows only when there
 * is something to release and the pod lets this reader.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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
import type { WaitingFacts } from "./time-panel-model";
import { VersionHistory, type VersionHistoryProps } from "./version-history";
import { WORKING_COPY } from "./version-address";
import {
  versionsModel,
  type VersionListRow,
  type VersionsModel,
} from "./versions-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const AGO = (mins: number) =>
  new Date(Date.now() - mins * 60_000).toISOString();

function row(
  id: string,
  mins: number,
  over: Partial<VersionListRow> = {}
): VersionListRow {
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
    createdAt: AGO(mins),
    message: null,
    ...over,
  };
}

const R1 = row("r-1", 300, {
  kind: "release",
  releaseNumber: 1,
  label: "Pricing agreed",
  releasedBy: "u-1",
  releasedByName: "Antoine",
  releasedAt: AGO(290),
});

/** The model of `rows`, newest first, as the list answers them. */
function modelOf(rows: VersionListRow[], more = false): VersionsModel {
  const page = (versions: VersionListRow[]) => ({
    versions,
    nextCursor: more ? "next" : null,
    currentReleaseId: null,
  });
  return versionsModel(
    {
      releases: {
        status: "ok",
        pages: [page(rows.filter((r) => r.kind === "release"))],
      },
      all: { status: "ok", pages: [page(rows)] },
    },
    "u-1"
  );
}

const FULL = modelOf([
  row("a-1", 10, { message: "Prices updated" }),
  row("p-1", 60, {
    authorKind: "user",
    authorId: "u-1",
    authorName: "Antoine",
  }),
  R1,
]);

const WAITING: WaitingFacts = {
  id: "11111111-2222-4333-8444-555555555555",
  createdAt: AGO(2),
  heading: "Update the report",
  actor: { kind: "agent", name: "Claude", you: false },
  session: null,
};

let root: Root | null = null;
beforeEach(() => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function draw(over: Partial<VersionHistoryProps> = {}) {
  const onOpen = vi.fn();
  act(() =>
    root!.render(
      <VersionHistory
        documentId="d-1"
        model={FULL}
        waiting={[]}
        t={createT("en", TIME_CATALOGS)}
        locale="en"
        canRelease={false}
        reading={WORKING_COPY}
        onOpen={onOpen}
        loadMore={() => undefined}
        loadingMore={false}
        {...over}
      />
    )
  );
  return onOpen;
}

const marks = () =>
  [...document.querySelectorAll("[data-version-mark]")].map((el) =>
    el.getAttribute("data-version-mark")
  );
/** A row's face: the button whose text matches. */
const face = (text: RegExp) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
  ].find((b) => text.test(b.textContent ?? ""));
const click = (el: Element | null | undefined) =>
  act(() => (el as HTMLElement).click());
const q = (sel: string) => document.querySelector<HTMLButtonElement>(sel);

const R2 = row("r-2", 100, {
  kind: "release",
  releaseNumber: 2,
  releasedBy: "u-1",
  releasedAt: AGO(90),
});

describe("the version history", () => {
  it("draws newest first: the unreleased drafts, then each release", () => {
    draw();
    expect(marks()).toEqual(["draft", "draft", "release"]);
    expect(document.body.textContent).toContain(en["history.unreleased"]);
    expect(face(/Release 1 · Pricing agreed/)?.textContent).toContain("You");
    expect(face(/^Claude/)).toBeDefined();
    expect(document.querySelector("section ol")).not.toBeNull();
    expect(document.querySelector("section")?.getAttribute("aria-label")).toBe(
      en["line.label"]
    );
  });

  it("a release says its message in one line, and all of it once opened", () => {
    const model = modelOf([
      row("r-9", 5, {
        kind: "release",
        releaseNumber: 9,
        releasedBy: "u-1",
        releasedByName: "Antoine",
        releasedAt: AGO(4),
        message: "First line\nSecond line",
      }),
    ]);
    draw({ model });
    const rel = face(/Release 9/)!;
    expect(rel.getAttribute("aria-expanded")).toBe("false");
    expect(rel.querySelector(".line-clamp-1")).not.toBeNull();
    click(rel);
    expect(rel.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.querySelector("[data-version-card]")?.textContent
    ).toContain("Second line");
  });

  it("opens one row at a time", () => {
    draw();
    click(face(/^Claude/));
    click(face(/^You/));
    expect(document.querySelectorAll("[data-version-card]")).toHaveLength(1);
    expect(face(/^Claude/)?.getAttribute("aria-expanded")).toBe("false");
  });

  it("a release compares with the one before it", () => {
    const onOpen = draw({ model: modelOf([R2, R1]) });
    click(face(/^Release 2/));
    click(q('[data-version-compare-previous="r-2"]'));
    expect(onOpen).toHaveBeenLastCalledWith({ at: "r-2", compare: "r-1" });
    expect(q('[data-version-compare-previous="r-1"]')).toBeNull();
  });

  it("a press opens a draft: who, what changed, compare and open", () => {
    const onOpen = draw();
    click(face(/^Claude/));
    const card = document.querySelector("[data-version-card]")!;
    expect(card.textContent).toContain("Prices updated");
    click(q('[data-version-compare="a-1"]'));
    expect(onOpen).toHaveBeenLastCalledWith({ at: null, compare: "a-1" });
    click(q('[data-version-open="a-1"]'));
    expect(onOpen).toHaveBeenLastCalledWith({ at: "a-1", compare: null });
  });

  it("the version read wears a ring and the word Viewing", () => {
    draw({ reading: { at: "a-1", compare: null } });
    const mark = face(/^Claude/)!;
    expect(mark.getAttribute("aria-current")).toBe("page");
    expect(mark.textContent).toContain(en["history.viewing"]);
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });

  it("reading an older release: a row at the top opens the newer one", () => {
    const model = modelOf([R2, row("a-0", 200), R1]);
    draw({ model });
    expect(marks()).not.toContain("newer");
    draw({ model, reading: { at: "r-2", compare: null } });
    expect(marks()).not.toContain("newer");
    // The address may name the release by its number.
    const onOpen = draw({ model, reading: { at: "1", compare: null } });
    expect(marks()).toEqual(["newer", "release", "draft", "release"]);
    expect(document.body.textContent).toContain("A newer release exists: v2.");
    click(q('[data-version-newer="r-2"]'));
    expect(onOpen).toHaveBeenLastCalledWith({ at: "r-2", compare: null });
  });

  it("loading keeps its place; a failed read says so with Try again", () => {
    const retry = vi.fn();
    const empty = modelOf([]);
    draw({ model: { ...empty, status: "loading" } });
    expect(
      document.querySelector('[data-version-line="loading"]')
    ).not.toBeNull();
    draw({ model: { ...empty, status: "failed", retry } });
    expect(document.body.textContent).toContain(en["versions.failed"]);
    click(document.querySelector("button"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("stale keeps the rows and says they may be out of date", () => {
    draw({ model: { ...FULL, stale: true } });
    expect(marks()).toHaveLength(3);
    expect(document.body.textContent).toContain(en["versions.stale"]);
  });

  it("a waiting change is the first row, a door to its request", () => {
    draw({ waiting: [WAITING] });
    expect(marks()[0]).toBe("waiting");
    const row0 = document.querySelector('[data-version-mark="waiting"]')!;
    // It pulses only for who has not asked for less motion.
    expect(row0.innerHTML).toContain("motion-safe:animate-ping");
    expect(row0.textContent).toContain("Claude suggests a change");
    expect(row0.textContent).toContain("Update the report");
    expect(row0.querySelector("a")?.getAttribute("href")).toContain(
      `/proposal/${WAITING.id}`
    );
  });

  it("no hover-only information: no tooltip, no popover", () => {
    draw({ waiting: [WAITING] });
    expect(document.querySelector("[title]")).toBeNull();
    expect(document.querySelector("[aria-haspopup]")).toBeNull();
  });
});

describe("the release door", () => {
  it("shows only when the pod lets this reader and the last save is no release", () => {
    draw({ canRelease: false });
    expect(document.querySelector("[data-make-release]")).toBeNull();
    draw({ canRelease: true });
    expect(
      document
        .querySelector('[data-make-release="a-1"]')
        ?.getAttribute("aria-label")
    ).toBe("Make release 2 from the last saved version");
    draw({ canRelease: true, model: modelOf([R1, row("a-0", 400)]) });
    expect(document.querySelector("[data-make-release]")).toBeNull();
  });

  it("stands right under a waiting change, above the history", () => {
    draw({ canRelease: true, waiting: [WAITING] });
    const all = [
      ...document.querySelectorAll("[data-version-mark], [data-make-release]"),
    ];
    expect(all[0]?.getAttribute("data-version-mark")).toBe("waiting");
    expect(all[1]?.hasAttribute("data-make-release")).toBe(true);
    expect(all[2]?.getAttribute("data-version-mark")).toBe("draft");
  });
});

describe("the first version", () => {
  const one = modelOf([row("a-1", 10)]);

  it("is one quiet row with its line", () => {
    draw({ model: one });
    expect(marks()).toEqual(["draft"]);
    expect(document.body.textContent).toContain(en["line.first"]);
    expect(document.querySelector("[data-make-release]")).toBeNull();
  });

  it("invites who may release to make the first one, in words", () => {
    draw({ model: one, canRelease: true });
    expect(document.querySelector("[data-make-release]")?.textContent).toBe(
      en["release.make"]
    );
    expect(document.body.textContent).not.toContain(en["line.first"]);
  });

  it("no version and nothing waiting says so", () => {
    draw({ model: modelOf([]) });
    expect(document.body.textContent).toContain(en["chip.none"]);
  });
});

describe("a long history", () => {
  // Three drafts between release 1 and release 2, and seven after.
  const long = modelOf(
    [
      ...Array.from({ length: 7 }, (_, i) => row(`u-${i}`, 10 + i)),
      R2,
      ...Array.from({ length: 3 }, (_, i) => row(`b-${i}`, 120 + i)),
      R1,
    ],
    true
  );

  it("folds the drafts under their release, one row that opens and closes", () => {
    draw({ model: long });
    const fold = face(/3 drafts/)!;
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(marks().filter((m) => m === "draft")).toHaveLength(5);
    click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(marks().filter((m) => m === "draft")).toHaveLength(8);
    click(fold);
    expect(marks().filter((m) => m === "draft")).toHaveLength(5);
  });

  it("the older unreleased drafts fold behind one row too", () => {
    draw({ model: long });
    expect(face(/2 drafts/)).toBeDefined();
  });

  it("never hides the version being read", () => {
    draw({ model: long, reading: { at: "b-1", compare: null } });
    expect(face(/3 drafts/)?.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('[aria-current="page"]')).not.toBeNull();
    draw({ model: long, reading: { at: "u-6", compare: null } });
    expect(face(/2 drafts/)?.getAttribute("aria-expanded")).toBe("true");
  });

  it("older rows load from the button at the bottom", () => {
    const loadMore = vi.fn();
    draw({ model: long, loadMore });
    expect(marks().at(-1)).toBe("gap");
    click(q('[data-version-line-part="older"]'));
    expect(loadMore).toHaveBeenCalledTimes(1);
    draw({ model: long, loadMore, loadingMore: true });
    expect(
      q('[data-version-line-part="older"]')?.getAttribute("aria-disabled")
    ).toBe("true");
  });
});

describe("in French", () => {
  it("speaks French", () => {
    draw({
      t: createT("fr", TIME_CATALOGS),
      locale: "fr",
      model: modelOf([row("a-1", 10)]),
    });
    expect(document.body.textContent).toContain(fr["line.first"]);
    expect(document.body.textContent).toContain(fr["history.unreleased"]);
  });
});

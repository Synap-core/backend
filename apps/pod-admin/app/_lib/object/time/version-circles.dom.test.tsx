// @vitest-environment jsdom
/**
 * The versions as one line of marks: a numbered circle per release, a dot per
 * draft whose icon says who saved it, a ring for a change waiting on the
 * person; each mark a button named in words. A press opens its card (who,
 * when, what changed) with Compare with now and Open this version. The
 * release flag shows only when there is something to release and the pod lets
 * this reader; before a first release it is a button in words.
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
import { VersionCircles, type VersionCirclesProps } from "./version-circles";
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

function draw(over: Partial<VersionCirclesProps> = {}) {
  const onOpen = vi.fn();
  act(() =>
    root!.render(
      <VersionCircles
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
const button = (name: RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    name.test(b.getAttribute("aria-label") ?? "")
  );

describe("the version line", () => {
  it("draws oldest to newest, each mark a button named in words", () => {
    draw();
    expect(marks()).toEqual(["release", "draft", "draft"]);
    expect(
      button(/^Release 1 · Pricing agreed, released by you, /)?.textContent
    ).toBe("1");
    expect(button(/^Version by you, /)).toBeDefined();
    expect(button(/^Version by Claude \(agent\), /)).toBeDefined();
  });

  it("a release compares with the one before it", () => {
    const R2 = row("r-2", 100, {
      kind: "release",
      releaseNumber: 2,
      releasedBy: "u-1",
      releasedAt: AGO(90),
    });
    const onOpen = draw({ model: modelOf([R2, R1]) });
    act(() => button(/^Release 2, /)!.click());
    act(() =>
      document
        .querySelector<HTMLButtonElement>(
          '[data-version-compare-previous="r-2"]'
        )!
        .click()
    );
    expect(onOpen).toHaveBeenLastCalledWith({ at: "r-2", compare: "r-1" });
  });

  it("reading an older release: one more mark after it opens the newer one", () => {
    const R2 = row("r-2", 100, {
      kind: "release",
      releaseNumber: 2,
      releasedBy: "u-1",
      releasedAt: AGO(90),
    });
    const model = modelOf([R2, row("a-0", 200), R1]);
    draw({ model });
    expect(marks()).toEqual(["release", "draft", "release"]);
    draw({ model, reading: { at: "r-2", compare: null } });
    expect(marks()).toEqual(["release", "draft", "release"]);
    // The address may name the release by its number.
    const onOpen = draw({ model, reading: { at: "1", compare: null } });
    expect(marks()).toEqual(["release", "newer", "draft", "release"]);
    act(() => button(/^A newer release exists: v2\.$/)!.click());
    act(() =>
      document
        .querySelector<HTMLButtonElement>('[data-version-newer="r-2"]')!
        .click()
    );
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
    act(() => document.querySelector<HTMLButtonElement>("button")!.click());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("stale keeps the marks and says they may be out of date", () => {
    draw({ model: { ...FULL, stale: true } });
    expect(marks()).toHaveLength(3);
    expect(document.body.textContent).toContain(en["versions.stale"]);
  });

  it("a press opens the card: who, what changed, compare and open", () => {
    const onOpen = draw();
    act(() => button(/^Version by Claude/)!.click());
    const card = document.querySelector("[data-version-card]")!;
    expect(card.textContent).toContain("Claude");
    expect(card.textContent).toContain("Prices updated");
    act(() =>
      document
        .querySelector<HTMLButtonElement>('[data-version-compare="a-1"]')!
        .click()
    );
    expect(onOpen).toHaveBeenLastCalledWith({ at: null, compare: "a-1" });
  });

  it("Open this version opens it, and the version read is marked", () => {
    const onOpen = draw({ reading: { at: "a-1", compare: null } });
    const mark = button(/^Version by Claude/)!;
    expect(mark.getAttribute("aria-current")).toBe("page");
    act(() => mark.click());
    act(() =>
      document
        .querySelector<HTMLButtonElement>('[data-version-open="a-1"]')!
        .click()
    );
    expect(onOpen).toHaveBeenLastCalledWith({ at: "a-1", compare: null });
  });

  it("a waiting change is a ring at the end, a door to its request", () => {
    draw({ waiting: [WAITING] });
    expect(marks().at(-1)).toBe("waiting");
    const ring = button(/^A change from Claude waits for you$/)!;
    // It pulses only for who has not asked for less motion.
    expect(ring.innerHTML).toContain("motion-safe:animate-ping");
    act(() => ring.click());
    const card = document.querySelector("[data-version-card]")!;
    expect(card.textContent).toContain("Update the report");
    expect(card.querySelector("a")?.getAttribute("href")).toContain(
      `/proposal/${WAITING.id}`
    );
  });
});

describe("the release flag", () => {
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
});

describe("the first version", () => {
  const one = modelOf([row("a-1", 10)]);

  it("is one quiet circle with a faint line", () => {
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
  const long = modelOf(
    Array.from({ length: 12 }, (_, i) => row(`a-${i}`, 10 + i)),
    true
  );

  it("folds older drafts behind a mark that opens and closes them", () => {
    draw({ model: long });
    expect(marks()).toEqual(["gap", "more", ...Array(5).fill("draft")]);
    act(() => button(/^Show 7 more versions$/)!.click());
    expect(marks()).toHaveLength(14);
    const close = button(/^Show fewer versions$/)!;
    expect(close.getAttribute("aria-expanded")).toBe("true");
    act(() => close.click());
    expect(marks()).toHaveLength(7);
  });

  it("never hides the version being read", () => {
    draw({ model: long, reading: { at: "a-11", compare: null } });
    expect(document.querySelector('[aria-current="page"]')).not.toBeNull();
  });

  it("older rows load from the gap", () => {
    const loadMore = vi.fn();
    draw({ model: long, loadMore });
    act(() => button(/^Load older revisions$/)!.click());
    expect(loadMore).toHaveBeenCalledTimes(1);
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
  });
});

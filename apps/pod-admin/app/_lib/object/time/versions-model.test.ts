/**
 * A document's versions as its panel shows them: releases first by number
 * (none dropped by a page of drafts), the current one marked, every version
 * on one line oldest first, the next release number said ahead, where they
 * stand for the page's chip,
 * and a failed read kept apart from loading and from stale data.
 */
import { describe, expect, it } from "vitest";
import {
  chipState,
  groupHistory,
  UNRELEASED_SHOWN,
  readingOn,
  versionsModel,
  type LineMark,
  type VersionListPage,
  type VersionListRow,
  type VersionsRead,
} from "./versions-model";

const at = (mins: number) =>
  new Date(Date.UTC(2026, 11, 1, 12, 0) - mins * 60_000).toISOString();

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
    authorKind: "user",
    authorId: "u-1",
    authorName: "Antoine",
    createdAt: at(mins),
    message: null,
    ...over,
  };
}

const release = (id: string, mins: number, n: number, label?: string) =>
  row(id, mins, {
    kind: "release",
    releaseNumber: n,
    label: label ?? null,
    releasedBy: "u-1",
    releasedByName: "Antoine",
    releasedAt: at(mins - 1),
  });

const agent = (id: string, mins: number, agentId = "ag-1") =>
  row(id, mins, { authorKind: "ai", authorId: agentId, authorName: "Claude" });

const page = (
  versions: VersionListRow[],
  currentReleaseId: string | null,
  nextCursor: string | null = null
): VersionListPage => ({ versions, nextCursor, currentReleaseId });

const ok = (...pages: VersionListPage[]): VersionsRead => ({
  status: "ok",
  pages,
});

describe("the version a page reads, among the others", () => {
  const r1 = release("r-1", 300, 1, "Pricing agreed");
  const r2 = release("r-2", 100, 2);
  const rows = [agent("a-3", 10), r2, row("d-1", 200), r1, row("d-0", 400)];
  const m = versionsModel(
    { releases: ok(page([r2, r1], "r-2")), all: ok(page(rows, "r-2")) },
    null
  );
  const newerThan = (at: string | null) =>
    readingOn(m, at)?.newer?.number ?? null;

  it("an older release, by id, number or label, has a newer one", () => {
    for (const at of ["r-1", "1", "Pricing agreed"]) {
      expect(readingOn(m, at)).toMatchObject({ id: "r-1" });
      expect(newerThan(at)).toBe(2);
    }
  });

  it("the document's release has none, however it is named", () => {
    for (const at of ["r-2", "2", "released"]) {
      expect(readingOn(m, at)).toMatchObject({ id: "r-2", newer: null });
    }
  });

  it("a draft: only when the release came after it", () => {
    expect(newerThan("d-0")).toBe(2);
    expect(newerThan("d-1")).toBe(2);
    expect(newerThan("a-3")).toBeNull();
  });

  it("claims nothing of the working copy or of a version it does not hold", () => {
    expect(readingOn(m, null)).toBeNull();
    expect(readingOn(m, "unknown")).toBeNull();
    expect(readingOn({ ...m, status: "loading" }, "r-1")).toBeNull();
  });
});

describe("the versions model", () => {
  const r1 = release("r-1", 300, 1);
  const r2 = release("r-2", 100, 2, "Pricing agreed");
  const all = [agent("a-3", 10), agent("a-2", 20), row("d-1", 50), r2, r1];

  it("lists releases newest number first, the current one marked, its predecessor named", () => {
    const m = versionsModel(
      { releases: ok(page([r1, r2], "r-2")), all: ok(page(all, "r-2")) },
      "u-1"
    );
    expect(m.status).toBe("ok");
    expect(m.releases.map((r) => r.number)).toEqual([2, 1]);
    expect(m.releases[0]).toMatchObject({
      label: "Pricing agreed",
      current: true,
      previousId: "r-1",
      previousNumber: 1,
    });
    expect(m.releases[0]!.by).toMatchObject({ kind: "person", you: true });
    expect(m.nextReleaseNumber).toBe(3);
  });

  it("puts every version on one line, oldest first, with what its save changed", () => {
    const said = { ...r2, message: " Prices updated " };
    const m = versionsModel(
      {
        releases: ok(page([said, r1], "r-2")),
        all: ok(page([agent("a-3", 10), agent("a-2", 20), said, r1], "r-2")),
      },
      null
    );
    expect(m.lastSaved).toEqual({ id: "a-3", at: at(10) });
    expect(m.line.map((l) => `${l.kind}:${l.id}`)).toEqual([
      "release:r-1",
      "release:r-2",
      "draft:a-2",
      "draft:a-3",
    ]);
    expect(m.line[1]).toMatchObject({
      message: "Prices updated",
      release: { number: 2, label: "Pricing agreed" },
    });
  });

  it("an old draft released later keeps its place in time", () => {
    const late = { ...release("r-3", 200, 3), releasedAt: at(1) };
    const m = versionsModel(
      {
        releases: ok(page([late, r2, r1], "r-3")),
        all: ok(page([r2, late, r1], "r-3")),
      },
      null
    );
    expect(m.line.map((l) => l.id)).toEqual(["r-1", "r-3", "r-2"]);
  });

  it("keeps releases a page of drafts does not reach", () => {
    // The `all` page holds only drafts; the release read still has both.
    const m = versionsModel(
      {
        releases: ok(page([r2, r1], "r-2")),
        all: ok(page([agent("a-9", 1)], "r-2", "a-9")),
      },
      null
    );
    expect(m.releases).toHaveLength(2);
    // On the line: the older releases, the gap of unread rows, then the rows.
    expect(m.line.map((l) => l.id)).toEqual(["r-1", "r-2", "gap", "a-9"]);
  });

  it("no release yet: number 1 comes next, nothing is current", () => {
    const m = versionsModel(
      { releases: ok(page([], null)), all: ok(page([row("d-1", 5)], null)) },
      null
    );
    expect(m.releases).toEqual([]);
    expect(m.nextReleaseNumber).toBe(1);
  });

  it("loading until both reads answer; failed with a retry; stale keeps the rows", () => {
    let retried = 0;
    const failed: VersionsRead = {
      status: "failed",
      retry: () => (retried += 1),
      pages: null,
    };
    expect(
      versionsModel(
        { releases: { status: "loading" }, all: ok(page(all, null)) },
        null
      ).status
    ).toBe("loading");
    const f = versionsModel(
      { releases: failed, all: ok(page(all, null)) },
      null
    );
    expect(f.status).toBe("failed");
    f.retry?.();
    expect(retried).toBe(1);
    const stale = versionsModel(
      {
        releases: { ...failed, pages: [page([r2], "r-2")] },
        all: ok(page(all, "r-2")),
      },
      null
    );
    expect(stale.status).toBe("ok");
    expect(stale.stale).toBe(true);
    expect(stale.releases).toHaveLength(1);
  });
});

describe("grouping the history, newest first", () => {
  const draft = (id: string): LineMark => ({
    kind: "draft",
    id,
    at: at(100),
    actor: { kind: "agent", name: "Claude", you: false },
    message: null,
  });
  const release = (id: string, n: number): LineMark => ({
    kind: "release",
    id,
    message: null,
    release: {
      id,
      number: n,
      label: null,
      by: { kind: "person", name: "Antoine", you: false },
      at: at(100),
      current: false,
      previousId: null,
      previousNumber: null,
    },
  });
  // Oldest first, as the model holds it.
  const line: LineMark[] = [
    draft("d-1"),
    release("r-1", 1),
    draft("d-2"),
    draft("d-3"),
    release("r-2", 2),
    draft("d-4"),
  ];

  it("puts the drafts since the last release first, then each release", () => {
    const out = groupHistory(line, null);
    expect(out.unreleased.shown.map((d) => d.id)).toEqual(["d-4"]);
    expect(out.groups.map((g) => g.id)).toEqual(["r-2", "r-1"]);
    expect(out.groups[0]!.drafts.map((d) => d.id)).toEqual(["d-3", "d-2"]);
    expect(out.groups[1]!.drafts.map((d) => d.id)).toEqual(["d-1"]);
    expect(out.older).toBe(false);
  });

  it("opens the group that holds the version read, and only it", () => {
    const out = groupHistory(line, "d-2");
    expect(out.groups.map((g) => g.open)).toEqual([true, false]);
    expect(groupHistory(line, "r-2").groups.some((g) => g.open)).toBe(false);
  });

  it("says when older rows are not read yet", () => {
    expect(
      groupHistory([{ kind: "gap", id: "gap" }, ...line], null).older
    ).toBe(true);
  });

  it("folds unreleased drafts past the shown ones behind one row", () => {
    const many = Array.from({ length: UNRELEASED_SHOWN + 3 }, (_, i) =>
      draft(`u-${i}`)
    );
    const out = groupHistory(many, "u-0");
    // Newest is the last of the line.
    expect(out.unreleased.shown[0]!.id).toBe(`u-${UNRELEASED_SHOWN + 2}`);
    expect(out.unreleased.shown).toHaveLength(UNRELEASED_SHOWN);
    expect(out.unreleased.folded).toHaveLength(3);
    expect(out.unreleased.open).toBe(true);
  });

  it("draws a fold of one draft whole", () => {
    const out = groupHistory(
      Array.from({ length: UNRELEASED_SHOWN + 1 }, (_, i) => draft(`u-${i}`)),
      null
    );
    expect(out.unreleased.folded).toHaveLength(0);
    expect(out.unreleased.shown).toHaveLength(UNRELEASED_SHOWN + 1);
  });
});

describe("where the versions stand, for the page's chip", () => {
  const model = (rows: VersionListRow[], current: string | null = null) =>
    versionsModel(
      {
        releases: ok(
          page(
            rows.filter((r) => r.kind === "release"),
            current
          )
        ),
        all: ok(page(rows, current)),
      },
      null
    );

  it("unread until the reads answer", () => {
    const loading: VersionsRead = { status: "loading" };
    const m = versionsModel({ releases: loading, all: loading }, null);
    expect(chipState(m, true)).toEqual({ kind: "unread" });
  });

  it("nothing saved, or no release: only who may release is invited", () => {
    expect(chipState(model([]), true)).toEqual({ kind: "none" });
    const drafts = model([agent("a-1", 5)]);
    expect(chipState(drafts, true)).toEqual({ kind: "unreleased" });
    expect(chipState(drafts, false)).toEqual({ kind: "draft" });
  });

  it("a release, with only the agents' drafts saved after the last one", () => {
    const rows = [
      agent("a-3", 1),
      row("d-1", 2),
      release("r-2", 3, 2),
      agent("a-1", 4),
      release("r-1", 5, 1),
    ];
    const s = chipState(model(rows, "r-2"), false);
    expect(s.kind === "release" && s.release.number).toBe(2);
    expect(s.kind === "release" && s.drafts.map((d) => d.id)).toEqual(["a-3"]);
    // The release the document points at, not simply the highest number.
    const older = chipState(model(rows, "r-1"), false);
    expect(older.kind === "release" && older.release.number).toBe(1);
  });
});

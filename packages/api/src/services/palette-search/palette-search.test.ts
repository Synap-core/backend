/**
 * `paletteSearch` with its reads stood in (the database floor has its own
 * PGlite test). Each row rules out a wrong outcome:
 *  - failed vs empty: an index that threw is `failed` and `nothingMatched`
 *    stays false; an index that found nothing, with every source read, is
 *    `nothingMatched` (rules out "a down engine reads as no results");
 *  - a find catalog that errored is `partial`, not silence;
 *  - the sources run together (rules out "the find waits for the index");
 *  - score floor: a hit whose words match nothing is dropped, however the
 *    index ranked it (rules out "the index's rank alone admits a row");
 *  - top: the best row is pinned only when good enough;
 *  - the floor is asked for every index hit, and what it drops never shows;
 *  - project narrowing is INSIDE the index query (workspaceIds), and a project
 *    read takes the wider page;
 *  - the kind words are taken out of the search ("whiteboards road": the view
 *    filter and the word "road"), and a bare kind browses with `*`;
 *  - explicit kinds skip the finds;
 *  - counts: a named kind gets its matches after both floors, from the one
 *    index read (rules out "the engine's total, hidden rows included"); a
 *    kind not named gets none; a failed or cut-off read leaves `count` out
 *    (rules out "unread shown as 0");
 *  - the grammar (lane C2): a `status:` / `tag:` filter narrows INSIDE the
 *    index query (rules out "filtered after the floor, a short page") and
 *    the finds, which cannot apply it, are `skipped` (rules out "unfiltered
 *    rows"); a `-word` goes to the index and lifts no row (rules out "the
 *    excluded word scored as wanted"), and the finds still answer without
 *    the rows that carry it (rules out "a `-word` hides the playbooks,
 *    sessions and goals"); a quoted phrase is one phrase, never kind words,
 *    and the finds read it as their words; an all-negative query searches
 *    nothing (rules out "the whole index minus a word").
 */
import { describe, expect, it } from "vitest";
import type { Principal } from "../../access/door.js";
import {
  hitWorkspaceId,
  paletteSearch,
  type IndexHit,
  type PaletteDeps,
} from "./palette-search.js";

const P: Principal = { userId: "u1", grant: null };
const SPACE = "11111111-1111-4111-8111-111111111111";

const hit = (
  id: string,
  collection: string,
  title: string,
  textMatch = 100,
  extra: Record<string, unknown> = {}
): IndexHit =>
  ({
    id,
    collection,
    textMatch,
    document: { id, title, name: title, workspaceId: SPACE, ...extra },
  }) as IndexHit;

function deps(over: Partial<PaletteDeps> = {}) {
  const calls = {
    index: [] as Array<Parameters<PaletteDeps["index"]>[0]>,
    find: [] as unknown[],
    floor: [] as IndexHit[][],
  };
  const d: PaletteDeps = {
    kindCatalog: async () => [
      { slug: "finding", displayName: "Finding", plural: "Findings" },
      { slug: "task", displayName: "Task" },
    ],
    index: async () => {
      return { results: [], found: 0, searchTimeMs: 1 };
    },
    find: async () => {
      return {
        ok: true,
        result: { skills: { matches: [] }, sessions: { matches: [] } },
      } as never;
    },
    spaces: async () => [],
    site: async () => null,
    floor: async (_p, hits) => {
      calls.floor.push(hits);
      return hits;
    },
    ...over,
  };
  // Record the asks of a stood-in read too, so a test that overrides one
  // still sees what the door asked it.
  const realIndex = d.index;
  d.index = async (args) => {
    calls.index.push(args);
    return realIndex(args);
  };
  const realFind = d.find;
  d.find = async (args) => {
    calls.find.push(args);
    return realFind(args);
  };
  return { d, calls };
}

const space = { kind: "space", workspaceId: SPACE } as const;

describe("failed versus empty", () => {
  it("an index that threw is failed, and nothing matched is not claimed", async () => {
    const { d } = deps({
      index: async () => {
        throw new Error("typesense down");
      },
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.sources.find((s) => s.source === "index")).toMatchObject({
      state: "failed",
      error: "typesense down",
    });
    expect(a.nothingMatched).toBe(false);
  });

  it("every source read and nothing found is nothingMatched", async () => {
    const { d } = deps();
    const a = await paletteSearch(P, { query: "zzzz", scope: space }, d);
    expect(a.sources.map((s) => s.state)).toEqual(["ok", "ok", "ok"]);
    expect(a.nothingMatched).toBe(true);
    expect(a.rows).toEqual([]);
  });

  it("collections the index refused are partial, all refused is failed; a failed floor is failed", async () => {
    const some = deps({
      index: async () => ({
        results: [hit("a", "entities", "Acme")],
        found: 1,
        searchTimeMs: 1,
        failedCollections: [{ collection: "views", error: "no field" }],
      }),
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, some.d);
    expect(a.sources.find((s) => s.source === "index")?.state).toBe("partial");
    expect(a.rows.map((r) => r.id)).toEqual(["a"]);

    const all = deps({
      index: async () => ({
        results: [],
        found: 0,
        searchTimeMs: 1,
        failedCollections: ["entities", "documents", "views", "channels"].map(
          (collection) => ({ collection, error: "down" })
        ),
      }),
    });
    const b = await paletteSearch(P, { query: "acme", scope: space }, all.d);
    expect(b.sources.find((s) => s.source === "index")?.state).toBe("failed");
    expect(b.nothingMatched).toBe(false);

    const floorDown = deps({
      index: async () => ({
        results: [hit("a", "entities", "Acme")],
        found: 1,
        searchTimeMs: 1,
      }),
      floor: async () => {
        throw new Error("db down");
      },
    });
    const c = await paletteSearch(
      P,
      { query: "acme", scope: space },
      floorDown.d
    );
    expect(c.sources.find((s) => s.source === "index")?.state).toBe("failed");
    expect(c.rows).toEqual([]);
    expect(c.nothingMatched).toBe(false);
  });

  it("a find catalog that errored is partial, the others still answer", async () => {
    const { d } = deps({
      find: async () =>
        ({
          ok: true,
          result: {
            skills: { error: "boom" },
            goals: {
              matches: [
                {
                  kind: "goal",
                  id: "g1",
                  title: "Acme launch",
                  why: null,
                  workspaceId: null,
                  score: 3,
                  confidence: 1,
                  termCoverage: { hit: 1, of: 1 },
                },
              ],
            },
          },
        }) as never,
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.sources.find((s) => s.source === "find")).toMatchObject({
      state: "partial",
      error: "boom",
    });
    expect(a.rows.map((r) => r.id)).toEqual(["g1"]);
  });
});

describe("one read: sources together, one score, a floor", () => {
  it("starts the index and the find before either finishes", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { d } = deps({
      index: async () => {
        order.push("index:start");
        await gate;
        order.push("index:end");
        return { results: [], found: 0, searchTimeMs: 1 };
      },
      find: async () => {
        order.push("find:start");
        release();
        return { ok: true, result: {} } as never;
      },
    });
    await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(order.slice(0, 2)).toEqual(["index:start", "find:start"]);
  });

  it("drops a hit whose words match nothing, even the index's best; pins a good top", async () => {
    const { d } = deps({
      index: async () => ({
        results: [
          hit("good", "entities", "Acme Corp", 900),
          hit("junk", "entities", "Zebra herd", 800),
        ],
        found: 2,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.rows.map((r) => r.id)).toEqual(["good"]);
    expect(a.top?.id).toBe("good");
    expect(a.rows[0]!.score).toBeGreaterThan(0.5);
    expect(a.rows[0]!.score).toBeLessThanOrEqual(1);
  });

  it("forgives one typo, and a body match passes below a title match", async () => {
    const { d } = deps({
      index: async () => ({
        results: [
          hit("typo", "entities", "Acme Corp", 500),
          hit("body", "entities", "Quarterly notes", 400),
        ].map((h2, i) =>
          i === 1
            ? ({
                ...h2,
                highlights: [
                  { field: "content", snippet: "about <mark>acme</mark> deal" },
                ],
              } as IndexHit)
            : h2
        ),
        found: 2,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(P, { query: "acem", scope: space }, d);
    const ids = a.rows.map((r) => r.id);
    expect(ids[0]).toBe("typo");
    // The body match passes the floor too, under the title match.
    expect(ids).toContain("body");
  });

  it("asks the floor for every index hit; what it drops never shows", async () => {
    const { d, calls } = deps({
      index: async () => ({
        results: [hit("a", "entities", "Acme"), hit("b", "documents", "Acme")],
        found: 2,
        searchTimeMs: 1,
      }),
      floor: async (_p, hits) => hits.filter((h2) => h2.id === "a"),
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.rows.map((r) => r.id)).toEqual(["a"]);
    expect(calls.index).toHaveLength(1);
  });

  it("the same thing found twice is one row", async () => {
    const { d } = deps({
      index: async () => ({
        results: [hit("g1", "entities", "Acme launch")],
        found: 1,
        searchTimeMs: 1,
      }),
      find: async () =>
        ({
          ok: true,
          result: {
            goals: {
              matches: [
                {
                  kind: "goal",
                  id: "g1",
                  title: "Acme launch",
                  why: null,
                  workspaceId: null,
                  score: 3,
                  confidence: 1,
                  termCoverage: { hit: 1, of: 1 },
                },
              ],
            },
          },
        }) as never,
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.rows.map((r) => r.id)).toEqual(["g1"]);
  });
});

describe("the lens", () => {
  it("a project narrows INSIDE the index query and reads the wider page", async () => {
    const { d, calls } = deps();
    await paletteSearch(
      P,
      {
        query: "acme",
        limit: 5,
        scope: {
          kind: "project",
          projectId: "p",
          spaceIds: [SPACE],
          limited: false,
          lens: SPACE,
        },
      },
      d
    );
    expect(calls.index[0]).toMatchObject({
      workspaceIds: [SPACE],
      limit: 100,
    });
    expect(calls.index[0]).not.toHaveProperty("workspaceId");
    expect((calls.find[0] as { objectScope?: unknown }).objectScope).toEqual({
      workspaceIds: [SPACE],
      projectId: "p",
      recordsInSpacesOnly: false,
    });
  });

  it("a space names its space; the pod names none", async () => {
    const s = deps();
    await paletteSearch(P, { query: "acme", scope: space }, s.d);
    expect(s.calls.index[0]).toMatchObject({ workspaceId: SPACE });
    const p = deps();
    await paletteSearch(P, { query: "acme", scope: { kind: "pod" } }, p.d);
    expect(p.calls.index[0]).not.toHaveProperty("workspaceId");
    expect(p.calls.index[0]).not.toHaveProperty("workspaceIds");
  });
});

describe("the kind words", () => {
  it("takes the view type out of the words and filters views by it", async () => {
    const { d, calls } = deps();
    const a = await paletteSearch(
      P,
      { query: "whiteboards road", scope: space },
      d
    );
    expect(calls.index[0]).toMatchObject({
      query: "road",
      collections: ["views"],
      viewTypes: ["whiteboard"],
    });
    expect(a.understood).toMatchObject({
      viewTypes: ["whiteboard"],
      rest: "road",
    });
  });

  it("a bare kind browses the index with * and scores the rows above the floor; no find", async () => {
    const { d, calls } = deps({
      index: async () => ({
        results: [
          hit("f1", "entities", "Anything at all", 100, {
            entityType: "finding",
          }),
        ],
        found: 1,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(P, { query: "findings", scope: space }, d);
    expect(calls.index[0]).toMatchObject({
      query: "*",
      collections: ["entities"],
      entityTypes: ["finding"],
    });
    expect(calls.find).toHaveLength(0);
    expect(a.rows.map((r) => r.id)).toEqual(["f1"]);
    // The named kind carries its count: the one finding the index matched.
    expect(a.kinds).toEqual([
      { slug: "finding", name: "Findings", score: 1, count: 1 },
    ]);
    expect(a.sources.find((s) => s.source === "find")?.state).toBe("skipped");
  });

  it("a typed start of a kind name offers the kind row", async () => {
    const { d } = deps();
    const a = await paletteSearch(P, { query: "find", scope: space }, d);
    expect(a.kinds).toEqual([
      { slug: "finding", name: "Findings", score: 0.8 },
    ]);
    expect(a.nothingMatched).toBe(false);
  });

  it("explicit kinds are used as given, and skip the finds", async () => {
    const { d, calls } = deps();
    await paletteSearch(P, { query: "acme", kinds: ["task"], scope: space }, d);
    expect(calls.index[0]).toMatchObject({
      query: "acme",
      entityTypes: ["task"],
    });
    expect(calls.find).toHaveLength(0);
  });

  it("a failed kind catalog is failed, and the view words still work", async () => {
    const { d } = deps({
      kindCatalog: async () => {
        throw new Error("profiles down");
      },
    });
    const a = await paletteSearch(P, { query: "kanban", scope: space }, d);
    expect(a.sources.find((s) => s.source === "kinds")?.state).toBe("failed");
    expect(a.understood.viewTypes).toEqual(["kanban"]);
  });
});

describe("an index hit's space", () => {
  it("a pod-wide row is in no space, whatever the index stores for it", () => {
    expect(hitWorkspaceId({ workspaceId: "__pod_wide__" })).toBeNull();
    expect(hitWorkspaceId({ workspaceId: SPACE })).toBe(SPACE);
    expect(hitWorkspaceId({})).toBeNull();
    expect(hitWorkspaceId(undefined)).toBeNull();
  });

  it("the row shows no space for a pod-wide hit", async () => {
    const { d } = deps({
      index: async () => ({
        results: [
          hit("d1", "documents", "Acme memo", 100, {
            workspaceId: "__pod_wide__",
          }),
        ],
        found: 1,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.rows[0]!.workspaceId).toBeNull();
  });
});

describe("the grammar: filters, phrases, exclusions (lane C2)", () => {
  it("a status filter narrows INSIDE the index query, to the collections that hold it; the finds are skipped", async () => {
    const { d, calls } = deps({
      index: async () => ({
        results: [hit("a", "entities", "Acme launch")],
        found: 1,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(
      P,
      { query: "acme status:open -tag:old", scope: space },
      d
    );
    expect(calls.index[0]).toMatchObject({
      query: "acme",
      collections: ["entities"],
      status: ["open"],
      excludeTags: ["old"],
    });
    // The floor reads what the filtered index answered.
    expect(calls.floor[0]!.map((h) => h.id)).toEqual(["a"]);
    expect(a.rows.map((r) => r.id)).toEqual(["a"]);
    expect(calls.find).toHaveLength(0);
    expect(a.sources.find((s) => s.source === "find")?.state).toBe("skipped");
    expect(a.understood).toMatchObject({
      rest: "acme",
      filters: { status: ["open"], tags: [] },
      excludeFilters: { status: [], tags: ["old"] },
    });
  });

  it("a kind and a filter with no words browse the filtered kind", async () => {
    const { d, calls } = deps({
      index: async () => ({
        results: [hit("t1", "entities", "Anything at all")],
        found: 1,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(
      P,
      { query: "tasks status:open", scope: space },
      d
    );
    expect(calls.index[0]).toMatchObject({
      query: "*",
      collections: ["entities"],
      entityTypes: ["task"],
      status: ["open"],
    });
    expect(a.rows.map((r) => r.id)).toEqual(["t1"]);
  });

  it("a -word goes to the index as typed and lifts no row; the finds still answer, without the rows carrying it", async () => {
    const goal = (id: string, title: string) => ({
      kind: "goal",
      id,
      title,
      why: null,
      workspaceId: null,
      score: 3,
      confidence: 1,
      termCoverage: { hit: 1, of: 1 },
    });
    const { d, calls } = deps({
      find: async () =>
        ({
          ok: true,
          result: {
            goals: {
              matches: [
                goal("g1", "Pricing review"),
                goal("g2", "Pricing principles"),
              ],
            },
          },
        }) as never,
      index: async () => ({
        results: [
          hit("p1", "entities", "Pricing", 20),
          hit("p2", "entities", "Principles", 100),
        ],
        found: 2,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(
      P,
      { query: "pricing -principles", scope: space },
      d
    );
    expect(calls.index[0]).toMatchObject({ query: "pricing -principles" });
    // "Pricing" is scored on the wanted word only (it passes, however low the
    // index ranked it); "Principles" matches only the excluded word. The
    // finds are asked the wanted word; their row carrying the excluded word
    // is dropped.
    expect(a.rows.map((r) => r.id).sort()).toEqual(["g1", "p1"]);
    expect((calls.find[0] as { intent: string }).intent).toBe("pricing");
    expect(a.sources.find((s) => s.source === "find")?.state).toBe("ok");
    expect(a.understood.exclude).toEqual(["principles"]);
  });

  it("a kind with an exclusion browses the kind without it", async () => {
    const { d, calls } = deps({
      index: async () => ({
        results: [hit("t1", "entities", "Anything at all")],
        found: 1,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(
      P,
      { query: "tasks -draft", scope: space },
      d
    );
    expect(calls.index[0]).toMatchObject({
      query: "-draft",
      entityTypes: ["task"],
    });
    expect(a.rows.map((r) => r.id)).toEqual(["t1"]);
  });

  it("a quoted phrase is one phrase: sent quoted, never read as kind words", async () => {
    const { d, calls } = deps();
    const a = await paletteSearch(
      P,
      { query: '"task force" acme', scope: space },
      d
    );
    expect(calls.index[0]!.query).toBe('acme "task force"');
    expect(calls.index[0]!.collections).toEqual([
      "entities",
      "documents",
      "views",
      "channels",
    ]);
    expect(calls.index[0]).not.toHaveProperty("entityTypes");
    expect(a.understood).toMatchObject({
      kinds: [],
      phrases: ["task force"],
    });
    // The finds still answer, reading the phrase as its words.
    expect((calls.find[0] as { intent: string }).intent).toBe(
      "acme task force"
    );
    expect(a.sources.find((s) => s.source === "find")?.state).toBe("ok");
  });

  it("a scope prefix narrows the collections and leaves the words", async () => {
    const { d, calls } = deps();
    await paletteSearch(P, { query: "d: memo", scope: space }, d);
    expect(calls.index[0]).toMatchObject({
      query: "memo",
      collections: ["documents"],
    });
  });

  it.each([
    "-principles",
    '-"old plan"',
    "-status:done",
    "-principles -tag:old",
  ])(
    "an all-negative query (%s) searches nothing: no rows, the index and the finds skipped",
    async (query) => {
      const { d, calls } = deps({
        index: async () => ({
          results: [hit("x", "entities", "Everything else")],
          found: 1,
          searchTimeMs: 1,
        }),
      });
      const a = await paletteSearch(P, { query, scope: space }, d);
      expect(calls.index).toHaveLength(0);
      expect(calls.find).toHaveLength(0);
      expect(a.rows).toEqual([]);
      expect(a.sources.find((s) => s.source === "index")?.state).toBe(
        "skipped"
      );
      expect(a.sources.find((s) => s.source === "find")?.state).toBe("skipped");
      expect(a.nothingMatched).toBe(true);
    }
  );

  it("a filter no collection of the kinds holds reads nothing (views carry no status)", async () => {
    const { d, calls } = deps();
    const a = await paletteSearch(
      P,
      { query: "kanban status:open", scope: space },
      d
    );
    expect(calls.index).toHaveLength(0);
    expect(a.sources.find((s) => s.source === "index")?.state).toBe("skipped");
  });
});

describe("a named kind's count", () => {
  const task = (id: string, title = "Pricing") =>
    hit(id, "entities", title, 100, { entityType: "task" });
  const answer = (results: IndexHit[], over = {}) => ({
    index: async () => ({
      results,
      found: results.length,
      searchTimeMs: 1,
      ...over,
    }),
  });
  const countsOf = (a: Awaited<ReturnType<typeof paletteSearch>>) =>
    a.sources.find((s) => s.source === "counts");

  it("counts each named kind past the rows' page, after the database floor and the score floor, in one read", async () => {
    const results = [
      task("t1"),
      task("t2"),
      task("t3"),
      task("hidden"),
      task("junk", "Zebra herd"),
    ];
    const { d, calls } = deps({
      ...answer(results),
      floor: async (_p, hits) => hits.filter((h2) => h2.id !== "hidden"),
    });
    const a = await paletteSearch(
      P,
      { query: "tasks findings pricing", limit: 1, scope: space },
      d
    );
    expect(a.kinds.map((k) => [k.slug, k.count])).toEqual([
      ["task", 3],
      ["finding", 0],
    ]);
    expect(a.rows).toHaveLength(1);
    expect(calls.index).toHaveLength(1);
    expect(calls.index[0]!.limit).toBe(250);
    expect(countsOf(a)).toEqual({ source: "counts", state: "ok" });
  });

  it("the rows stay those of the unwidened page", async () => {
    const { d } = deps(
      answer([task("z1", "Zebra"), task("z2", "Zebra"), task("late")])
    );
    const a = await paletteSearch(
      P,
      { query: "tasks pricing", limit: 1, scope: space },
      d
    );
    expect(a.rows).toEqual([]);
    expect(a.kinds[0]!.count).toBe(1);
  });

  it("a kind only offered by the start of its name gets no count", async () => {
    const { d, calls } = deps();
    const a = await paletteSearch(P, { query: "find", scope: space }, d);
    expect(a.kinds[0]).not.toHaveProperty("count");
    expect(countsOf(a)).toBeUndefined();
    expect(calls.index[0]!.limit).toBe(40);
  });

  it.each([
    [
      "the index threw",
      {
        index: async () => {
          throw new Error("typesense down");
        },
      },
    ],
    [
      "the records collection was refused",
      answer([], {
        failedCollections: [{ collection: "entities", error: "no field" }],
      }),
    ],
    [
      "the floor threw",
      {
        ...answer([task("t1")]),
        floor: async (): Promise<IndexHit[]> => {
          throw new Error("db down");
        },
      },
    ],
  ])("%s: no count, and the counts source is failed", async (_n, over) => {
    const { d } = deps(over);
    const a = await paletteSearch(
      P,
      { query: "tasks pricing", scope: space },
      d
    );
    expect(a.kinds[0]).not.toHaveProperty("count");
    expect(countsOf(a)?.state).toBe("failed");
  });

  it("more matches than the page: no count, counts skipped", async () => {
    const { d } = deps(answer([task("t1")], { found: 251 }));
    const a = await paletteSearch(
      P,
      { query: "tasks pricing", scope: space },
      d
    );
    expect(a.kinds[0]).not.toHaveProperty("count");
    expect(countsOf(a)).toEqual({ source: "counts", state: "skipped" });
    expect(a.rows.map((r) => r.id)).toEqual(["t1"]);
  });
});

describe("bigger objects first", () => {
  const match = (kind: string, id: string, title: string, hitTerms = 1) => ({
    kind,
    id,
    title,
    why: null,
    workspaceId: null,
    score: 3,
    confidence: 1,
    termCoverage: { hit: hitTerms, of: 1 },
  });
  const ordered = () =>
    deps({
      index: async () => ({
        // The exact-title entity and a second entity: both beat the finds on score.
        results: [
          hit("e1", "entities", "Acme", 200),
          hit("e2", "entities", "Acme notes", 100),
        ],
        found: 2,
        searchTimeMs: 1,
      }),
      find: async () =>
        ({
          ok: true,
          result: {
            skills: { matches: [match("skill", "s1", "Acme playbook")] },
            goals: { matches: [match("goal", "g1", "Acme launch goal")] },
            projects: {
              matches: [
                match("project", "p1", "Acme rollout project"),
                // Words match nothing: under the floor, dropped whatever its tier.
                match("project", "p2", "Zebra", 0),
              ],
            },
          },
        }) as never,
    });

  it("a project comes before a goal before the rest, whatever the scores", async () => {
    const { d } = ordered();
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    const ids = a.rows.map((r) => r.id);
    expect(ids.slice(0, 2)).toEqual(["p1", "g1"]);
    expect(new Set(ids.slice(2))).toEqual(new Set(["e1", "e2", "s1"]));
    // The entity that scores best is not first: tier beats score.
    const entity = a.rows.find((r) => r.id === "e1")!;
    const project = a.rows.find((r) => r.id === "p1")!;
    expect(entity.score).toBeGreaterThan(project.score);
  });

  it("inside the last tier the order is still the score", async () => {
    const { d } = ordered();
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    const rest = a.rows.slice(2);
    expect(rest.map((r) => r.score)).toEqual(
      [...rest.map((r) => r.score)].sort((x, y) => y - x)
    );
  });

  it("a row under the score floor is still dropped, even a project", async () => {
    const { d } = ordered();
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.rows.map((r) => r.id)).not.toContain("p2");
  });

  it("the pinned top is the first of that order, still subject to the top floor", async () => {
    const { d } = ordered();
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    expect(a.top?.id).toBe(a.rows[0]!.id);
    expect(a.top?.id).toBe("p1");
  });

  it("a weak big object never cancels the pin, and never outranks a name match", async () => {
    const { d } = deps({
      index: async () => ({
        results: [hit("e1", "entities", "Acme", 200)],
        found: 1,
        searchTimeMs: 1,
      }),
      find: async () =>
        ({
          ok: true,
          result: {
            projects: {
              // One typo off "acme", no source signal: 0.48, over the score
              // floor (0.3) and under the top floor (0.5).
              matches: [
                {
                  kind: "project",
                  id: "pw",
                  title: "Acmf launch",
                  why: null,
                  workspaceId: null,
                  score: 1,
                  confidence: 0,
                  termCoverage: { hit: 1, of: 1 },
                },
              ],
            },
          },
        }) as never,
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    const weak = a.rows.find((r) => r.id === "pw");
    const strong = a.rows.find((r) => r.id === "e1");
    // 0.48 is under the name-match floor (0.7): the exact-title entity (1.0)
    // leads, the weak project follows although a project is the bigger object.
    expect(a.rows.map((r) => r.id)).toEqual(["e1", "pw"]);
    expect(weak!.score).toBeGreaterThanOrEqual(0.3);
    expect(weak!.score).toBeLessThan(0.5);
    expect(strong!.score).toBeGreaterThanOrEqual(0.5);
    expect(a.top?.id).toBe("e1");
    // The pinned row is still one of `rows`.
    expect(a.rows.map((r) => r.id)).toContain("e1");
  });

  it("a project found only through its description comes after a space named exactly", async () => {
    const { d } = deps({
      spaces: async () => [{ id: SPACE, name: "Acme", purpose: "Run it." }],
      find: async () =>
        ({
          ok: true,
          result: {
            projects: {
              matches: [
                {
                  kind: "project",
                  id: "pd",
                  title: "Weekly rollout",
                  why: "Run the acme launch",
                  workspaceId: null,
                  confidence: 1,
                  termCoverage: { hit: 1, of: 1 },
                },
              ],
            },
          },
        }) as never,
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    const desc = a.rows.find((r) => r.id === "pd")!;
    const named = a.rows.find((r) => r.id === SPACE)!;
    // By hand: description-only 0.8 * (0.6 * 0.85) + 0.2 = 0.61; exact name 1.
    expect(desc.score).toBe(0.61);
    expect(named.score).toBe(1);
    expect(a.rows.map((r) => r.id)).toEqual([SPACE, "pd"]);
    expect(a.top?.id).toBe(SPACE);
  });

  it("two name matches of different kinds: the kind order still holds", async () => {
    const { d } = deps({
      spaces: async () => [{ id: SPACE, name: "Acme" }],
      find: async () =>
        ({
          ok: true,
          result: {
            projects: {
              matches: [
                {
                  kind: "project",
                  id: "pn",
                  title: "Acme rollout",
                  why: null,
                  workspaceId: null,
                  confidence: 1,
                  termCoverage: { hit: 1, of: 1 },
                },
              ],
            },
          },
        }) as never,
    });
    const a = await paletteSearch(P, { query: "acme", scope: space }, d);
    // Project 0.96, space 1.0: both name matches, so the bigger object leads.
    expect(a.rows.map((r) => r.id)).toEqual(["pn", SPACE]);
  });

  it("the limit cuts the smaller objects, never the bigger ones", async () => {
    const { d } = ordered();
    const a = await paletteSearch(
      P,
      { query: "acme", scope: space, limit: 2 },
      d
    );
    expect(a.rows.map((r) => r.id)).toEqual(["p1", "g1"]);
  });
});

describe("spaces by name", () => {
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const two: PaletteDeps["spaces"] = async () => [
    { id: SPACE, name: "Acme desk", purpose: "Run the desk." },
    { id: OTHER, name: "Acme studio", purpose: "Make zebras." },
  ];
  const everywhere = { ...space, everySpace: true } as const;
  const projectAndGoal = async () =>
    ({
      ok: true,
      result: Object.fromEntries(
        (["projects", "goals"] as const).map((c) => [
          c,
          {
            matches: [
              {
                id: c,
                kind: c === "projects" ? "project" : "goal",
                title: "Acme",
                workspaceId: SPACE,
                why: null,
                confidence: 1,
                termCoverage: { hit: 1, of: 1 },
              },
            ],
          },
        ])
      ),
    }) as never;

  it("ranks project, space, goal, record, and says the space's purpose", async () => {
    const { d } = deps({
      spaces: two,
      find: projectAndGoal,
      index: async () => ({
        results: [hit("rec", "entities", "Acme")],
        found: 1,
        searchTimeMs: 1,
      }),
    });
    const a = await paletteSearch(P, { query: "acme", scope: everywhere }, d);
    expect(a.rows.map((r) => r.kind)).toEqual([
      "project",
      "space",
      "space",
      "goal",
      "entity",
    ]);
    expect(a.rows.find((r) => r.id === OTHER)).toMatchObject({
      title: "Acme studio",
      snippet: "Make zebras.",
      workspaceId: OTHER,
    });
  });

  it("matches the name only, never the purpose line", async () => {
    const { d } = deps({ spaces: two });
    const a = await paletteSearch(P, { query: "zebras", scope: everywhere }, d);
    expect(a.rows).toEqual([]);
  });

  it("in a space names that space alone, unless every space is asked", async () => {
    const own = await paletteSearch(
      P,
      { query: "acme", scope: space },
      deps({ spaces: two }).d
    );
    expect(own.rows.map((r) => r.id)).toEqual([SPACE]);
    const all = await paletteSearch(
      P,
      { query: "acme", scope: everywhere },
      deps({ spaces: two }).d
    );
    expect(all.rows.map((r) => r.id).sort()).toEqual([SPACE, OTHER].sort());
  });

  it("a failed space read is partial, other rows kept, nothing claimed empty", async () => {
    const failing: PaletteDeps["spaces"] = async () => {
      throw new Error("spaces down");
    };
    const a = await paletteSearch(
      P,
      { query: "acme", scope: everywhere },
      deps({ spaces: failing, find: projectAndGoal }).d
    );
    expect(a.sources.find((s) => s.source === "find")).toMatchObject({
      state: "partial",
      error: "spaces down",
    });
    expect(a.rows.map((r) => r.kind)).toEqual(["project", "goal"]);
    const none = await paletteSearch(
      P,
      { query: "acme", scope: everywhere },
      deps({ spaces: failing }).d
    );
    expect(none.nothingMatched).toBe(false);
  });
});

describe("a typed domain and the pinned record's site", () => {
  const ADDRESS = { url: "https://mysite.com" };
  const found = (...hits: IndexHit[]) => ({
    index: async () => ({
      results: hits,
      found: hits.length,
      searchTimeMs: 1,
    }),
  });
  const mySite = hit("e1", "entities", "My Site", 10, {
    searchAliases: ["mysite.com", "www.mysite.com"],
  });
  const mention = hit("e2", "entities", "Notes about mysite.com", 100);
  const ask = (query: string, over: Partial<PaletteDeps>) =>
    paletteSearch(P, { query, scope: space }, deps(over).d);

  it("puts the record that IS that host first, and offers its site", async () => {
    const a = await ask("mysite.com", {
      ...found(mention, mySite),
      site: async () => ADDRESS,
    });
    expect(a.top).toMatchObject({ id: "e1", score: 0.95, site: ADDRESS });
  });

  it("leaves a project that is NAMED so above it", async () => {
    const a = await ask("mysite.com", {
      ...found(mySite),
      find: async () =>
        ({
          ok: true,
          result: {
            projects: {
              matches: [
                {
                  id: "p1",
                  kind: "project",
                  title: "mysite.com",
                  workspaceId: null,
                  why: "",
                  confidence: 1,
                  termCoverage: { hit: 2, of: 2 },
                },
              ],
            },
          },
        }) as never,
    });
    expect(a.rows.map((r) => r.id).slice(0, 2)).toEqual(["p1", "e1"]);
  });

  it("lifts nothing for other words", async () => {
    const a = await ask("notes mysite", found(mySite, mention));
    expect(a.rows.find((r) => r.id === "e1")?.score ?? 0).toBeLessThan(0.95);
  });

  it("asks for no site when the pinned row only matched in its text", async () => {
    let asked = 0;
    await ask("zebra", {
      ...found({
        ...hit("e3", "entities", "Other", 100),
        highlights: [{ field: "content", snippet: "a zebra crossed" }],
      } as IndexHit),
      site: async () => {
        asked += 1;
        return ADDRESS;
      },
    });
    expect(asked).toBe(0);
  });

  it("answers without the link past its budget, and says so", async () => {
    for (const site of [
      () => new Promise<never>(() => {}),
      async () => {
        throw new Error("db down");
      },
    ]) {
      const a = await ask("my site", { ...found(mySite), site });
      expect(a.top).toMatchObject({ id: "e1" });
      expect(a.top).not.toHaveProperty("site");
      expect(a.sources).toContainEqual(
        expect.objectContaining({ source: "site", state: "failed" })
      );
    }
  });
});

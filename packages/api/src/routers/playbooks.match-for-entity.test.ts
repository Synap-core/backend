/**
 * Focused contract test for `playbooks.matchForEntity` — the Capture→Session
 * matcher. Verifies (a) it filters to status='active' AND the subject-profile
 * JSONB path, (b) it applies the SAME access-layer scoping as `list`
 * (scopedDb(AccessContext.from(ctx)) — the workspace lens / user floor), and
 * (c) it returns the lean candidate shape, [] when none.
 *
 * DB is mocked (no live Postgres in CI); the assertions are on the composed
 * query + scoping, not on Postgres row filtering.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockDb,
  mockGetDb,
  mockScopedDb,
  mockPredicate,
  mockAccessFrom,
  mockLoadFacetSlugsBatch,
  mockListMemberWorkspaces,
  mockLoadFacetRowsBatch,
  recordRows,
} = vi.hoisted(() => {
  const predicate = vi.fn(() => ({ __visibility: true }));
  // The record the caller names, as the state rule reads it. Empty = the
  // record is not there, and nothing is offered for it.
  const recordRows = { value: [] as Record<string, unknown>[] };
  return {
    mockPredicate: predicate,
    mockScopedDb: vi.fn(() => ({ predicate })),
    mockAccessFrom: vi.fn((ctx: unknown) => ({ __access: ctx })),
    // Facet-slug resolver — canonical visibility-scoped read. Default: no
    // facets (empty map) so kind-only tests are untouched.
    mockLoadFacetSlugsBatch: vi.fn(async () => new Map<string, string[]>()),
    recordRows,
    mockLoadFacetRowsBatch: vi.fn(
      async () => new Map<string, Record<string, unknown>[]>()
    ),
    mockDb: {
      // The rule's two row reads: the record, then its kinds (none here
      // declares a lifecycle).
      select: (cols: Record<string, unknown>) => ({
        from: () => ({
          where: async () => ("properties" in cols ? recordRows.value : []),
        }),
      }),
      query: {
        // workspaceProcedure middleware membership + archive checks
        workspaceMembers: {
          findFirst: vi.fn().mockResolvedValue({ role: "editor" }),
        },
        workspaces: {
          findFirst: vi.fn().mockResolvedValue({ archivedAt: null }),
        },
      },
    },
    mockGetDb: vi.fn(),
    mockListMemberWorkspaces: vi.fn(async () => [] as { id: string }[]),
  };
});

vi.mock("../utils/workspace-membership.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../utils/workspace-membership.js")
  >()),
  listMemberWorkspaces: mockListMemberWorkspaces,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: mockDb,
    getDb: mockGetDb,
    loadFacetSlugsBatch: mockLoadFacetSlugsBatch,
    loadFacetRowsBatch: mockLoadFacetRowsBatch,
    and: vi.fn((...conditions) => ({ and: conditions.filter(Boolean) })),
    or: vi.fn((...conditions) => ({ or: conditions.filter(Boolean) })),
    eq: vi.fn((column, value) => ({ eq: [column, value] })),
    isNull: vi.fn((column) => ({ isNull: column })),
    desc: vi.fn((column) => ({ desc: column })),
    // `.raw` too: a module-load `drizzleSql.raw` (owed-outputs.ts, reached via
    // triage.ts since d7d2d102) crashed this whole suite at import. And
    // `.identifier`: the jobs session-titler builds one at module load.
    drizzleSql: Object.assign(
      vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
        sql: strings.join("?"),
        values,
      })),
      {
        raw: vi.fn((s: string) => ({ raw: s })),
        identifier: vi.fn((s: string) => ({ identifier: s })),
      }
    ),
  };
});

vi.mock("../access/index.js", () => ({
  AccessContext: { from: mockAccessFrom, agent: mockAccessFrom },
  scopedDb: mockScopedDb,
}));

// The verdicts themselves run on SQL (services/rules/record-clause.pglite.test.ts).
vi.mock("../services/playbooks/subject-filter.js", () => ({
  subjectFilterVerdicts: async (i: { playbooks: Array<{ id: string }> }) =>
    new Map(i.playbooks.map((p) => [p.id, p.id.replace("filter-", "")])),
}));

import { playbooksRouter } from "./playbooks.js";
import { compactPlaybookMatches } from "./mcp/handlers/match-playbooks-compact.js";
import { PLAYBOOK_DESCRIPTION_CAP } from "../services/playbooks/playbook-search-text.js";

const WORKSPACE = "00000000-0000-4000-8000-000000000010";

/** Chainable select() builder whose terminal .orderBy resolves to `rows`. */
function selectChain(rows: unknown[]) {
  const captured: { where?: unknown } = {};
  const chain = {
    from: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn().mockResolvedValue(rows),
    _captured: captured,
  };
  chain.from.mockReturnValue(chain);
  chain.where.mockImplementation((w: unknown) => {
    captured.where = w;
    return chain;
  });
  return chain;
}

/** An OPEN record: the state rule offers what is made for its kind. */
const openRecord = (id: string, slug: string) => ({
  id,
  slug,
  properties: {},
  status: "open",
  category: "started",
});

function callerCtx() {
  return {
    authenticated: true,
    userId: "user-1",
    workspaceId: WORKSPACE,
  } as never;
}

describe("playbooks.matchForEntity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPredicate.mockReturnValue({ __visibility: true });
    mockLoadFacetSlugsBatch.mockResolvedValue(new Map<string, string[]>());
    mockLoadFacetRowsBatch.mockResolvedValue(new Map());
    recordRows.value = [];
    mockDb.query.workspaceMembers.findFirst.mockResolvedValue({
      role: "editor",
    });
    mockDb.query.workspaces.findFirst.mockResolvedValue({ archivedAt: null });
  });

  it("matches active playbooks by subjectProfile and returns the candidate shape", async () => {
    const chain = selectChain([
      {
        id: "pb-1",
        name: "Produce content from this idea",
        goalTemplate: "Produce content for {{platform}} from {{subject}}",
        params: [{ key: "platform", type: "string" }],
        executor: "is-agent",
        subjectProfile: { profileSlug: "post" },
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.matchForEntity({
      profileSlug: "post",
      workspaceId: WORKSPACE,
    });

    // The candidate shape + the suggest-and-confirm ranking the door now
    // computes (`rankRouteCandidates`): built for the requested kind.
    expect(result).toEqual([
      {
        id: "pb-1",
        name: "Produce content from this idea",
        scope: "session",
        templateKind: "Process",
        // No description on the row: the key is there, null (never absent).
        description: null,
        goalTemplate: "Produce content for {{platform}} from {{subject}}",
        triggers: [],
        subjectProfileSlug: "post",
        activators: [],
        runsWithoutSubject: false,
        params: [{ key: "platform", type: "string" }],
        executor: "is-agent",
        workspaceId: null,
        inputStrategyKind: null,
        subjectFilter: null,
        forceProposeWrites: false,
        score: 2,
        reason: "Made for post items",
        signals: [{ type: "kind", profileSlug: "post" }],
      },
    ]);

    // Scoping identical to `list`: scopedDb(AccessContext.from(ctx)).predicate.
    expect(mockAccessFrom).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", workspaceId: WORKSPACE })
    );
    expect(mockScopedDb).toHaveBeenCalledTimes(1);
    expect(mockPredicate).toHaveBeenCalledTimes(1);

    // WHERE composes the visibility predicate + status='active' + an OR of
    // scalar `subject_profile->>'profileSlug' = <slug>` comparisons AND
    // `subjectProfile IS NULL` (null-subject playbooks stay in the pool).
    const where = chain._captured.where as { and: unknown[] };
    expect(where.and).toContainEqual({ __visibility: true });
    expect(where.and).toContainEqual(
      expect.objectContaining({ eq: expect.arrayContaining(["active"]) })
    );
    expect(where.and).toContainEqual(
      expect.objectContaining({
        or: expect.arrayContaining([
          expect.objectContaining({ values: expect.arrayContaining(["post"]) }),
          expect.objectContaining({ isNull: expect.anything() }),
        ]),
      })
    );

    // No entityId → no facet resolution.
    expect(mockLoadFacetSlugsBatch).not.toHaveBeenCalled();
  });

  it("widens the match set with an entity's facet-role slugs when entityId is given", async () => {
    // The captured entity is a `person` (kind) wearing a `lead` role-facet.
    // A playbook whose subject is the facet role (`Enrich this lead`) must now
    // surface even though the caller passes only the KIND slug.
    const ENTITY = "00000000-0000-4000-8000-0000000000aa";
    mockLoadFacetSlugsBatch.mockResolvedValue(
      new Map<string, string[]>([[ENTITY, ["lead"]]])
    );
    recordRows.value = [openRecord(ENTITY, "person")];
    mockLoadFacetRowsBatch.mockResolvedValue(
      new Map([[ENTITY, [{ slug: "lead", properties: {}, status: null }]]])
    );
    const chain = selectChain([
      {
        id: "pb-lead",
        name: "Enrich this lead",
        goalTemplate: "Enrich {{subject}}",
        params: [],
        executor: "is-agent",
        subjectProfile: { profileSlug: "lead" },
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.matchForEntity({
      profileSlug: "person",
      entityId: ENTITY,
      workspaceId: WORKSPACE,
    });

    // The facet-subject playbook surfaces via the widened match set, ranked as
    // a FACET match (not a kind match) — the facet slugs reach the ranker.
    expect(result).toEqual([
      {
        id: "pb-lead",
        name: "Enrich this lead",
        scope: "session",
        templateKind: "Process",
        description: null,
        goalTemplate: "Enrich {{subject}}",
        triggers: [],
        subjectProfileSlug: "lead",
        activators: [],
        runsWithoutSubject: false,
        params: [],
        executor: "is-agent",
        workspaceId: null,
        inputStrategyKind: null,
        subjectFilter: null,
        forceProposeWrites: false,
        score: 1.5,
        reason: "Matches its lead role",
        signals: [{ type: "facet", profileSlug: "lead" }],
      },
    ]);

    // Facets resolved through the canonical visibility-scoped door, with the
    // caller's workspace lens + user floor.
    expect(mockLoadFacetSlugsBatch).toHaveBeenCalledWith(
      expect.anything(),
      [ENTITY],
      { userId: "user-1", workspaceId: WORKSPACE }
    );

    // WHERE matches ANY of {kind slug, facet slugs} = ["person", "lead"] via an
    // OR of scalar `=` comparisons (one per slug).
    const where = chain._captured.where as { and: unknown[] };
    expect(where.and).toContainEqual(
      expect.objectContaining({
        or: expect.arrayContaining([
          expect.objectContaining({
            values: expect.arrayContaining(["person"]),
          }),
          expect.objectContaining({ values: expect.arrayContaining(["lead"]) }),
        ]),
      })
    );
  });

  it("with intentText, ranks the textual match FIRST through the real door and says why", async () => {
    // Matcher order is updatedAt desc — the textual match arrives SECOND, so a
    // door that ignored `intentText` would return it second.
    const chain = selectChain([
      {
        id: "pb-archive",
        name: "Archive old drafts",
        goalTemplate: "Move stale drafts away",
        params: [],
        executor: "is-agent",
        subjectProfile: { profileSlug: "post" },
      },
      {
        id: "pb-review",
        name: "Weekly review of posts",
        goalTemplate: "Read and triage what was saved",
        params: [],
        executor: "is-agent",
        subjectProfile: { profileSlug: "post" },
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.matchForEntity({
      profileSlug: "post",
      workspaceId: WORKSPACE,
      intentText: "review them weekly",
    });

    expect(result.map((r) => r.id)).toEqual(["pb-review", "pb-archive"]);
    // Each word is in 1 of the 2 candidates: rarity ln(1 + 2/1) per word
    // (suggest-routes.ts, RARITY), × 3 per word and × 3 again for a word in
    // the NAME (both are), + 2 for the kind.
    expect(result[0]!.score).toBeCloseTo((3 + 3) * 2 * Math.log(3) + 2, 10);
    expect(result[0]).toMatchObject({
      reason: "You mentioned “review”, “weekly” · Made for post items",
      signals: [
        { type: "intent", terms: ["review", "weekly"] },
        { type: "kind", profileSlug: "post" },
      ],
    });
    expect(result[1]).toMatchObject({
      score: 2,
      reason: "Made for post items",
    });
  });

  it("ranks on a playbook's description and returns it; the agent door cuts it (finding 9463e6b3)", async () => {
    // The ask's words are ONLY in the description: before, the match door
    // ranked the goal template alone and never saw them.
    const long = `Turn a recorded take into a vertical reel: ${"cut, caption and export the best pieces. ".repeat(12)}`;
    const chain = selectChain([
      {
        id: "pb-letter",
        name: "Newsletter issue",
        description: "Write this week's letter",
        goalTemplate: "Write the issue",
        params: [],
        executor: "is-agent",
        subjectProfile: null,
      },
      {
        id: "pb-take",
        name: "Enhance a recording",
        description: long,
        goalTemplate: "Run the passes on {take}",
        params: [],
        executor: "is-agent",
        subjectProfile: null,
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    const ranked = await caller.matchForEntity({
      workspaceId: WORKSPACE,
      intentText: "make a reel from my take",
    });

    expect(ranked.map((r) => r.id)).toEqual(["pb-take"]);
    // The full text on the ranked row (a UI strip may show it whole)...
    expect(ranked[0]!.description).toBe(long);
    // ...and the agent door's row: cut at a word, under the cap, with "…".
    const [row] = compactPlaybookMatches(ranked, undefined);
    expect(row!.description!.endsWith("…")).toBe(true);
    expect(row!.description!.length).toBeLessThanOrEqual(
      PLAYBOOK_DESCRIPTION_CAP + 1
    );
    expect(long.startsWith(row!.description!.slice(0, -1))).toBe(true);
  });

  it("returns [] when no playbook matches the profile", async () => {
    const chain = selectChain([]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.matchForEntity({
      profileSlug: "unmatched-profile",
      workspaceId: WORKSPACE,
    });

    expect(result).toEqual([]);
    expect(mockScopedDb).toHaveBeenCalledTimes(1);
  });

  it("null-subject playbooks report subjectProfileSlug null (honest), not the requested slug", async () => {
    const chain = selectChain([
      {
        id: "pb-2",
        name: "Legacy playbook",
        scope: "session",
        templateKind: "Process",
        // The words must reach the name or the description (the relevance
        // floor, suggest-routes.ts): a goal-template-only match is not offered.
        description: "Do the thing",
        goalTemplate: "Do the thing",
        params: [],
        executor: "is-agent",
        subjectProfile: null,
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    // A subject-less playbook comes back only when the words match it
    // ("Runs for anything new" alone is not a reason — suggest-routes.ts).
    const [candidate] = await caller.matchForEntity({
      profileSlug: "deal",
      workspaceId: WORKSPACE,
      intentText: "do the thing",
    });

    expect(candidate.subjectProfileSlug).toBeNull();
    expect(candidate.signals).toContainEqual({ type: "anyKind" });

    // …and with no words, it is not returned at all.
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });
    expect(
      await caller.matchForEntity({
        profileSlug: "deal",
        workspaceId: WORKSPACE,
      })
    ).toEqual([]);
  });

  it("no profileSlug + intent ranks a null-subject Plan Next Content playbook first", async () => {
    // Matcher order is updatedAt desc — Plan Next Content arrives SECOND, so a
    // door that ignored intentText (or only returned kind-matched rows) would
    // not put it first. The pool is every active visible playbook.
    const chain = selectChain([
      {
        id: "pb-produce",
        name: "Produce content from this idea",
        goalTemplate: "Produce content for {{platform}} from {{subject}}",
        params: [],
        executor: "is-agent",
        subjectProfile: { profileSlug: "post" },
      },
      {
        id: "pb-plan",
        name: "Plan Next Content",
        goalTemplate: "Decide what to publish next",
        params: [],
        executor: "is-agent",
        subjectProfile: null,
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    const result = await caller.matchForEntity({
      workspaceId: WORKSPACE,
      intentText: "what should I publish next",
    });

    // Zero-signal rows (Produce: no intent overlap, no kind without a slug) are
    // dropped so an intent-only match does not dump the whole catalog.
    expect(result.map((r) => r.id)).toEqual(["pb-plan"]);
    expect(result[0]).toMatchObject({
      name: "Plan Next Content",
      subjectProfileSlug: null,
    });
    expect(result[0]!.signals).toEqual(
      expect.arrayContaining([
        { type: "intent", terms: expect.arrayContaining(["publish", "next"]) },
        { type: "anyKind" },
      ])
    );

    // No kind/facet set → no subject-profile filter. The pool is every active
    // visible playbook (visibility + status), not only null-subject rows.
    const where = chain._captured.where as { and: unknown[] };
    expect(where.and).toHaveLength(2);
    expect(where.and).toContainEqual({ __visibility: true });
    expect(where.and).toContainEqual(
      expect.objectContaining({ eq: expect.arrayContaining(["active"]) })
    );
  });

  it("with profileSlug post, both subject=post AND subject=null stay in the pool", async () => {
    const chain = selectChain([
      {
        id: "pb-produce",
        name: "Produce content from this idea",
        goalTemplate: "Produce content for {{platform}} from {{subject}}",
        params: [],
        executor: "is-agent",
        subjectProfile: { profileSlug: "post" },
      },
      {
        id: "pb-plan",
        name: "Plan Next Content",
        // The relevance floor reads the name or the description, never the
        // goal template alone (suggest-routes.ts).
        description: "Decide what to publish next",
        goalTemplate: "Decide what to publish next",
        params: [],
        executor: "is-agent",
        subjectProfile: null,
      },
    ]);
    mockGetDb.mockResolvedValue({ select: vi.fn(() => chain) });

    const caller = playbooksRouter.createCaller(callerCtx());
    // The words reach Plan Next Content; the kind reaches Produce. (A
    // subject-less playbook is RETURNED only on a word match — being in the
    // pool is the SQL clause asserted below.)
    const result = await caller.matchForEntity({
      profileSlug: "post",
      workspaceId: WORKSPACE,
      intentText: "publish",
    });

    expect(result.map((r) => r.id).sort()).toEqual(["pb-plan", "pb-produce"]);
    expect(result.find((r) => r.id === "pb-produce")).toMatchObject({
      subjectProfileSlug: "post",
      signals: [{ type: "kind", profileSlug: "post" }],
    });
    expect(result.find((r) => r.id === "pb-plan")).toMatchObject({
      name: "Plan Next Content",
      subjectProfileSlug: null,
      signals: [{ type: "intent", terms: ["publish"] }, { type: "anyKind" }],
    });

    // LOAD-BEARING: the WHERE must OR in `subjectProfile IS NULL`. Reverting
    // that clause is the negative control — this assertion is what fails.
    const where = chain._captured.where as { and: unknown[] };
    expect(where.and).toContainEqual(
      expect.objectContaining({
        or: expect.arrayContaining([
          expect.objectContaining({ values: expect.arrayContaining(["post"]) }),
          expect.objectContaining({ isNull: expect.anything() }),
        ]),
      })
    );
  });

  // X1: a project lens lifts the TRACK template above its session twin.
  it("with a projectId, a track template ranks above its same-name session twin, rows carry the template kind", async () => {
    const rows = [
      {
        id: "pb-twin",
        name: "GRP Business Model Interrogation",
        goalTemplate: "Interrogate the business model GRP",
        scope: "session",
        subjectProfile: null,
      },
      {
        id: "pb-track",
        name: "Business Model (GRP)",
        goalTemplate: "Run GRP",
        scope: "project",
        subjectProfile: null,
      },
    ];
    mockGetDb.mockResolvedValue({ select: vi.fn(() => selectChain(rows)) });
    const caller = playbooksRouter.createCaller(callerCtx());
    const plain = await caller.matchForEntity({
      workspaceId: WORKSPACE,
      intentText: "GRP business model interrogation",
    });
    expect(plain.map((r) => r.id)).toEqual(["pb-twin", "pb-track"]);

    mockGetDb.mockResolvedValue({ select: vi.fn(() => selectChain(rows)) });
    const lensed = await caller.matchForEntity({
      workspaceId: WORKSPACE,
      intentText: "GRP business model interrogation",
      projectId: "00000000-0000-4000-8000-0000000000aa",
    });
    expect(lensed.map((r) => [r.id, r.scope, r.templateKind])).toEqual([
      ["pb-track", "project", "Goal process"],
      ["pb-twin", "session", "Process"],
    ]);
  });

  describe("purpose: entity-actions — the strip's rules, applied by the pod BEFORE the cap", () => {
    const ENTITY = "00000000-0000-4000-8000-0000000000bb";
    const OTHER_WS = "00000000-0000-4000-8000-000000000099";
    const row = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      name: id,
      goalTemplate: "Do {{subject}}",
      params: [],
      executor: "is-agent",
      workspaceId: WORKSPACE,
      scope: "session",
      inputStrategy: { kind: "subject" },
      metadata: {},
      subjectProfile: { profileSlug: "post" },
      ...over,
    });
    const ROWS = [
      row("here"),
      row("pod-wide", { workspaceId: null }),
      row("other-space", { workspaceId: OTHER_WS }),
      // Homed in another space and shared with this one (a `space_access` row).
      row("shared-here", { workspaceId: OTHER_WS }),
      row("track-method", { scope: "project" }),
      row("pinned", { inputStrategy: { kind: "pinned" } }),
      row("no-subject", { subjectProfile: null }),
      row("filter-pass", {
        subjectProfile: {
          profileSlug: "post",
          filter: { "post-status": "Idea" },
        },
      }),
      row("filter-fail", {
        subjectProfile: {
          profileSlug: "post",
          filter: { "post-status": "Draft" },
        },
      }),
      row("filter-unreadable", {
        subjectProfile: { profileSlug: "post", filter: "status = idea" },
      }),
      row("propose-only", {
        metadata: { governance: { forceProposeWrites: true } },
      }),
    ];
    function dbWith(rows: unknown[], entityProps: Record<string, unknown>) {
      const pbChain = selectChain(rows);
      const entChain = {
        from: () => entChain,
        where: () => entChain,
        limit: async () => [{ properties: entityProps }],
      };
      const grantChain = {
        from: () => grantChain,
        where: async () => [
          { objectId: "shared-here", workspaceId: WORKSPACE },
        ],
      };
      let n = 0;
      mockGetDb.mockResolvedValue({
        select: vi.fn(() => [pbChain, entChain][n++] ?? grantChain),
      });
    }
    const ids = (r: Array<{ id: string }>) => r.map((x) => x.id).sort();

    it("returns only what the strip may show, with the fields it needs", async () => {
      dbWith(ROWS, { "post-status": "Idea" });
      recordRows.value = [openRecord(ENTITY, "post")];
      const res = await playbooksRouter
        .createCaller(callerCtx())
        .matchForEntity({
          profileSlug: "post",
          entityId: ENTITY,
          workspaceId: WORKSPACE,
          purpose: "entity-actions",
        });
      expect(ids(res)).toEqual(
        [
          "filter-pass",
          "here",
          "pod-wide",
          "propose-only",
          "shared-here",
        ].sort()
      );
      const po = res.find((r) => r.id === "propose-only")!;
      expect(po).toMatchObject({
        workspaceId: WORKSPACE,
        inputStrategyKind: "subject",
        forceProposeWrites: true,
        scope: "session",
        executor: "is-agent",
      });
      expect(res.find((r) => r.id === "filter-pass")!.subjectFilter).toEqual({
        "post-status": "Idea",
      });
    });

    it("without a purpose (capture ranking) only a filter that FAILS on the entity drops a row", async () => {
      dbWith(ROWS, { "post-status": "Idea" });
      recordRows.value = [openRecord(ENTITY, "post")];
      const res = await playbooksRouter
        .createCaller(callerCtx())
        .matchForEntity({
          profileSlug: "post",
          entityId: ENTITY,
          workspaceId: WORKSPACE,
        });
      const got = ids(res);
      expect(got).not.toContain("filter-fail");
      expect(got).toContain("filter-unreadable");
      expect(got).toContain("other-space");
      expect(got).toContain("pinned");
    });
  });
});

// `playbooks.match` — the New goal flows' door. The SAME matcher as
// `matchForEntity` and the SAME envelope as MCP `synap_match_playbooks`
// (`compactPlaybookMatches`), never a second ranking.
describe("playbooks.match", () => {
  const OTHER = "00000000-0000-4000-8000-000000000020";
  const row = (id: string, name: string) => ({
    id,
    name,
    goalTemplate: "x".repeat(300),
    params: [],
    executor: "is-agent",
    subjectProfile: null,
  });
  // Seven rows that all carry "newsletter": a ranking keeps every one, so
  // only the envelope cuts them to 5.
  const ROWS = [
    row("pb-1", "Weekly newsletter draft"),
    row("pb-2", "Newsletter weekly send"),
    row("pb-3", "Newsletter archive"),
    row("pb-4", "Newsletter audience"),
    row("pb-5", "Newsletter ideas"),
    row("pb-6", "Newsletter review"),
    row("pb-7", "Newsletter metrics"),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockPredicate.mockReturnValue({ __visibility: true });
    mockLoadFacetSlugsBatch.mockResolvedValue(new Map<string, string[]>());
    mockLoadFacetRowsBatch.mockResolvedValue(new Map());
    recordRows.value = [];
    mockDb.query.workspaceMembers.findFirst.mockResolvedValue({
      role: "editor",
    });
    mockDb.query.workspaces.findFirst.mockResolvedValue({ archivedAt: null });
    mockListMemberWorkspaces.mockResolvedValue([]);
    mockGetDb.mockImplementation(async () => ({
      select: vi.fn(() => selectChain(ROWS)),
    }));
  });

  it("returns exactly the agent door's envelope over matchForEntity's ranking", async () => {
    const caller = playbooksRouter.createCaller(callerCtx());
    const intentText = "a weekly newsletter";
    const res = await caller.match({ intentText });
    const ranked = await caller.matchForEntity({
      workspaceId: WORKSPACE,
      intentText,
    });
    expect(ranked.length).toBe(7);
    expect(res.playbooks).toEqual(compactPlaybookMatches(ranked, undefined));
    expect(res.playbooks.length).toBe(5);
    expect(res.playbooks[0]!.goalTemplate!.length).toBe(201);
    expect(res).toMatchObject({ workspaceId: WORKSPACE, autoPicked: false });
    const two = await caller.match({ intentText, limit: 2 });
    expect(two.playbooks.map((p) => p.id)).toEqual(
      ranked.slice(0, 2).map((p) => p.id)
    );
  });

  it("matches in the named space, else the first member space, and says it picked", async () => {
    const noLens = {
      authenticated: true,
      userId: "user-1",
      workspaceId: null,
    } as never;
    const named = await playbooksRouter
      .createCaller(noLens)
      .match({ intentText: "newsletter", workspaceId: OTHER });
    expect(named).toMatchObject({ workspaceId: OTHER, autoPicked: false });
    expect(mockListMemberWorkspaces).not.toHaveBeenCalled();

    mockListMemberWorkspaces.mockResolvedValue([{ id: OTHER }]);
    const picked = await playbooksRouter
      .createCaller(noLens)
      .match({ intentText: "newsletter" });
    expect(picked).toMatchObject({ workspaceId: OTHER, autoPicked: true });
    expect(picked.playbooks.length).toBe(5);
  });

  it("each row carries its declared workers and whether it runs with no subject", async () => {
    const weekly = { on: "schedule", cron: "0 9 * * 1", mode: "propose" };
    const onIdea = { on: "enters_status", status: "Idea", mode: "run" };
    mockGetDb.mockImplementation(async () => ({
      select: vi.fn(() =>
        selectChain([
          {
            ...row("pb-declared", "Newsletter from ideas"),
            subjectProfile: {
              profileSlug: "post",
              activators: [weekly, onIdea],
            },
          },
          {
            ...row("pb-corrupt", "Newsletter corrupt"),
            subjectProfile: {
              profileSlug: "post",
              activators: [{ on: "every_full_moon" }],
            },
          },
          row("pb-free", "Newsletter on its own"),
        ])
      ),
    }));
    const res = await playbooksRouter
      .createCaller(callerCtx())
      .match({ intentText: "newsletter" });
    const byId = new Map(res.playbooks.map((p) => [p.id, p]));
    // Read through the ONE process reader: parsed, never the raw jsonb.
    expect(byId.get("pb-declared")).toMatchObject({
      activators: [weekly, onIdea],
      runsWithoutSubject: false,
    });
    // A declaration that does not parse offers nothing (not the raw value).
    expect(byId.get("pb-corrupt")).toMatchObject({
      activators: [],
      runsWithoutSubject: false,
    });
    expect(byId.get("pb-free")).toMatchObject({
      activators: [],
      runsWithoutSubject: true,
    });
  });

  it("refuses a caller in no space, and empty words", async () => {
    const noLens = {
      authenticated: true,
      userId: "user-1",
      workspaceId: null,
    } as never;
    await expect(
      playbooksRouter.createCaller(noLens).match({ intentText: "newsletter" })
    ).rejects.toThrow(/no space/);
    await expect(
      playbooksRouter.createCaller(callerCtx()).match({ intentText: "   " })
    ).rejects.toThrow();
  });
});

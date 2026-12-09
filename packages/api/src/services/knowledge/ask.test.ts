import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

// Mock the three substrate stores so we test ONLY the router's
// classify → route → fuse logic, not the underlying retrievers.
const retrieveMock = vi.fn();
const searchFullTextMock = vi.fn();
const searchFactsMock = vi.fn();
const libraryLaneMock = vi.fn();

vi.mock("../retrieval/retrieve.js", () => ({
  retrieve: (...args: unknown[]) => retrieveMock(...args),
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // `db` handle — only forwarded to the pending scan (mocked below); a bare
    // stub is enough for these router tests, which never touch a real store.
    db: {},
    knowledgeRepository: {
      searchFacts: (...args: unknown[]) => searchFactsMock(...args),
    },
    knowledgeKeysRepository: {
      searchFullText: (...args: unknown[]) => searchFullTextMock(...args),
    },
  })
);
// The Library lane has its own suite (library/__tests__/ask-lane.pglite.test.ts);
// here it is a stub so these tests stay on classify → route → fuse → degrade.
vi.mock("../library/ask-lane.js", () => ({
  searchLibraryForAsk: (...args: unknown[]) => libraryLaneMock(...args),
}));
// The Wave-3 pending lane is covered by pending-text-match.test.ts; here it is a
// no-op so these tests stay focused on classify → route → fuse.
vi.mock("../../utils/pending-capture-dedup.js", () => ({
  findPendingTextMatches: vi.fn().mockResolvedValue([]),
}));

// The catalog lane (skills, rules, playbooks through the find door) has its
// own PGlite suite (__tests__/ask-catalog-lane.pglite.test.ts); here the door
// answers "searched, nothing fit" per catalog unless a test says otherwise.
const findByIntentMock = vi.fn();
vi.mock("../capabilities/find-intent.js", () => ({
  findByIntent: (...args: unknown[]) => findByIntentMock(...args),
}));
const emptyFind = async (input: { catalogs?: string[] }) =>
  input.catalogs?.includes("playbooks")
    ? { playbooks: { candidates: [], optOut: "pass templateId: null" } }
    : { skills: { matches: [] } };

// The project source reads the `projects` table (its floor is the find door's,
// `project-lane.ts`); here the read is a stub and the id rule a copy of its
// contract (lens first, then a `project`-kind hit), so the ROUTER is tested.
const readProjectsMock = vi.fn();
vi.mock("./project-lane.js", () => ({
  projectIdsForAsk: (
    projectId: string | null | undefined,
    hits: Array<{ id?: string; type?: string }>
  ) => [
    ...new Set([
      ...(projectId ? [projectId] : []),
      ...hits.filter((h) => h.type === "project").map((h) => h.id!),
    ]),
  ],
  readProjectsForAsk: (...args: unknown[]) => readProjectsMock(...args),
}));

const { ask } = await import("./ask.js");

const baseParams = {
  userId: "user-1",
  workspaceId: null,
  catalog: [],
  limit: 5,
};

const semanticResult = {
  entities: [{ id: "e1", title: "Acme" }],
  understanding: { confidence: 0.9 },
  verdict: "confident",
  source: "hybrid",
};

beforeEach(() => {
  retrieveMock.mockReset().mockResolvedValue(semanticResult);
  searchFullTextMock
    .mockReset()
    .mockResolvedValue([{ key: "deploy", value: "How to deploy" }]);
  searchFactsMock
    .mockReset()
    .mockResolvedValue([{ id: "f1", fact: "noted X" }]);
  libraryLaneMock
    .mockReset()
    .mockResolvedValue({ items: [], readTextSearch: "ok" });
  findByIntentMock.mockReset().mockImplementation(emptyFind);
  readProjectsMock.mockReset().mockResolvedValue([]);
});

describe("ask router", () => {
  it("a plain entity query hits semantic + procedural, led by semantic", async () => {
    const r = await ask({ ...baseParams, query: "the Acme project" });
    expect(retrieveMock).toHaveBeenCalledTimes(1);
    // Procedural now runs on EVERY query — one indexed FTS lookup. Gating it on
    // a cue phrase meant runbooks were unreachable unless the caller happened to
    // say "how to". Episodic stays cue-gated: it is narrative recall.
    expect(searchFullTextMock).toHaveBeenCalledTimes(1);
    expect(searchFactsMock).not.toHaveBeenCalled();
    expect(r.routedTo).toEqual(["semantic", "procedural", "library"]);
    expect(r.primary).toBe("semantic");
    expect(r.answers).toHaveLength(3);
    // Semantic still LEADS — the answer a user reads first is unchanged.
    expect(r.answers[0].substrate).toBe("semantic");
    expect(r.answers[0].items).toEqual(semanticResult.entities);
    expect(r.answers[0].status).toBe("ok");
    expect(r.answers[1].substrate).toBe("procedural");
    expect(r.answers[2].substrate).toBe("library");
    expect(r.degraded).toEqual([]);
  });

  it("carries the semantic engine's understanding + verdict (glass-box)", async () => {
    const r = await ask({ ...baseParams, query: "the Acme project" });
    expect(r.understanding).toEqual(semanticResult.understanding);
    expect(r.verdict).toBe("confident");
  });

  it("a 'how to' query also hits procedural, primary-first", async () => {
    const r = await ask({ ...baseParams, query: "how to deploy the backend" });
    expect(searchFullTextMock).toHaveBeenCalledTimes(1);
    expect(searchFactsMock).not.toHaveBeenCalled();
    expect(r.routedTo).toContain("procedural");
    expect(r.primary).toBe("procedural");
    expect(r.answers[0].substrate).toBe("procedural"); // primary listed first
  });

  it("a 'what did I note' query also hits episodic, primary-first", async () => {
    const r = await ask({
      ...baseParams,
      query: "what did I note about pricing",
    });
    expect(searchFactsMock).toHaveBeenCalledTimes(1);
    // Procedural runs here too now; what matters is that episodic LEADS.
    expect(r.primary).toBe("episodic");
    expect(r.answers[0].substrate).toBe("episodic");
  });

  it("episodic sources: one per fact text, and a capability run that found nothing is not one (d1fe02c8)", async () => {
    const empty =
      'Ran capability "market.search" → {"entries":[],"message":"Nothing matched the marketplace either."}';
    searchFactsMock.mockResolvedValue([
      { id: "6e44bab4", fact: empty },
      { id: "f07faba5", fact: empty },
      { id: "6d0f512c", fact: `${empty} ` },
      { id: "c76dad8a", fact: "Approval_failed proposals: 5 of 8 forks wrong" },
      { id: "c76dad8b", fact: "Approval_failed proposals: 5 of 8 forks wrong" },
      {
        id: "run-hit",
        fact: 'Ran capability "market.search" → {"entries":[{"slug":"crm"}]}',
      },
    ]);
    const r = await ask({
      ...baseParams,
      query: "what did I decide about how failed proposals should be handled",
    });
    const episodic = r.answers.find((a) => a.substrate === "episodic")!;
    expect(episodic.items.map((i) => i.id)).toEqual(["c76dad8a", "run-hit"]);
  });

  it("orders three substrates primary-first, semantic-before-episodic for the rest", async () => {
    const r = await ask({ ...baseParams, query: "remember how to deploy" });
    // classifier: procedural primary, also episodic. semantic always runs.
    // A how-to cue also runs the catalog lane (skills, rules, playbooks).
    expect(r.routedTo).toEqual([
      "semantic",
      "procedural",
      "episodic",
      "library",
      "catalog",
    ]);
    expect(r.answers.map((a) => a.substrate)).toEqual([
      "procedural", // primary
      "semantic", // then natural order
      "episodic",
      "library",
      "catalog",
    ]);
  });

  // ── The catalog lane: errored ≠ empty, one arm down ≠ both ───────────────
  it("catalog: both find arms failing is status:'error' + degraded 'catalog'", async () => {
    findByIntentMock.mockRejectedValue(new Error("find down"));
    const r = await ask({ ...baseParams, query: "how to deploy" });
    const lane = r.answers.find((a) => a.substrate === "catalog");
    expect(lane?.status).toBe("error");
    expect(lane?.items).toEqual([]);
    expect(r.degraded).toContain("catalog");
  });

  it("catalog: one arm failing keeps the other's items and tags 'catalog:partial'", async () => {
    findByIntentMock.mockImplementation(
      async (input: { catalogs?: string[] }) => {
        if (input.catalogs?.includes("playbooks")) throw new Error("down");
        return {
          skills: {
            matches: [
              {
                kind: "skill",
                id: "s1",
                title: "Deploy the backend",
                why: "How we deploy",
                open: "/open/s1",
                ref: "team/deploy",
              },
            ],
          },
        };
      }
    );
    const r = await ask({ ...baseParams, query: "how to deploy" });
    const lane = r.answers.find((a) => a.substrate === "catalog");
    expect(lane?.status).toBe("ok");
    expect(lane?.items).toEqual([
      expect.objectContaining({ id: "s1", kind: "skill", ref: "team/deploy" }),
    ]);
    expect(r.degraded).toEqual(["catalog:partial"]);
  });

  // ── Glass-box honesty: errored ≠ empty ────────────────────────────────────
  it("tags an errored ancillary store status:'error' + lists it in degraded (NOT a silent empty)", async () => {
    searchFullTextMock.mockRejectedValue(new Error("knowledge_keys down"));
    const r = await ask({ ...baseParams, query: "how to deploy" });
    const procedural = r.answers.find((a) => a.substrate === "procedural");
    expect(procedural?.status).toBe("error");
    expect(procedural?.items).toEqual([]);
    expect(r.degraded).toContain("procedural");
    // semantic (backbone) still answers
    const semantic = r.answers.find((a) => a.substrate === "semantic");
    expect(semantic?.items).toEqual(semanticResult.entities);
  });

  it("intent stays cued but primary FALLS BACK when the cued substrate is empty (dogfood: how-to → entity)", async () => {
    // "how to deploy …" cues procedural, but the deploy runbook is an ENTITY
    // (devplane_recipe), so knowledge_keys returns nothing and semantic answers.
    // primary must point where the answer actually is — never at an empty store.
    searchFullTextMock.mockResolvedValue([]);
    const r = await ask({
      ...baseParams,
      query: "how to deploy the intelligence service",
    });
    expect(r.intent).toBe("procedural"); // the cue is preserved (glass-box)
    expect(r.primary).toBe("semantic"); // but primary = the substrate that answered
    expect(r.answers[0].substrate).toBe("semantic"); // and it's listed first
  });

  it("primary stays the cued substrate when it DID answer", async () => {
    // default mock: searchFullText returns a row → procedural answered
    const r = await ask({ ...baseParams, query: "how to deploy the backend" });
    expect(r.intent).toBe("procedural");
    expect(r.primary).toBe("procedural");
  });

  it("a genuinely-empty ancillary store is status:'ok' (NOT degraded)", async () => {
    searchFullTextMock.mockResolvedValue([]);
    const r = await ask({ ...baseParams, query: "how to deploy" });
    const procedural = r.answers.find((a) => a.substrate === "procedural");
    expect(procedural?.status).toBe("ok");
    expect(procedural?.items).toEqual([]);
    expect(r.degraded).toEqual([]);
  });

  // ── Scoping (security): procedural must not read unfiltered ────────────────
  it("scopes procedural search to the user's namespace when no workspace lens is pinned", async () => {
    await ask({ ...baseParams, workspaceId: null, query: "how to deploy" });
    // workspaceId ?? userId — NEVER undefined (which is the unfiltered branch).
    expect(searchFullTextMock).toHaveBeenCalledWith(
      "how to deploy",
      "user-1",
      5,
      expect.objectContaining({ minMatchedTerms: 2 })
    );
  });

  it("requires 3 matched terms for an uncued procedural lane, 2 when cued", async () => {
    await ask({
      ...baseParams,
      query:
        "What are the 3 most important things the founder should do this week?",
    });
    expect(searchFullTextMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "user-1",
      5,
      expect.objectContaining({ minMatchedTerms: 3 })
    );
    await ask({ ...baseParams, query: "how to deploy" });
    expect(searchFullTextMock).toHaveBeenLastCalledWith(
      expect.anything(),
      "user-1",
      5,
      expect.objectContaining({ minMatchedTerms: 2 })
    );
  });

  it("uses the pinned workspace lens for procedural search when provided", async () => {
    await ask({ ...baseParams, workspaceId: "ws-9", query: "how to deploy" });
    // Read 3x wider under a space: the pod-wide base rows the repository
    // adds are dropped after (ask-space-lens.test.ts).
    expect(searchFullTextMock).toHaveBeenCalledWith(
      "how to deploy",
      "ws-9",
      15,
      expect.objectContaining({ minMatchedTerms: 2 })
    );
  });

  it("propagates limit to every routed store", async () => {
    await ask({ ...baseParams, limit: 3, query: "remember how to deploy" });
    expect(retrieveMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 3 })
    );
    expect(searchFullTextMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      3,
      expect.anything()
    );
    expect(searchFactsMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 3 })
    );
  });

  it("passes the caller's lens (workspaceId) straight through to retrieve", async () => {
    await ask({ ...baseParams, workspaceId: "ws-9", query: "anything" });
    expect(retrieveMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-9" })
    );
  });

  // ── parseOnly: the palette's "route without retrieving" fast path ──────────
  it("parseOnly returns understanding + routing and runs NO retrieval", async () => {
    const r = await ask({
      ...baseParams,
      catalog: [{ slug: "person", displayName: "Person", plural: "people" }],
      query: "show all people",
      parseOnly: true,
    });
    // Not a single store was touched.
    expect(retrieveMock).not.toHaveBeenCalled();
    expect(searchFullTextMock).not.toHaveBeenCalled();
    expect(searchFactsMock).not.toHaveBeenCalled();
    // understandQuery is NOT mocked, so this is the REAL inference — the palette
    // reads profileTypes to route "show all people" → the person listing.
    expect(r.understanding.profileTypes).toContain("person");
    // Glass-box routing is still classified — an enumerative lead is structured.
    expect(r.routedTo).toContain("structured");
    expect(r.primary).toBe("structured");
    // No retrieval ran → no answers, nothing degraded.
    expect(r.answers).toEqual([]);
    expect(r.degraded).toEqual([]);
  });
});

// ── X1: procedural lane under a project lens + relevance floor ─────────────
// The GRP business-model ask, lensed to the project, answered with six
// engineering runbooks: knowledge_keys has no project column, so the lane
// cannot be narrowed — it must not run uncued inside a project.
describe("ask router — procedural lane vs project lens (X1)", () => {
  it("a business query with a project lens does not search engineering notes", async () => {
    const r = await ask({
      ...baseParams,
      projectId: "872bbecc-0000-4000-8000-000000000000",
      query: "what is the revenue model for the business",
    });
    expect(searchFullTextMock).not.toHaveBeenCalled();
    // The Library lane runs, NARROWED to the project's runs (it forwards the
    // lens), and the lensed project's own row is read (8e2c7018).
    expect(r.routedTo).toEqual(["semantic", "library", "project"]);
    expect(r.answers.map((a) => a.substrate)).toEqual([
      "semantic",
      "project",
      "library",
    ]);
    expect(libraryLaneMock.mock.calls[0]![0]).toMatchObject({
      projectId: "872bbecc-0000-4000-8000-000000000000",
    });
    // Semantic still receives the project lens.
    expect(retrieveMock.mock.calls[0]![0]).toMatchObject({
      projectId: "872bbecc-0000-4000-8000-000000000000",
    });
  });

  it("an explicit how-to under a project lens still reaches the runbooks", async () => {
    const r = await ask({
      ...baseParams,
      projectId: "872bbecc-0000-4000-8000-000000000000",
      query: "how to deploy the backend",
    });
    expect(searchFullTextMock).toHaveBeenCalledTimes(1);
    expect(r.primary).toBe("procedural");
  });

  it("an uncued procedural search asks for ≥3 content-term matches, ignoring function words", async () => {
    await ask({ ...baseParams, query: "the revenue model" });
    const opts = searchFullTextMock.mock.calls[0]![3] as {
      minMatchedTerms: number;
      ignoreTerms: ReadonlySet<string>;
    };
    expect(opts.minMatchedTerms).toBe(3);
    expect(opts.ignoreTerms.has("the")).toBe(true);
    expect(opts.ignoreTerms.has("what")).toBe(true);
    expect(opts.ignoreTerms.has("revenue")).toBe(false);
  });
});

// ── The Library lane: found / degraded / never "found nothing" ─────────────
describe("ask router — library lane", () => {
  const hit = {
    id: "item-1",
    title: "Carousel by @studio",
    sourceUrl: "https://example.com/p/abc",
    snippet: "…terracotta and bone…",
    snippetFrom: "read_text",
    readStatus: "read",
    keptAt: "2026-10-14T08:00:00.000Z",
  };

  it("a kept item rides in a library block, with the owner + query handed to the lane", async () => {
    libraryLaneMock.mockResolvedValue({ items: [hit], readTextSearch: "ok" });
    const r = await ask({ ...baseParams, query: "terracotta palette" });
    const lib = r.answers.find((a) => a.substrate === "library");
    expect(lib).toEqual({ substrate: "library", items: [hit], status: "ok" });
    expect(r.degraded).toEqual([]);
    expect(libraryLaneMock.mock.calls[0]![0]).toMatchObject({
      userId: "user-1",
      query: "terracotta palette",
    });
  });

  it("a FAILED Library read is degraded:['library'] with status:'error' — never an empty ok block", async () => {
    libraryLaneMock.mockRejectedValue(new Error("library db down"));
    const r = await ask({ ...baseParams, query: "terracotta palette" });
    const lib = r.answers.find((a) => a.substrate === "library");
    expect(lib).toEqual({ substrate: "library", items: [], status: "error" });
    expect(r.degraded).toContain("library");
    // The rest of the answer survives.
    expect(r.answers.find((a) => a.substrate === "semantic")?.status).toBe(
      "ok"
    );
  });

  it("an unreachable read-text index is `library:text-down`: hits still stand, the gap is said", async () => {
    libraryLaneMock.mockResolvedValue({ items: [hit], readTextSearch: "down" });
    const r = await ask({ ...baseParams, query: "terracotta palette" });
    expect(r.answers.find((a) => a.substrate === "library")).toMatchObject({
      status: "ok",
      items: [hit],
    });
    expect(r.degraded).toEqual(["library:text-down"]);
  });

  it("a Library-only answer makes the Library primary (semantic came back empty)", async () => {
    retrieveMock.mockResolvedValue({ ...semanticResult, entities: [] });
    searchFullTextMock.mockResolvedValue([]);
    libraryLaneMock.mockResolvedValue({ items: [hit], readTextSearch: "ok" });
    const r = await ask({ ...baseParams, query: "terracotta palette" });
    expect(r.primary).toBe("library");
    expect(r.answers[0]!.substrate).toBe("library");
  });

  it("parseOnly never touches the Library", async () => {
    await ask({ ...baseParams, query: "terracotta palette", parseOnly: true });
    expect(libraryLaneMock).not.toHaveBeenCalled();
  });
});

// ── 8e2c7018: a project answers from the projects TABLE ───────────────────
// Migration 0151 copied each project entity into `projects` with the SAME id
// and left the entity behind; recall read entities only, so "what is Synap"
// answered from July's copy while the table held November's description.
describe("ask router — the project source (8e2c7018)", () => {
  const P = "d4b84ad8-0000-4000-8000-000000000000";
  const ROW = {
    id: P,
    kind: "project",
    name: "Synap",
    content: "A personal backend you own.",
    status: "active",
  };

  it("a project-kind hit is answered by its row, and the stale twin leaves the semantic block", async () => {
    retrieveMock.mockResolvedValue({
      ...semanticResult,
      entities: [
        { id: P, type: "project", title: "Synap" },
        { id: "e2", type: "note", title: "Synap notes" },
      ],
    });
    readProjectsMock.mockResolvedValue([ROW]);
    const r = await ask({ ...baseParams, query: "what is Synap" });
    expect(readProjectsMock).toHaveBeenCalledWith({
      userId: "user-1",
      projectIds: [P],
    });
    const project = r.answers.find((a) => a.substrate === "project");
    expect(project).toEqual({
      substrate: "project",
      items: [ROW],
      status: "ok",
    });
    const semantic = r.answers.find((a) => a.substrate === "semantic")!;
    expect(semantic.items.map((i) => i.id)).toEqual(["e2"]);
    expect(r.routedTo).toContain("project");
  });

  it("no lens and no project hit: the projects table is not read", async () => {
    retrieveMock.mockResolvedValue(semanticResult);
    const r = await ask({ ...baseParams, query: "who is Acme" });
    expect(readProjectsMock).not.toHaveBeenCalled();
    expect(r.answers.some((a) => a.substrate === "project")).toBe(false);
  });

  it("a failed project read is `error` + degraded, and the twin is kept (never an empty answer)", async () => {
    retrieveMock.mockResolvedValue({
      ...semanticResult,
      entities: [{ id: P, type: "project", title: "Synap" }],
    });
    readProjectsMock.mockRejectedValue(new Error("projects read down"));
    const r = await ask({ ...baseParams, query: "what is Synap" });
    expect(r.degraded).toContain("project");
    expect(r.answers.find((a) => a.substrate === "project")?.status).toBe(
      "error"
    );
    expect(
      r.answers.find((a) => a.substrate === "semantic")!.items.map((i) => i.id)
    ).toEqual([P]);
  });
});

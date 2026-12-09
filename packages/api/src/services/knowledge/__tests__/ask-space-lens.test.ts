/**
 * `ask` under an explicit space lens returns NO out-of-space source, on any lane
 * (report fd03bd6d: `synap ask --workspace <Demo>` cited a LinkedIn post, the
 * founder's rules and personal-brand documents).
 *
 * The semantic lane's own floor is pinned on PGlite
 * (`retrieval/retrieve.space-lens.pglite.test.ts`); here every lane is given
 * BOTH an in-space row and out-of-space rows, as the stores really return them
 * today, and the router must keep only the first:
 *  - procedural: the repository adds the pod-wide base to a space's overlay;
 *  - episodic: `knowledge_facts` has no space — only a fact drawn from an
 *    in-space record answers;
 *  - catalog: the find door adds pod- and user-tier skills, rules and
 *    playbooks to a space's own;
 *  - library, pending: the lens is passed to their own space filter;
 *  - queue: the person's whole queue is not read under a space.
 * With no space, nothing is filtered (the same stores, unchanged).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const SPACE = "11111111-1111-4111-8111-111111111111";
const ELSEWHERE = "22222222-2222-4222-8222-222222222222";

const retrieveMock = vi.fn();
const searchFullTextMock = vi.fn();
const searchFactsMock = vi.fn();
const libraryLaneMock = vi.fn();
const pendingMock = vi.fn();
const findByIntentMock = vi.fn();
const inSpaceMock = vi.fn();
const queueMock = vi.fn();
const playbookRows = [
  { id: "pb-space", workspaceId: SPACE },
  { id: "pb-pod", workspaceId: null },
  { id: "pb-elsewhere", workspaceId: ELSEWHERE },
];

vi.mock("../../retrieval/retrieve.js", () => ({
  retrieve: (...args: unknown[]) => retrieveMock(...args),
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // The catalog lane's one read: which space each matched playbook is in.
    db: {
      select: () => ({
        from: () => ({ where: async () => playbookRows }),
      }),
    },
    knowledgeRepository: {
      searchFacts: (...args: unknown[]) => searchFactsMock(...args),
    },
    knowledgeKeysRepository: {
      searchFullText: (...args: unknown[]) => searchFullTextMock(...args),
    },
  })
);
vi.mock("../../retrieval/space-lens.js", () => ({
  entityIdsInSpace: (...args: unknown[]) => inSpaceMock(...args),
}));
vi.mock("../../library/ask-lane.js", () => ({
  searchLibraryForAsk: (...args: unknown[]) => libraryLaneMock(...args),
}));
vi.mock("../../../utils/pending-capture-dedup.js", () => ({
  findPendingTextMatches: (...args: unknown[]) => pendingMock(...args),
}));
vi.mock("../../capabilities/find-intent.js", () => ({
  findByIntent: (...args: unknown[]) => findByIntentMock(...args),
}));
vi.mock("../../discover/start-here.js", () => ({
  readWaitingOnPerson: (...args: unknown[]) => queueMock(...args),
}));
vi.mock("../../discover/space-catalog.js", () => ({
  suggestSpacesForKinds: async () => undefined,
}));
vi.mock("../../libraries/discover.js", () => ({
  suggestLibrariesForAsk: async () => undefined,
}));
vi.mock("../project-lane.js", () => ({
  projectIdsForAsk: () => [],
  readProjectsForAsk: async () => [],
}));

const { ask } = await import("../ask.js");

const USER = "user-1";
// Cues procedural + catalog ("how to") and episodic ("what did we").
const QUERY = "what did we decide about how to run the launch film";

type Item = { id?: string; key?: string };
const ids = (r: Awaited<ReturnType<typeof ask>>, substrate: string) =>
  (r.answers.find((a) => a.substrate === substrate)?.items ?? []).map(
    (i) => (i as Item).id ?? (i as Item).key
  );

beforeEach(() => {
  retrieveMock.mockReset().mockResolvedValue({
    entities: [{ id: "e-space", title: "Demo launch plan" }],
    understanding: { confidence: 0.9, profileTypes: [] },
    verdict: "confident",
    source: "hybrid",
  });
  searchFullTextMock.mockReset().mockResolvedValue([
    { key: "demo:film", value: "Run the film", workspaceId: SPACE },
    { key: "pod:rules", value: "How to run anything", workspaceId: null },
    { key: "other:film", value: "Run their film", workspaceId: ELSEWHERE },
  ]);
  searchFactsMock.mockReset().mockResolvedValue([
    { id: "f-space", fact: "We decided the film", sourceEntityId: "e-space" },
    { id: "f-linkedin", fact: "A LinkedIn post", sourceEntityId: null },
    { id: "f-other", fact: "Decided elsewhere", sourceEntityId: "e-other" },
  ]);
  inSpaceMock.mockReset().mockResolvedValue(new Set(["e-space"]));
  libraryLaneMock
    .mockReset()
    .mockResolvedValue({ items: [], readTextSearch: "ok" });
  pendingMock.mockReset().mockResolvedValue([]);
  queueMock.mockReset().mockResolvedValue({
    pendingReview: { count: 0 },
    owedByPerson: [],
    openSessions: [],
  });
  findByIntentMock
    .mockReset()
    .mockImplementation(async (input: { catalogs?: string[] }) =>
      input.catalogs?.includes("playbooks")
        ? {
            playbooks: {
              candidates: [
                { id: "pb-space", name: "Film", reason: "film" },
                { id: "pb-pod", name: "Any", reason: "run" },
                { id: "pb-elsewhere", name: "Theirs", reason: "film" },
              ],
              optOut: "pass templateId: null",
            },
          }
        : {
            skills: {
              matches: [
                {
                  id: "sk-space",
                  kind: "skill",
                  title: "Demo film",
                  workspaceId: SPACE,
                  open: "/open/sk-space",
                },
                {
                  id: "rule-founder",
                  kind: "rule",
                  title: "Founder rule",
                  workspaceId: null,
                  open: "/open/rule-founder",
                },
                {
                  id: "sk-elsewhere",
                  kind: "skill",
                  title: "Other film",
                  workspaceId: ELSEWHERE,
                  open: "/open/sk-elsewhere",
                },
              ],
            },
          }
    );
});

describe("ask — an explicit space lens returns no out-of-space source", () => {
  it("every lane keeps only what is in the space", async () => {
    const r = await ask({
      query: QUERY,
      userId: USER,
      workspaceId: SPACE,
      catalog: [],
      limit: 5,
    });
    expect(r.routedTo).toEqual(
      expect.arrayContaining(["procedural", "episodic", "catalog", "library"])
    );
    expect(retrieveMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: SPACE })
    );
    expect(ids(r, "procedural")).toEqual(["demo:film"]);
    expect(ids(r, "episodic")).toEqual(["f-space"]);
    expect(inSpaceMock).toHaveBeenCalledWith(
      ["e-space", "e-other"],
      USER,
      SPACE,
      undefined
    );
    expect(ids(r, "catalog")).toEqual(["sk-space", "pb-space"]);
    expect(libraryLaneMock).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: SPACE })
    );
    expect(pendingMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ workspaceId: SPACE })
    );
    expect(r.lens.filter.workspaceId).toBe(SPACE);
  });

  it("a queue question under a space does not read the whole queue", async () => {
    const r = await ask({
      query: "what is waiting on me",
      userId: USER,
      workspaceId: SPACE,
      catalog: [],
      limit: 5,
    });
    expect(queueMock).not.toHaveBeenCalled();
    expect(r.queue).toBeUndefined();
  });

  it("with no space nothing is filtered (unchanged)", async () => {
    const r = await ask({
      query: QUERY,
      userId: USER,
      workspaceId: null,
      catalog: [],
      limit: 5,
    });
    expect(ids(r, "procedural")).toEqual([
      "demo:film",
      "pod:rules",
      "other:film",
    ]);
    expect(ids(r, "episodic")).toEqual(["f-space", "f-linkedin", "f-other"]);
    expect(inSpaceMock).not.toHaveBeenCalled();
    expect(ids(r, "catalog")).toEqual([
      "sk-space",
      "rule-founder",
      "sk-elsewhere",
      "pb-space",
      "pb-pod",
      "pb-elsewhere",
    ]);
    expect(pendingMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ workspaceId: expect.anything() })
    );
  });
});

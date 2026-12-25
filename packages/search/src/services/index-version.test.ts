/**
 * Which collections a pod must reindex: those whose stamped index version is
 * below the indexer's. A pod that never stamped (every pod before this) is
 * behind on every versioned collection.
 */
import { describe, it, expect } from "vitest";
import { SEARCH_INDEX_VERSIONS, collectionsBehind } from "./index-version.js";

describe("collectionsBehind", () => {
  it("a pod with no stamp reindexes every versioned collection", () => {
    expect(collectionsBehind(undefined).sort()).toEqual(
      Object.keys(SEARCH_INDEX_VERSIONS).sort()
    );
    expect(collectionsBehind({})).toContain("entities");
  });

  it("entities are behind until stamped at the version that indexes the summary", () => {
    expect(SEARCH_INDEX_VERSIONS.entities).toBeGreaterThanOrEqual(2);
    expect(
      collectionsBehind({ ...SEARCH_INDEX_VERSIONS, entities: 1 })
    ).toEqual(["entities"]);
  });

  it("documents are versioned: a pod that only reindexed entities still holds owned bodies", () => {
    expect(SEARCH_INDEX_VERSIONS.documents).toBeGreaterThanOrEqual(1);
    expect(
      collectionsBehind({ ...SEARCH_INDEX_VERSIONS, documents: 0 })
    ).toEqual(["documents"]);
  });

  it("a pod stamped before boards were indexed by their written text reindexes documents", () => {
    expect(
      collectionsBehind({ ...SEARCH_INDEX_VERSIONS, documents: 1 })
    ).toEqual(["documents"]);
  });

  it("agents are versioned: a pod whose reindex refused every agent reindexes them (finding 2d40acc3)", () => {
    expect(SEARCH_INDEX_VERSIONS.agents).toBeGreaterThanOrEqual(1);
    expect(SEARCH_INDEX_VERSIONS.entities).toBeGreaterThanOrEqual(3);
    expect(
      collectionsBehind({
        ...SEARCH_INDEX_VERSIONS,
        entities: 2,
        agents: 0,
      }).sort()
    ).toEqual(["agents", "entities"]);
  });

  it("messages are versioned: a pod whose room messages were never indexed reindexes them (finding ff0173a7)", () => {
    expect(SEARCH_INDEX_VERSIONS.messages).toBeGreaterThanOrEqual(1);
    expect(
      collectionsBehind({ ...SEARCH_INDEX_VERSIONS, messages: 0 })
    ).toEqual(["messages"]);
  });

  it("a pod stamped at the current versions has nothing to reindex", () => {
    expect(collectionsBehind({ ...SEARCH_INDEX_VERSIONS })).toEqual([]);
  });
});

/**
 * A search with NO space searches the caller's whole pod floor.
 *
 * Founder, 3 Dec 2026: "nothing should be blocked into needing to filter per
 * space, we should be able to always, if we want, just be pod wide". With no
 * `workspaceId`, every collection is searched under its visibility floor
 * only (no space narrow), and the pod-wide kinds are in it: the caller's own
 * pod-wide entities, a pod-wide entity filed for a space the caller belongs
 * to (`homeWorkspaceId`), and the agents every caller may read (built-ins)
 * or owns. Passing a space narrows (the contrast that makes this non-vacuous).
 *
 * Real SearchService and filter; Typesense and the membership reads are
 * stand-ins at their boundary.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  searches: [] as Array<Record<string, unknown>>,
}));

vi.mock("../client.js", () => ({
  getTypesenseAdminClient: () => ({
    multiSearch: {
      perform: async (body: { searches: Array<Record<string, unknown>> }) => {
        h.searches.push(...body.searches);
        return {
          results: body.searches.map(() => ({ hits: [], found: 0 })),
        };
      },
    },
    collections: (collection: string) => ({
      documents: () => ({
        search: async (params: Record<string, unknown>) => {
          h.searches.push({ ...params, collection });
          return { hits: [], found: 0 };
        },
      }),
    }),
  }),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  getDb: async () => ({
    query: {
      workspaceMembers: {
        findMany: async () => [{ workspaceId: "ws-member" }],
      },
      // Pod-visible and owned spaces: one owned space.
      workspaces: { findMany: async () => [{ id: "ws-owned" }] },
    },
  }),
}));

import { SearchService } from "./search-service.js";

const USER = "11111111-2222-3333-4444-555555555555";

beforeEach(() => {
  h.searches = [];
});

const filterOf = (collection: string): string => {
  const s = h.searches.find((x) => x.collection === collection);
  if (!s) throw new Error(`${collection} was not searched`);
  return s.filter_by as string;
};

describe("search with no space: the whole pod floor", () => {
  it("searches every default collection, none narrowed to a space", async () => {
    await new SearchService().search({ query: "acme", userId: USER });
    const searched = h.searches.map((s) => s.collection);
    expect(searched).toEqual(
      expect.arrayContaining([
        "entities",
        "documents",
        "views",
        "channels",
        "agents",
      ])
    );
    for (const s of h.searches) {
      expect(s.filter_by as string).not.toContain("workspaceId:=");
    }
  });

  it("entities: own rows, rows shared into a caller's space, and pod-wide rows filed for one", async () => {
    await new SearchService().search({ query: "acme", userId: USER });
    const f = filterOf("entities");
    expect(f).toContain(`userId:=\`${USER}\``);
    expect(f).toContain("visibleInWorkspaces:=[");
    expect(f).toContain("homeWorkspaceId:=[");
    expect(f).toContain("`ws-member`");
    expect(f).toContain("`ws-owned`");
  });

  it("agents: the shared built-ins and the caller's own adjuncts, searched by name", async () => {
    await new SearchService().search({ query: "orchestrator", userId: USER });
    const agents = h.searches.find((s) => s.collection === "agents")!;
    expect(agents.filter_by).toBe(
      `((ownerType:=[\`system\`,\`provider\`] || ownerUserId:=\`${USER}\`))`
    );
    expect(agents.query_by).toBe("name,description");
  });

  it("a space, when passed, narrows (to it and the pod-wide records)", async () => {
    await new SearchService().search({
      query: "acme",
      userId: USER,
      workspaceId: "ws-member",
    });
    expect(filterOf("entities")).toContain(
      "(workspaceId:=`ws-member` || workspaceId:=`__pod_wide__`)"
    );
  });

  it("searchCollection with no space is pod-wide too", async () => {
    await new SearchService().searchCollection("entities", "acme", {
      userId: USER,
    });
    const f = filterOf("entities");
    expect(f).not.toContain("workspaceId:=");
    expect(f).toContain("homeWorkspaceId:=[");
  });
});

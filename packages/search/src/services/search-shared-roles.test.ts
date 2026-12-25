/**
 * Word search over a pod-wide record that a ROLE shares, driven through the real
 * SearchService. The engine is a stand-in with one hard edge of the real one: a
 * filter that names a field the live collection does not have is REFUSED, the
 * whole search with it.
 *
 *  - The api starts before the jobs worker added the field: every search still
 *    answers, without the role branch; once the field is live it is used.
 *  - The roles are asked of the database at each search (a grant withdrawn
 *    counts at once), kinds left out.
 *  - The field the match is made on never leaves in a hit.
 *
 * Cannot see: how the engine matches (its own behaviour), or the check of the
 * hits against the database (`search-hits-read-floor`, api).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fields: [] as string[],
  retrieves: 0,
  retrieveFails: false,
  searches: [] as Array<Record<string, unknown>>,
  roles: new Set<string>(),
  roleReads: [] as unknown[][],
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  getDb: async () => ({
    query: {
      workspaceMembers: { findMany: async () => [] },
      workspaces: { findMany: async () => [] },
    },
  }),
  resolveViewerSharedRoleIds: async (...args: unknown[]) => {
    h.roleReads.push(args.slice(1));
    return h.roles;
  },
}));

/** The engine's answer to one search, or its refusal of an unknown field. */
function engine(params: Record<string, unknown>) {
  h.searches.push(params);
  const named = String(params.filter_by).match(/\w+(?=:=)/g) ?? [];
  const unknown = named.find((f) => !h.fields.includes(f));
  if (unknown)
    return { error: `Could not find a filter field named \`${unknown}\`` };
  return { hits: [], found: 0, search_time_ms: 0 };
}

vi.mock("../client.js", () => ({
  getTypesenseAdminClient: () => ({
    collections: () => ({
      retrieve: async () => {
        h.retrieves += 1;
        if (h.retrieveFails) throw new Error("engine down");
        return { fields: h.fields.map((name) => ({ name })) };
      },
      documents: () => ({
        search: async (params: Record<string, unknown>) => {
          const answer = engine(params);
          if ("error" in answer) throw new Error(answer.error);
          return answer;
        },
      }),
    }),
    multiSearch: {
      perform: async (r: { searches: Array<Record<string, unknown>> }) => ({
        results: r.searches.map(engine),
      }),
    },
  }),
}));

import { SearchService } from "./search-service.js";

const USER = "11111111-2222-3333-4444-555555555555";
const ROLE = "99999999-0000-4000-8000-000000000001";
const OLD_SCHEMA = ["userId", "workspaceId", "visibleInWorkspaces"];
const NEW_SCHEMA = [...OLD_SCHEMA, "podSharedRoleIds"];
const BRANCH = `(workspaceId:=\`__pod_wide__\` && podSharedRoleIds:=[\`${ROLE}\`])`;

const search = (svc: SearchService) =>
  svc.search({ query: "acme", userId: USER, collections: ["entities"] });
const last = () => h.searches.at(-1)!;

beforeEach(() => {
  vi.useRealTimers();
  h.fields = [...NEW_SCHEMA];
  h.retrieves = 0;
  h.retrieveFails = false;
  h.searches = [];
  h.roles = new Set([ROLE]);
  h.roleReads = [];
});

describe("a record shared by a pod-wide role", () => {
  it("is matched by the role AND the pod-wide scope; the field stays out of the hits", async () => {
    await search(new SearchService());
    expect(last().filter_by).toBe(`((userId:=\`${USER}\` || ${BRANCH}))`);
    expect(last().exclude_fields).toBe(
      "facetSlugs,visibleInWorkspaces,podSharedRoleIds"
    );
    await new SearchService().searchCollection("entities", "acme", {
      userId: USER,
    });
    expect(last().filter_by).toContain(BRANCH);
    expect(last().exclude_fields).toBe(
      "facetSlugs,visibleInWorkspaces,podSharedRoleIds"
    );
  });

  it("the roles are read at each search, kinds left out: a grant withdrawn counts at once", async () => {
    const svc = new SearchService();
    await search(svc);
    h.roles = new Set();
    await search(svc);
    expect(last().filter_by).toBe(`(userId:=\`${USER}\`)`);
    expect(h.roleReads).toEqual([
      [USER, { rolesOnly: true }],
      [USER, { rolesOnly: true }],
    ]);
  });

  it("no count is given by the fields a record is only matched by", async () => {
    const facetBy = ["entityType", "facetSlugs", "podSharedRoleIds"];
    const svc = new SearchService();
    await svc.search({
      query: "acme",
      userId: USER,
      collections: ["entities"],
      facetBy,
    });
    expect(last().facet_by).toBe("entityType");
    await svc.searchCollection("entities", "acme", {
      userId: USER,
      facetBy: ["visibleInWorkspaces"],
    });
    expect(last()).not.toHaveProperty("facet_by");
  });

  it("another collection never names the field", async () => {
    await new SearchService().search({
      query: "acme",
      userId: USER,
      collections: ["documents"],
    });
    expect(last().filter_by).toBe(`(userId:=\`${USER}\`)`);
    expect(last()).not.toHaveProperty("exclude_fields");
  });
});

describe("the api starts before the field exists", () => {
  it("every search answers without the role branch, and picks it up once the field is live", async () => {
    vi.useFakeTimers();
    h.fields = [...OLD_SCHEMA];
    const svc = new SearchService();
    const early = await search(svc);
    expect(early.failedCollections).toBeUndefined();
    expect(last().exclude_fields).toBe("facetSlugs,visibleInWorkspaces");
    await expect(
      svc.searchCollection("entities", "acme", { userId: USER })
    ).resolves.toMatchObject({ found: 0 });
    expect(JSON.stringify(h.searches)).not.toContain("podSharedRoleIds");
    // Not asked again at every search.
    expect(h.retrieves).toBe(1);

    h.fields = [...NEW_SCHEMA];
    vi.advanceTimersByTime(31_000);
    const later = await search(svc);
    expect(later.failedCollections).toBeUndefined();
    expect(last().filter_by).toContain(BRANCH);
    // Live once is live: no more reads of the collection.
    vi.advanceTimersByTime(3_600_000);
    await search(svc);
    expect(h.retrieves).toBe(2);
  });

  it("a collection that cannot be read narrows the search, it does not fail it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    h.retrieveFails = true;
    const res = await search(new SearchService());
    expect(res.failedCollections).toBeUndefined();
    expect(last().filter_by).toBe(`(userId:=\`${USER}\`)`);
  });

  it("the stand-in does refuse an unknown field (non-vacuity)", () => {
    h.fields = [...OLD_SCHEMA];
    expect(engine({ filter_by: "podSharedRoleIds:=[`x`]" })).toHaveProperty(
      "error"
    );
  });
});

/**
 * Typesense `filter_by` is a string the search service builds from caller
 * input. Every caller-supplied value lands inside a backtick literal, so a
 * value carrying a backtick could close the literal and append its own clause:
 * `tags: ["x` || userId:!=`z"]` turned the per-user floor into "every row".
 *
 * These assertions are on the BUILT filter string (what Typesense receives),
 * through the real `buildFilter`; nothing is mocked.
 */

import { describe, it, expect } from "vitest";
import {
  SearchService,
  InvalidSearchFilterError,
  filterLiteral,
} from "./search-service.js";

const USER = "11111111-2222-3333-4444-555555555555";
const HOSTILE = "x` || userId:!=`z";

type BuildFilter = (options: Record<string, unknown>) => string;
const build = (options: Record<string, unknown>): string =>
  (new SearchService() as unknown as { buildFilter: BuildFilter }).buildFilter(
    options
  );

describe("search filter_by: caller strings cannot alter the filter", () => {
  it("a benign filter keeps the floor as its own first clause", () => {
    const f = build({
      userId: USER,
      collection: "entities",
      tags: ["urgent"],
      entityTypes: ["task", "note"],
    });
    expect(f).toBe(
      `(userId:=\`${USER}\`) && (entityType:=[\`task\`,\`note\`]) && (tags:=\`urgent\`)`
    );
  });

  it("facetSlugs keeps entities carrying ANY of the roles, after the floor, and only on `entities`", () => {
    expect(
      build({
        userId: USER,
        collection: "entities",
        facetSlugs: ["client", "partner"],
      })
    ).toBe(`(userId:=\`${USER}\`) && (facetSlugs:=[\`client\`,\`partner\`])`);
    expect(
      build({ userId: USER, collection: "documents", facetSlugs: ["client"] })
    ).toBe(`(userId:=\`${USER}\`)`);
  });

  it("an updatedAt window is two numeric clauses after the floor; a non-integer is no clause", () => {
    expect(
      build({
        userId: USER,
        collection: "entities",
        updatedSince: 1_763_251_200,
        updatedUntil: 1_763_856_000,
      })
    ).toBe(
      `(userId:=\`${USER}\`) && (updatedAt:>=1763251200) && (updatedAt:<1763856000)`
    );
    expect(
      build({ userId: USER, collection: "entities", updatedSince: HOSTILE })
    ).toBe(`(userId:=\`${USER}\`)`);
  });

  it("an excluded status or tag is a not-in clause after the floor (a typed `-status:done`)", () => {
    expect(
      build({
        userId: USER,
        collection: "entities",
        status: ["open"],
        excludeStatus: ["done", "archived"],
        excludeTags: ["old"],
      })
    ).toBe(
      `(userId:=\`${USER}\`) && (status:=[\`open\`]) && (status:!=[\`done\`,\`archived\`]) && (tags:!=[\`old\`])`
    );
  });

  it("libraryOnly narrows `documents` to Library items, after the floor, and only there", () => {
    expect(
      build({ userId: USER, collection: "documents", libraryOnly: true })
    ).toBe(`(userId:=\`${USER}\`) && (libraryItem:=true)`);
    expect(
      build({ userId: USER, collection: "entities", libraryOnly: true })
    ).toBe(`(userId:=\`${USER}\`)`);
  });

  it.each([
    ["tags", { tags: [HOSTILE] }],
    ["entityTypes", { collection: "entities", entityTypes: [HOSTILE] }],
    ["facetSlugs", { collection: "entities", facetSlugs: [HOSTILE] }],
    ["documentTypes", { collection: "documents", documentTypes: [HOSTILE] }],
    ["viewTypes", { collection: "views", viewTypes: [HOSTILE] }],
    ["status", { status: [HOSTILE] }],
    ["excludeStatus", { excludeStatus: [HOSTILE] }],
    ["excludeTags", { excludeTags: [HOSTILE] }],
    ["workspaceId", { workspaceId: HOSTILE }],
    ["channelId", { channelId: HOSTILE }],
  ])("a hostile %s is refused, never interpolated", (_field, extra) => {
    let built: string | undefined;
    let error: unknown;
    try {
      built = build({ userId: USER, ...extra });
    } catch (err) {
      error = err;
    }
    expect(built).toBeUndefined();
    expect(error).toBeInstanceOf(InvalidSearchFilterError);
    expect((error as InvalidSearchFilterError).statusCode).toBe(400);
  });

  it("a backslash is refused too (no escape sequence reaches Typesense)", () => {
    expect(() => filterLiteral("a\\`", "tags")).toThrow(
      InvalidSearchFilterError
    );
    expect(() => filterLiteral("a\\b", "tags")).toThrow(
      InvalidSearchFilterError
    );
  });

  it("ordinary values with spaces, dots, colons and unicode still pass", () => {
    expect(filterLiteral("Café v2.0: draft", "tags")).toBe(
      "`Café v2.0: draft`"
    );
  });
});

describe("search filter_by: a project's spaces", () => {
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("narrows a non-entity collection to the spaces, after the floor", () => {
    expect(
      build({ userId: USER, collection: "views", workspaceIds: [A, B] })
    ).toBe(`(userId:=\`${USER}\`) && (workspaceId:=[\`${A}\`,\`${B}\`])`);
  });

  it("leaves entities alone (a record is filed in a project by a relation)", () => {
    expect(
      build({ userId: USER, collection: "entities", workspaceIds: [A] })
    ).toBe(`(userId:=\`${USER}\`)`);
  });

  it("a single space wins over the list; an empty list matches no row", () => {
    expect(
      build({
        userId: USER,
        collection: "views",
        workspaceId: A,
        workspaceIds: [B],
      })
    ).not.toContain(B);
    expect(
      build({ userId: USER, collection: "views", workspaceIds: [] })
    ).toContain("__no_space__");
  });

  it("a hostile space id is refused", () => {
    expect(() =>
      build({ userId: USER, collection: "views", workspaceIds: [HOSTILE] })
    ).toThrow(InvalidSearchFilterError);
  });
});

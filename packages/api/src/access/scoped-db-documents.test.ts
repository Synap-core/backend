/**
 * A scoped read of `documents` never loads `working_state`.
 *
 * `documents.working_state` is the live Y.Doc of the document's room as base64
 * text (rewritten every 10 s by the realtime server, often larger than the
 * document). Only the realtime room reads it, straight from the database. The
 * scoped door is the one door the API's documents reads go through
 * (`loadReadableDocument` is `documents.get`'s first read), so it leaves the
 * column out unless a caller names its own `columns`.
 *
 * The database is mocked: what is pinned is the options the door hands the
 * relational query.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const { findFirstSpy, findManySpy } = vi.hoisted(() => ({
  findFirstSpy: vi.fn(),
  findManySpy: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        documents: { findFirst: findFirstSpy, findMany: findManySpy },
      },
    },
  };
});

vi.mock("./grant-read.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, grantReadPredicate: () => undefined };
});

import { documents, entities } from "@synap/database/schema";
import { eq } from "drizzle-orm";
import { AccessContext, scopedDb, registerVisibility } from "./index.js";
import { withDefaultColumns } from "./scoped-db.js";

// The real `documents` registration builds its predicate on the database
// (exposure and grant subqueries), which this test does not have. Register the
// SAME table with a plain owner rule and the mocked query: what is pinned is
// the options the door hands the relational query, not the visibility rule.
registerVisibility({
  table: documents,
  query: () => ({ findFirst: findFirstSpy, findMany: findManySpy }),
  rule: {
    kind: "workspaceOwned",
    workspaceColumn: documents.workspaceId,
    userColumn: documents.userId,
  },
});

const op = AccessContext.operator({ userId: "u1" });

beforeEach(() => {
  vi.clearAllMocks();
  findFirstSpy.mockResolvedValue(undefined);
  findManySpy.mockResolvedValue([]);
});

describe("scopedDb: documents reads leave working_state out", () => {
  it("findFirst with no columns asks for every column but workingState", async () => {
    await scopedDb(op).findFirst(documents, { where: eq(documents.id, "d1") });
    expect(findFirstSpy).toHaveBeenCalledTimes(1);
    expect(findFirstSpy.mock.calls[0]![0]).toMatchObject({
      columns: { workingState: false },
    });
  });

  it("findMany with no columns does the same", async () => {
    await scopedDb(op).findMany(documents, { where: eq(documents.id, "d1") });
    expect(findManySpy.mock.calls[0]![0]).toMatchObject({
      columns: { workingState: false },
    });
  });

  it("a caller's own columns are kept as given", async () => {
    await scopedDb(op).findFirst(documents, { columns: { id: true } });
    expect(findFirstSpy.mock.calls[0]![0].columns).toEqual({ id: true });
  });
});

describe("withDefaultColumns", () => {
  it("adds the exclusion for documents only", () => {
    expect(withDefaultColumns(documents, {})).toEqual({
      columns: { workingState: false, structure: false, follows: false },
    });
    expect(withDefaultColumns(entities, {})).toEqual({});
    expect(withDefaultColumns({}, {})).toEqual({});
  });
});

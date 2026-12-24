/**
 * A delete that did not reach the index is a MISS, not "not found".
 *
 * Finding 31554d20: while Typesense was wedged (1-3 Dec 2026) every delete
 * failed with 503, and `indexNow` swallowed it as "may not exist", so the
 * search worker never recorded the miss and the index kept the deleted rows.
 * Only a real 404 is "nothing to delete". Real IndexingService and the real
 * Typesense error shape (`httpStatus`, set by typesense-js ApiCall).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ deleteError: null as unknown }));

vi.mock("../client.js", () => ({
  getTypesenseAdminClient: () => ({
    collections: () => ({
      documents: () => ({
        delete: async () => {
          if (h.deleteError) throw h.deleteError;
        },
      }),
    }),
  }),
}));

import { IndexingService, isTypesenseNotFound } from "./indexing-service.js";

function typesenseError(name: string, httpStatus: number): Error {
  const e = new Error(`Request failed with HTTP code ${httpStatus}`);
  e.name = name;
  (e as Error & { httpStatus: number }).httpStatus = httpStatus;
  return e;
}

beforeEach(() => {
  h.deleteError = null;
});

describe("indexNow delete", () => {
  const del = () =>
    new IndexingService().indexNow({
      collection: "entities",
      operation: "delete",
      documentId: "e-1",
      timestamp: 1,
    });

  it("a 404 is nothing to delete", async () => {
    h.deleteError = typesenseError("ObjectNotFound", 404);
    await expect(del()).resolves.toBeUndefined();
  });

  it("a 503 (search not ready) throws, so the caller records the miss", async () => {
    h.deleteError = typesenseError("ServerError", 503);
    await expect(del()).rejects.toThrow("503");
  });

  it("a refused connection throws", async () => {
    h.deleteError = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    });
    await expect(del()).rejects.toThrow("ECONNREFUSED");
  });

  it("isTypesenseNotFound reads only a 404", () => {
    expect(isTypesenseNotFound(typesenseError("ObjectNotFound", 404))).toBe(
      true
    );
    expect(isTypesenseNotFound(typesenseError("ServerError", 503))).toBe(false);
    expect(isTypesenseNotFound(null)).toBe(false);
  });
});

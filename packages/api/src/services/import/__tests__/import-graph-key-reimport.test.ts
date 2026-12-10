import { describe, it, expect } from "vitest";

import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { computeImportGraphIdempotencyKey } from "../../../utils/pending-capture-dedup.js";
import { IMPORT_SOURCE_DOCUMENT_PROPERTY } from "../../../import/import-stable-identity.js";

/**
 * The import graph's dedup key and a re-import (intake plan wave 2):
 *  - the per-run pointer to the staged source document is not content: a
 *    re-sent analyze in a new session (new staged rows) still dedups;
 *  - a re-import's update of a file (its patch names `sourcePath`) IS
 *    content: an update-only run is stampable, and a later edit of the same
 *    file files its own proposal;
 *  - any other update (an identity fill) is left out, as before.
 */

const created = (properties: Record<string, unknown>) =>
  ({
    op: "create_entity",
    ref: "t1",
    profileSlug: "note",
    title: "A",
    properties,
  }) satisfies CompositeProposalOperation;

const update = (properties: Record<string, unknown>) =>
  ({
    op: "update_entity",
    ref: "t2",
    entityId: "11111111-1111-4111-8111-111111111111",
    patch: { properties },
  }) satisfies CompositeProposalOperation;

const key = (operations: CompositeProposalOperation[]) =>
  computeImportGraphIdempotencyKey({ workspaceId: null, operations });

describe("computeImportGraphIdempotencyKey — re-import", () => {
  it("leaves the staged source document out of the key", () => {
    expect(
      key([created({ content: "a", [IMPORT_SOURCE_DOCUMENT_PROPERTY]: "d1" })])
    ).toBe(
      key([created({ content: "a", [IMPORT_SOURCE_DOCUMENT_PROPERTY]: "d2" })])
    );
    expect(
      key([created({ content: "a", [IMPORT_SOURCE_DOCUMENT_PROPERTY]: "d1" })])
    ).toBe(key([created({ content: "a" })]));
  });

  it("an update-only re-run is stampable, and each edit has its own key", () => {
    const first = key([
      update({ content: "v2", sourcePath: "a.md", contentHash: "h2" }),
    ]);
    const second = key([
      update({ content: "v3", sourcePath: "a.md", contentHash: "h3" }),
    ]);
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(first).not.toBe(second);
    expect(first).toBe(
      key([update({ content: "v2", sourcePath: "a.md", contentHash: "h2" })])
    );
  });

  it("an identity fill (no import keys) stays out of the key, as before", () => {
    const base = key([created({ content: "a" })]);
    expect(key([created({ content: "a" }), update({ email: "x@y.z" })])).toBe(
      base
    );
    expect(key([update({ email: "x@y.z" })])).toBeNull();
  });
});

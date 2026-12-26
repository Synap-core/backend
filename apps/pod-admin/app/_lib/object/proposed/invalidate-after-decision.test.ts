/**
 * A decided change refreshes the document's versions too (versions UX F7): an
 * approved edit saves a revision, and the time panel's list and the page's
 * release mark read the same cache, so neither waits for a reload.
 */
import { describe, expect, it } from "vitest";
import { invalidateAfterDecision } from "./proposed-changes-model";

describe("invalidateAfterDecision", () => {
  it("refreshes the waiting list, activity and the document's versions", () => {
    const calls: unknown[] = [];
    const door = (name: string) => ({
      invalidate: (input?: unknown) => calls.push([name, input]),
    });
    invalidateAfterDecision(
      {
        proposals: { list: door("proposals.list") },
        activity: { list: door("activity.list") },
        documents: { versions: { list: door("versions.list") } },
      },
      "doc-1"
    );
    expect(calls).toEqual([
      ["proposals.list", undefined],
      ["activity.list", undefined],
      ["versions.list", { documentId: "doc-1" }],
    ]);
  });
});

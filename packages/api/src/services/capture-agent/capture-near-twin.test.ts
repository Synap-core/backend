/**
 * A capture item refused onto an open near-twin (founder decision a74280cf):
 * the refusal read before the item is emptied into a link, the op that
 * appends its evidence to the twin, the sentence the caller reads, and a
 * twin the caller declared distinct.
 */

import { describe, it, expect } from "vitest";
import {
  nearTwinAdvice,
  nearTwinAdviceWarnings,
  nearTwinEvidenceOps,
  nearTwinRefusal,
  nearTwinWarnings,
  withoutDeclaredDistinct,
} from "./capture-near-twin.js";
import type { NearTwin } from "../duplicates/near-twin.js";

const APPEND_TO = { property: "evidence", maxChars: 2000 };

const TWIN: NearTwin = {
  id: "11111111-2222-4333-8444-555555555555",
  title: "A finding stays open after its PR merges",
  kind: "finding",
  status: "open",
  statusCategory: "open",
  similarity: 0.93,
  band: "twin",
  refusable: true,
  appendValue: "9 Dec: 8 findings still open",
};

describe("nearTwinRefusal", () => {
  it("takes the item's value of the posture's appendTo property, else its body", () => {
    const withEvidence = nearTwinRefusal(
      {
        ref: "f1",
        profileSlug: "finding",
        title: "Merged PR never closes its finding",
        properties: { evidence: " session 42 " },
      },
      TWIN,
      APPEND_TO
    );
    expect(withEvidence).toEqual({
      forRef: "f1",
      forTitle: "Merged PR never closes its finding",
      twin: {
        id: TWIN.id,
        title: TWIN.title,
        status: "open",
        similarity: 0.93,
      },
      appendTo: APPEND_TO,
      evidenceBefore: TWIN.appendValue,
      evidenceAdded: "session 42",
    });
    expect(
      nearTwinRefusal(
        { ref: "f2", profileSlug: "finding", description: "the body" },
        TWIN,
        APPEND_TO
      ).evidenceAdded
    ).toBe("the body");
    expect(
      nearTwinRefusal({ ref: "f3", profileSlug: "finding" }, TWIN).evidenceAdded
    ).toBeNull();
  });
});

describe("nearTwinEvidenceOps", () => {
  const refusal = (
    added: string | null,
    before: string | null = TWIN.appendValue,
    appendTo: typeof APPEND_TO | undefined = APPEND_TO
  ) => ({
    forRef: "f",
    forTitle: null,
    twin: { id: TWIN.id, title: TWIN.title, status: "open", similarity: 0.9 },
    ...(appendTo ? { appendTo } : {}),
    evidenceBefore: before,
    evidenceAdded: added,
  });

  it("appends every new line once, in one op per twin", () => {
    expect(
      nearTwinEvidenceOps([
        refusal("session 42"),
        refusal("session 42"),
        refusal("session 43"),
      ])
    ).toEqual([
      {
        op: "update_entity",
        ref: `near-twin-evidence:${TWIN.id}`,
        entityId: TWIN.id,
        patch: {
          properties: {
            evidence: `${TWIN.appendValue}\nsession 42\nsession 43`,
          },
        },
      },
    ]);
  });

  it("writes the posture's property, whatever it is called", () => {
    expect(
      nearTwinEvidenceOps([
        refusal("seen again", "old", { property: "notes", maxChars: 100 }),
      ])
    ).toEqual([
      expect.objectContaining({
        patch: { properties: { notes: "old\nseen again" } },
      }),
    ]);
  });

  it("files nothing without appendTo, when the item adds nothing, the twin has it, or the cap would pass", () => {
    expect(nearTwinEvidenceOps([refusal("new", "old", undefined)])).toEqual([]);
    expect(nearTwinEvidenceOps([refusal(null)])).toEqual([]);
    expect(nearTwinEvidenceOps([refusal("8 findings still open")])).toEqual([]);
    expect(
      nearTwinEvidenceOps([
        refusal("x".repeat(20), "y".repeat(APPEND_TO.maxChars - 10)),
      ])
    ).toEqual([]);
    expect(nearTwinEvidenceOps([refusal("first", null)])).toEqual([
      expect.objectContaining({
        patch: { properties: { evidence: "first" } },
      }),
    ]);
  });
});

describe("nearTwinWarnings", () => {
  it("names the twin, says whether the evidence landed, and how to file it anyway", () => {
    const r = nearTwinRefusal(
      {
        ref: "f1",
        profileSlug: "finding",
        title: "Merged PR never closes its finding",
        properties: { evidence: "session 42" },
      },
      TWIN,
      APPEND_TO
    );
    const [line] = nearTwinWarnings([r]);
    expect(line).toContain('"Merged PR never closes its finding"');
    expect(line).toContain(TWIN.id);
    expect(line).toContain("similarity 0.93");
    expect(line).toContain("Its evidence was appended to that one.");
    expect(line).toContain(`distinctFrom: ["${TWIN.id}"]`);
    const [full] = nearTwinWarnings([r], []);
    expect(full).toContain("was NOT appended");
  });
});

describe("withoutDeclaredDistinct", () => {
  it("drops only the similar_claim twins named distinct; clear when none is left", () => {
    const check = {
      status: "possible" as const,
      subject: "entity" as const,
      candidates: [
        {
          ref: "record" as const,
          id: "AAA",
          kind: "finding",
          title: null,
          why: "similar_claim" as const,
        },
        {
          ref: "record" as const,
          id: "bbb",
          kind: "finding",
          title: null,
          why: "same_name" as const,
        },
      ],
    };
    const distinct = new Set(["aaa", "bbb"]);
    expect(withoutDeclaredDistinct(check, distinct).candidates).toEqual([
      check.candidates[1],
    ]);
    const onlyClaim = { ...check, candidates: [check.candidates[0]!] };
    expect(withoutDeclaredDistinct(onlyClaim, distinct)).toEqual({
      ...onlyClaim,
      candidates: [],
      status: "clear",
    });
  });
});

describe("nearTwinAdvice", () => {
  const possible: NearTwin = {
    ...TWIN,
    id: "22222222-2222-4333-8444-555555555555",
    similarity: 0.72,
    band: "possible",
    refusable: false,
  };
  const fixed: NearTwin = {
    ...TWIN,
    id: "33333333-2222-4333-8444-555555555555",
    status: "fixed",
    statusCategory: "done",
    refusable: false,
  };
  const item = { ref: "f1", title: "New one" };

  it("advises on every non-refusable near-match, minus the ones declared distinct", () => {
    const advice = nearTwinAdvice(item, [TWIN, possible, fixed], new Set());
    expect(advice.map((a) => [a.twin.id, a.twin.band])).toEqual([
      [possible.id, "possible"],
      [fixed.id, "twin"],
    ]);
    expect(
      nearTwinAdvice(item, [possible], new Set([possible.id.toLowerCase()]))
    ).toEqual([]);
  });

  it("says it was filed, what it may be, and what to do", () => {
    const [p, f] = nearTwinAdviceWarnings(
      nearTwinAdvice(item, [possible, fixed], new Set())
    );
    expect(p).toBe(
      `"New one" was filed, and may be the same as the open record ${possible.id} "${TWIN.title}" (similarity 0.72). ` +
        "If it is the same problem, add this evidence to that one (synap_update_entity) and drop the new one."
    );
    expect(f).toContain("the fixed record");
    expect(f).toContain("coming back");
  });
});

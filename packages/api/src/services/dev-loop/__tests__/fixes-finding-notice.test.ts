/**
 * What the room of the session a PR names reads after its `Fixes-finding:`
 * lines ran (founder decision a74280cf): every finding the PR named, moved or
 * not and why; a replay says nothing new.
 */

import { describe, it, expect } from "vitest";
import type { PullRequestEvent } from "@synap-core/types";
import { fixesFindingNoticeLine } from "../sweep-notice.js";

const event = {
  repo: "Synap-core/backend",
  number: 2001,
  url: "https://github.com/Synap-core/backend/pull/2001",
  base: "main",
  intoDefault: true,
} as PullRequestEvent;

describe("fixesFindingNoticeLine", () => {
  it("names each finding and what happened to it", () => {
    const line = fixesFindingNoticeLine(event, [
      {
        named: "c79d7be2",
        findingId: "c79d7be2-d47f-4eb0-9e2f-6f0673688cdd",
        title: "A finding stays open",
        from: "open",
        fromCategory: "open",
        result: "fixed",
        evidenceAppended: true,
      },
      {
        named: "aaaaaa11",
        findingId: "aaaaaa11-0000-4000-8000-000000000000",
        title: null,
        from: "wont_fix",
        fromCategory: "lost",
        result: "already_settled",
        evidenceAppended: false,
      },
      { named: "bbbbbb22", result: "not_found" },
      {
        named: "abcdef",
        result: "ambiguous",
        reason: "abcdef matches 2 findings: name more of the id.",
      },
    ]);
    expect(line).toBe(
      'Synap-core/backend#2001 Fixes-finding: c79d7be2 "A finding stays open" moved from open to fixed; ' +
        "aaaaaa11 is wont_fix: left untouched; " +
        "bbbbbb22: no finding you can see has this id; " +
        "abcdef: not moved (ambiguous: abcdef matches 2 findings: name more of the id)."
    );
  });

  it("a replay (already fixed, the PR already in its evidence) says nothing", () => {
    expect(
      fixesFindingNoticeLine(event, [
        {
          named: "c79d7be2",
          findingId: "c79d7be2-d47f-4eb0-9e2f-6f0673688cdd",
          from: "fixed",
          fromCategory: "done",
          result: "already_settled",
          evidenceAppended: false,
        },
      ])
    ).toBeNull();
  });
});

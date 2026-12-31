/**
 * The union's three follow-ups, pure over the rows the router fetches:
 * proposed decisions that are not urgent leave the headline as ONE row; an
 * owed ask names its cause; a session whose agent is not running says why.
 *
 * NO DATABASE (the reads: `needs-you-followups.pglite.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { REVIEW_SET_MAX_IDS } from "@synap-core/types/proposals";
import { resolveCannotRunLine } from "@synap-core/types/vocabulary";
import {
  countNeedsYou,
  signalFromPermissionSession,
  unionNeedsYou,
  type LandedNeedSignalInput,
  type PermissionSessionSignalInput,
} from "./needs-you-union.js";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const HOUR = 3_600_000;

function decision(
  id: string,
  extra: Partial<LandedNeedSignalInput> = {}
): LandedNeedSignalInput {
  return {
    kind: "decision",
    id,
    name: id,
    action: "decide",
    landedAt: new Date(NOW.getTime() - HOUR),
    ...extra,
  };
}

const accessRequests = (landed: LandedNeedSignalInput[]) => ({
  issuers: [],
  applications: [],
  landed,
});

const read = (landed: LandedNeedSignalInput[]) => ({
  list: unionNeedsYou({
    clusters: [],
    notifications: [],
    owedSlots: [],
    accessRequests: accessRequests(landed),
    now: NOW,
  }),
  count: countNeedsYou({
    distinctClusters: 0,
    clustersTruncated: false,
    clusters: [],
    notifications: [],
    notificationsTruncated: false,
    owedSlots: [],
    owedTruncated: false,
    accessRequests: accessRequests(landed),
    now: NOW,
  }),
});

describe("a proposed decision in the union", () => {
  const { list, count } = read([
    decision("overdue", { dueAt: new Date(NOW.getTime() - HOUR) }),
    decision("near", { dueAt: new Date(NOW.getTime() + 23 * HOUR) }),
    decision("waited", { holdsLiveWork: true }),
    decision("far", { dueAt: new Date(NOW.getTime() + 25 * HOUR) }),
    decision("quiet"),
  ]);

  it("keeps its own card when due, near due, or a live session waits", () => {
    expect(
      list
        .filter((s) => !s.needsYouClass)
        .map((s) => s.id)
        .sort()
    ).toEqual([
      "access:landed:decision:near",
      "access:landed:decision:overdue",
      "access:landed:decision:waited",
    ]);
  });

  it("is otherwise in ONE row, out of the headline, whose door is the set", () => {
    const grouped = list.filter((s) => s.needsYouClass);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]).toMatchObject({
      needsYouClass: "changes_to_review",
      reviewLater: true,
      count: 2,
      target: { kind: "decision-set", id: "far,quiet" },
      action: { kind: "door", door: "target:open" },
    });
    expect(grouped[0]!.title).toContain("to review");
  });

  it("the count says what the list draws", () => {
    expect(count.needsYou).toBe(3);
    expect(count.requests).toBe(3);
    expect(count.folds.changesToReview).toBe(1);
    expect(count.reviewLater).toBe(1);
  });

  it("splits past the set page's id limit", () => {
    const many = Array.from({ length: REVIEW_SET_MAX_IDS + 1 }, (_, i) =>
      decision(`d${i}`)
    );
    const out = read(many);
    expect(out.list.map((s) => s.target!.id.split(",").length).sort()).toEqual([
      1,
      REVIEW_SET_MAX_IDS,
    ]);
    expect(out.list.every((s) => /\([12]\/2\)$/.test(s.title))).toBe(true);
    expect(out.count.needsYou).toBe(0);
    expect(out.count.folds.changesToReview).toBe(2);
  });
});

describe("why the agent is not running", () => {
  const why = (
    notRunning: Partial<NonNullable<PermissionSessionSignalInput["notRunning"]>>
  ) =>
    signalFromPermissionSession(
      {
        id: "s",
        title: "Ship",
        goal: null,
        runnerState: null,
        since: NOW,
        notRunning: { agentUserId: "a", agentName: "Codex", ...notRunning },
      },
      NOW
    ).why;

  const lastLine = { from: "Codex", text: "Pushed the branch." };
  const cannotRun = "GITHUB_PUSH_NOT_GRANTED";

  it("the open block's sentence first", () => {
    expect(why({ blockWhy: "The disk is full.", cannotRun, lastLine })).toBe(
      "The disk is full."
    );
  });

  it("else the held code's", () => {
    expect(why({ cannotRun, lastLine })).toBe(
      resolveCannotRunLine({ code: cannotRun })
    );
  });

  it("else the agent's last room line", () => {
    expect(why({ lastLine })).toBe("Last from Codex: Pushed the branch.");
  });

  it("else 'Agent not running'", () => {
    expect(why({})).toBe("Agent not running");
  });
});

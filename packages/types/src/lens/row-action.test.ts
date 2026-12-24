/**
 * A Needs-you row draws the pod's `action` and `why` (decision ff90e1a7: a
 * card with nothing to do is not a card). Rules out: a session nobody runs
 * that shows no reason and no button, and an answer with no buttons.
 */
import { describe, expect, it } from "vitest";
import { lensItemsOfClass } from "./page-model.js";
import type { LensNeedsYouSignal } from "./rows.js";

const signal = (over: Partial<LensNeedsYouSignal>): LensNeedsYouSignal => ({
  id: "permission:s1",
  kind: "session-permission",
  title: "Fix the sync",
  count: 1,
  repeatCount: 1,
  category: "ai",
  groupKey: null,
  ageBucket: "recent",
  target: { kind: "session", id: "s1" },
  ...over,
});

const rowOf = (s: LensNeedsYouSignal) =>
  lensItemsOfClass([s], "blocking")[0]!.row;

describe("Needs-you row: its action and its why", () => {
  it("a session nobody runs: the why as its line, the agent, the door and the smaller one", () => {
    const row = rowOf(
      signal({
        waitKind: "agent_not_running",
        why: "Agent not running",
        notRunningAgent: { agentUserId: "a1", name: "Claude Code" },
        action: {
          kind: "door",
          door: "pod-admin:settings/review#github-push",
          label: "Open the setting",
          secondary: ["session:hand-off"],
        },
      })
    );
    expect(row.reason).toBe("Agent not running");
    expect(row.verb).toEqual({ action: "open", label: "Open the setting" });
    expect(row.act).toEqual({
      door: "pod-admin:settings/review#github-push",
      label: "Open the setting",
      secondary: [{ door: "session:hand-off", label: "Hand to another agent" }],
    });
    expect(row.by?.label).toBe("Claude Code");
  });

  it("the primary door keeps what it opens", () => {
    const row = rowOf(
      signal({
        action: {
          kind: "door",
          door: "access-request:allow",
          label: "Allow",
          ref: "request-1",
        },
      })
    );
    expect(row.act?.ref).toBe("request-1");
  });

  it("a terminal wait says its why", () => {
    expect(rowOf(signal({ why: "Waiting for your permission" })).reason).toBe(
      "Waiting for your permission"
    );
  });

  it("an answer action draws its yes and no", () => {
    const row = rowOf(
      signal({
        kind: "owed-slot",
        why: "A long description of what is missing.",
        action: {
          kind: "answer",
          question: "Ship it?",
          answers: [
            { key: "yes", label: "Ship", recommended: true, tone: "success" },
            {
              key: "no",
              label: "Hold",
              recommended: false,
              tone: "textSecondary",
            },
          ],
        },
      })
    );
    expect(row.answers?.map((a) => [a.label, a.tone])).toEqual([
      ["Ship", "positive"],
      ["Hold", "neutral"],
    ]);
    expect(row.act).toBeUndefined();
    // An owed slot's why is its description, never the reason line.
    expect(row.reason).toBeNull();
  });
});

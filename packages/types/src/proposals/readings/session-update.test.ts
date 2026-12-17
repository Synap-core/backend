/**
 * A session update read as what it changes (founder, 29 Nov 2026: the page
 * drew "Criteria" and "ExpectedOutputs" as raw arrays). Shapes are the pod's
 * real `focus_session/update` rows (proposals bcd7fd67, 54e757ea): the patch
 * as `request.data`, the session as it was as the row's `before`.
 */
import { describe, expect, it } from "vitest";
import { SESSION_UPDATE_KEYS, sessionUpdateView } from "./session-update.js";

const C = (key: string, statement: string) => ({
  key,
  statement,
  check: { kind: "judge" },
});

describe("sessionUpdateView", () => {
  it("criteria are replaced wholesale: added, rewritten, dropped, unchanged counted", () => {
    const v = sessionUpdateView(
      {
        id: "s1",
        criteria: [
          C("kept", "Typecheck passes"),
          C("rewritten", "Each slice gated once, at the pushed sha"),
          C("new", "The refused word lives in the vocabulary"),
        ],
      },
      {
        criteria: [
          C("kept", "Typecheck passes"),
          C("rewritten", "Each slice gated"),
          C("gone", "Screenshots attached"),
        ],
        expectedOutputs: [],
      }
    )!;
    expect(v.criteria).toEqual([
      {
        key: "rewritten",
        statement: "Each slice gated once, at the pushed sha",
        was: "Each slice gated",
        change: "changed",
      },
      {
        key: "new",
        statement: "The refused word lives in the vocabulary",
        change: "added",
      },
      { key: "gone", statement: "Screenshots attached", change: "removed" },
    ]);
    expect(v.criteriaUnchanged).toBe(1);
  });

  it("outputs are upserted: a new key is added, the same one unchanged is not drawn", () => {
    const commit = {
      key: "commit-browser-61dbf0a6",
      kind: "commit",
      label: "browser@61dbf0a6 refactor(settings): switch words",
      ref: { url: "https://github.com/Synap-core/browser/commit/61dbf0a6" },
    };
    const v = sessionUpdateView(
      { expectedOutputs: [commit, { key: "pr", label: "Backend PR" }] },
      { expectedOutputs: [{ key: "pr", label: "Backend PR" }] }
    )!;
    expect(v.outputs).toEqual([
      {
        key: "commit-browser-61dbf0a6",
        label: commit.label,
        kind: "commit",
        href: commit.ref.url,
        change: "added",
      },
    ]);
  });

  it("names the step and the output it marks done in words, never their keys", () => {
    const v = sessionUpdateView(
      { currentStage: "pr-opened", completeOutput: "pull-request" },
      {
        expectedOutputs: [{ key: "pull-request", label: "Backend PR #1420" }],
      }
    )!;
    expect(v.stage).toBe("Pr opened");
    expect(v.completes).toEqual(["Backend PR #1420"]);
    // A key the session never listed still reads as words.
    expect(
      sessionUpdateView({ completeOutput: "pull-request" }, null)!.completes
    ).toEqual(["Pull request"]);
  });

  it("the step and outputs read by the names the session declares (`sessionStage`, `sessionOutputs`)", () => {
    const v = sessionUpdateView(
      {
        currentStage: "pr-opened",
        completeOutput: "pull-request",
        retireOutput: "screenshots",
      },
      null,
      {
        stage: { key: "pr-opened", label: "PR opened and gated" },
        outputs: [
          { key: "pull-request", label: "Pull request on backend" },
          { key: "screenshots", label: "Screenshots of the page" },
        ],
      }
    )!;
    expect(v.stage).toBe("PR opened and gated");
    expect(v.completes).toEqual(["Pull request on backend"]);
    expect(v.withdraws).toEqual(["Screenshots of the page"]);
  });

  it("reads the agent's reason for a withdrawal, and only beside a withdrawal", () => {
    const v = sessionUpdateView(
      {
        retireOutput: "screenshots",
        retireReason: "  Superseded by the video  ",
      },
      null
    )!;
    expect(v.withdrawReason).toBe("Superseded by the video");
    // A reason with nothing withdrawn says nothing: no orphan line.
    expect(
      sessionUpdateView({ retireReason: "why", progress: 10 }, null)
    ).not.toHaveProperty("withdrawReason");
    // No reason, no key: the card has nothing to draw.
    expect(
      sessionUpdateView({ retireOutput: "screenshots" }, null)
    ).not.toHaveProperty("withdrawReason");
    // The reading owns the key, so it is never drawn as a raw field too.
    expect(SESSION_UPDATE_KEYS.has("retireReason")).toBe(true);
  });

  it("carries the step's and the outputs' KEYS, so a surface places them on the session by key (D1)", () => {
    const v = sessionUpdateView(
      {
        currentStage: "pr-opened",
        completeOutput: "pull-request",
        retireOutput: "screenshots",
      },
      null,
      {
        stage: { key: "pr-opened", label: "PR opened and gated" },
        outputs: [{ key: "pull-request", label: "Pull request on backend" }],
      }
    )!;
    expect(v.stageKey).toBe("pr-opened");
    expect(v.completeKeys).toEqual(["pull-request"]);
    expect(v.withdrawKeys).toEqual(["screenshots"]);
    const only = sessionUpdateView({ progress: 40 }, null)!;
    expect([only.stageKey, only.completeKeys, only.withdrawKeys]).toEqual([
      null,
      [],
      [],
    ]);
  });

  it("no declared name (an older pod, an unreadable session): the key's words", () => {
    const v = sessionUpdateView(
      { currentStage: "pr-opened", completeOutput: "pull-request" },
      null,
      // A name for ANOTHER key never names this one.
      { stage: { key: "review", label: "Review" }, outputs: [] }
    )!;
    expect(v.stage).toBe("Pr opened");
    expect(v.completes).toEqual(["Pull request"]);
  });

  it("a patch that restates every criterion still owns them: no raw array falls through", () => {
    const v = sessionUpdateView(
      { criteria: [C("a", "One")] },
      { criteria: [C("a", "One")] }
    );
    expect(v?.criteria).toEqual([]);
    expect(v?.criteriaUnchanged).toBe(1);
  });

  it("a hand-off reads as one roster line: who it is handed to, or taken off", () => {
    const handed = sessionUpdateView(
      { id: "s1", addAgentId: "a1", agentName: "Claude Code on devbox" },
      null
    );
    expect(handed?.roster).toEqual({
      change: "added",
      agentId: "a1",
      agentName: "Claude Code on devbox",
    });
    const off = sessionUpdateView({ id: "s1", removeAgentId: "a1" }, null);
    expect(off?.roster).toEqual({
      change: "removed",
      agentId: "a1",
      agentName: null,
    });
    // The agent's id and name are the reading's, never plain fields.
    expect(SESSION_UPDATE_KEYS.has("addAgentId")).toBe(true);
    expect(SESSION_UPDATE_KEYS.has("removeAgentId")).toBe(true);
    expect(SESSION_UPDATE_KEYS.has("agentName")).toBe(true);
  });

  it("a REASSIGN (both halves in one request) reads as the hand-off, naming who it replaces", () => {
    const v = sessionUpdateView(
      {
        id: "s1",
        addAgentId: "a2",
        agentName: "Codex",
        removeAgentId: "a1",
        removedAgentName: "Claude Code",
      },
      null
    );
    expect(v?.roster).toEqual({
      change: "added",
      agentId: "a2",
      agentName: "Codex",
      replaces: { agentId: "a1", agentName: "Claude Code" },
    });
    expect(SESSION_UPDATE_KEYS.has("removedAgentName")).toBe(true);
  });

  it("nothing it owns: null", () => {
    expect(sessionUpdateView({ id: "s1", sessionName: "x" }, null)).toBeNull();
    expect(sessionUpdateView(null, null)).toBeNull();
  });
});

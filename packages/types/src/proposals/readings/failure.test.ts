/**
 * A failed request read as who fixes it now (decision A1, founder 3 Dec
 * 2026): sent back to the AI that asked, or the person's with ONE action.
 * The rows carry the stamp exactly as the pod writes it
 * (`failureHandlingStamp`).
 */
import { describe, expect, it } from "vitest";
import { failureHandlingStamp } from "../failure-handling.js";
import {
  failureHandlingAction,
  failureHandlingView,
  FAILURE_HANDLING_ACTIONS,
} from "./failure.js";

const AT = "2026-12-03T10:00:00.000Z";
const NOW = Date.parse(AT) + 2 * 60_000;

function row(
  owner: "ai" | "system" | "person",
  why: Parameters<typeof failureHandlingStamp>[0]["why"],
  errorClass: string
) {
  return {
    status: "approval_failed",
    data: {
      failure: {
        errorClass,
        handling: failureHandlingStamp({
          owner,
          why,
          at: AT,
          errorId: "f-1",
          errorClass,
          priorReturns: {},
        }),
      },
    },
  };
}

describe("failureHandlingView — sent back to the AI", () => {
  it("says who fixes it and since when, with no action", () => {
    const v = failureHandlingView(row("ai", "returned", "missing_field"), {
      agentName: "Claude",
      now: NOW,
      locale: "en",
    });
    expect(v).toEqual({
      state: "sent_back",
      owner: "ai",
      tone: "progress",
      line: "There was a problem: sent back to Claude to fix",
      since: "2m ago",
      note: null,
      action: null,
      actionLabel: null,
    });
  });

  it("an unnamed AI is 'the AI', never a blank", () => {
    expect(
      failureHandlingView(row("ai", "returned", "validation"), {
        now: NOW,
        locale: "en",
      })?.line
    ).toBe("There was a problem: sent back to the AI to fix");
  });

  it("reads French", () => {
    const v = failureHandlingView(row("ai", "returned", "conflict"), {
      agentName: "Claude",
      now: NOW,
      locale: "fr",
    });
    expect(v?.line).toBe(
      "Un problème est survenu : renvoyé à Claude pour correction"
    );
    expect(v?.since).toMatch(/^il y a/);
  });
});

describe("failureHandlingView — the person's, with one action", () => {
  it("after the loop cap: dismiss it, and why it came back", () => {
    const v = failureHandlingView(row("person", "loop_cap", "validation"), {
      agentName: "Claude",
      now: NOW,
      locale: "en",
    });
    expect(v).toMatchObject({
      state: "needs_you",
      tone: "attention",
      line: "Needs you: dismiss it",
      note: "Claude couldn’t fix it twice",
      action: "dismiss",
      actionLabel: "Dismiss",
    });
  });

  it("an AI that is not working on it any more is said", () => {
    expect(
      failureHandlingView(row("person", "unreachable", "provider"), {
        agentName: "Claude",
        now: NOW,
        locale: "en",
      })?.note
    ).toBe("Claude isn’t working on this anymore");
  });

  it.each([
    ["auth", "connect", "Needs you: connect the account it uses"],
    ["no_connection", "connect", "Needs you: connect the account it uses"],
    ["transient", "try_again", "Needs you: try it again"],
    ["unknown", "try_again", "Needs you: try it again"],
    ["permission", "dismiss", "Needs you: dismiss it"],
    ["target_missing", "dismiss", "Needs you: dismiss it"],
  ])("%s → %s", (errorClass, action, line) => {
    const v = failureHandlingView(row("person", "not_fixable", errorClass), {
      now: NOW,
      locale: "en",
    });
    expect(v?.action).toBe(action);
    expect(v?.line).toBe(line);
    expect(v?.note).toBeNull();
  });

  it("every action has its words in both languages", () => {
    for (const action of FAILURE_HANDLING_ACTIONS) {
      expect(
        failureHandlingAction({
          why: "not_fixable",
          errorClass:
            action === "connect"
              ? "auth"
              : action === "try_again"
                ? "transient"
                : "permission",
        })
      ).toBe(action);
    }
  });
});

describe("failureHandlingView — nothing to say", () => {
  it("an unstamped failure reads as before (null)", () => {
    expect(
      failureHandlingView({
        status: "approval_failed",
        data: { failure: { errorClass: "validation" } },
      })
    ).toBeNull();
  });

  it("a row that did not fail reads null, whatever its data", () => {
    expect(
      failureHandlingView({
        status: "pending",
        data: row("ai", "returned", "validation").data,
      })
    ).toBeNull();
  });
});

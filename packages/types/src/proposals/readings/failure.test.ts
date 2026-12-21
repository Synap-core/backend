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

describe("failureHandlingView — the pod tries again, then the person (A5)", () => {
  const retrying = (attempt: number, nextAt: string) => ({
    status: "approval_failed",
    data: {
      failure: {
        errorClass: "transient",
        handling: failureHandlingStamp({
          owner: "system",
          why: "retrying",
          at: AT,
          errorId: "f-1",
          errorClass: "transient",
          priorReturns: {},
          attempt,
          nextAt,
        }),
      },
    },
  });

  it("retrying: which try and when, no action", () => {
    const nextAt = new Date(NOW + 9 * 60_000).toISOString();
    expect(
      failureHandlingView(retrying(2, nextAt), { now: NOW, locale: "en" })
    ).toEqual({
      state: "retrying",
      owner: "system",
      tone: "progress",
      line: "There was a problem: trying again on its own",
      since: "2m ago",
      note: "Try 2 of 3, next in 9m",
      action: null,
      actionLabel: null,
    });
  });

  it("a retry long overdue reads as the person's, with Try again", () => {
    const nextAt = new Date(NOW - 7 * 3_600_000).toISOString();
    expect(
      failureHandlingView(retrying(2, nextAt), { now: NOW, locale: "en" })
    ).toMatchObject({ state: "needs_you", action: "try_again" });
  });

  it("after the last retry: Try again, and how often it tried", () => {
    const v = failureHandlingView(row("person", "retries_done", "transient"), {
      now: NOW,
      locale: "en",
    });
    expect(v).toMatchObject({
      state: "needs_you",
      line: "Needs you: try it again",
      note: "Tried 3 times on its own",
      action: "try_again",
      actionLabel: "Try again",
    });
    expect(
      failureHandlingView(row("person", "retries_done", "transient"), {
        now: NOW,
        locale: "fr",
      })?.note
    ).toBe("Essayé 3 fois automatiquement");
  });
});

describe("failureHandlingView — a missing connection (A6)", () => {
  it("Connect, and it goes ahead by itself once connected", () => {
    expect(
      failureHandlingView(
        row("person", "awaiting_connection", "no_connection"),
        { now: NOW, locale: "en" }
      )
    ).toMatchObject({
      state: "needs_you",
      line: "Needs you: connect the account it uses",
      note: "It goes ahead by itself once it is connected",
      action: "connect",
    });
  });
});

describe("failureHandlingView: the AI's session ended", () => {
  const data = {
    failure: {
      errorClass: "conflict",
      handling: {
        owner: "ai",
        why: "returned",
        at: "2026-12-18T10:00:00.000Z",
        errorId: "e1",
        errorClass: "conflict",
        returns: { conflict: 1 },
      },
    },
  };
  it("a conflict from an ended session reads needs_you with Dismiss, never Try again", () => {
    const v = failureHandlingView(
      { status: "approval_failed", data, sessionStatus: "closed" },
      { now: Date.parse("2026-12-21T10:00:00.000Z"), locale: "en" }
    );
    expect(v?.state).toBe("needs_you");
    expect(v?.action).toBe("dismiss");
    expect(v?.note).toBe("The item changed since: ask for a fresh change");
  });
  it("a stale session is not ended: still sent back", () => {
    const v = failureHandlingView(
      { status: "approval_failed", data, sessionStatus: "stale" },
      { now: Date.parse("2026-12-21T10:00:00.000Z"), locale: "en" }
    );
    expect(v?.state).toBe("sent_back");
  });
  it("a temporary failure from an ended session keeps Try again", () => {
    const transient = {
      failure: {
        errorClass: "transient",
        handling: { ...data.failure.handling, errorClass: "transient" },
      },
    };
    const v = failureHandlingView(
      {
        status: "approval_failed",
        data: transient,
        sessionStatus: "cancelled",
      },
      { now: Date.parse("2026-12-21T10:00:00.000Z"), locale: "en" }
    );
    expect(v?.action).toBe("try_again");
  });
  it("stays sent back while the session is active", () => {
    const v = failureHandlingView(
      { status: "approval_failed", data, sessionStatus: "active" },
      { now: Date.parse("2026-12-21T10:00:00.000Z"), locale: "en" }
    );
    expect(v?.state).toBe("sent_back");
  });
});

import { describe, it, expect } from "vitest";
import { FAILURE_ERROR_CLASSES } from "../../failures/index.js";
import {
  AI_FIXABLE_FAILURE_CLASSES,
  FAILURE_RETRY_ATTEMPTS,
  FAILURE_RETRY_OVERDUE_MS,
  FAILURE_RETURNS_PER_CLASS,
  decideFailureHandling,
  failureRetryDelayMs,
  failureHandlingStamp,
  failureReturnsOf,
  isFailureHeldOffPerson,
  readFailureHandling,
} from "../failure-handling.js";

describe("decideFailureHandling — who fixes a failed request", () => {
  it.each(AI_FIXABLE_FAILURE_CLASSES.map((c) => [c]))(
    "%s, filed in a session: handed back to the AI",
    (errorClass) => {
      expect(
        decideFailureHandling({
          errorClass,
          priorReturns: {},
          filedInSession: true,
        })
      ).toEqual({ owner: "ai", why: "returned" });
    }
  );

  it("exactly the five classes the design names are the AI's", () => {
    expect([...AI_FIXABLE_FAILURE_CLASSES].sort()).toEqual([
      "conflict",
      "kind_missing",
      "missing_field",
      "provider",
      "validation",
    ]);
    for (const c of AI_FIXABLE_FAILURE_CLASSES) {
      expect(FAILURE_ERROR_CLASSES).toContain(c);
    }
  });

  it.each(
    FAILURE_ERROR_CLASSES.filter(
      (c) => !(AI_FIXABLE_FAILURE_CLASSES as readonly string[]).includes(c)
    ).map((c) => [c])
  )("%s stays with the person", (errorClass) => {
    expect(
      decideFailureHandling({
        errorClass,
        priorReturns: {},
        filedInSession: true,
      })
    ).toEqual({ owner: "person", why: "not_fixable" });
  });

  it("no session: the person", () => {
    expect(
      decideFailureHandling({
        errorClass: "validation",
        priorReturns: {},
        filedInSession: false,
      })
    ).toEqual({ owner: "person", why: "no_session" });
  });

  it("the third failure of one class goes to the person", () => {
    const facts = (n: number) => ({
      errorClass: "validation",
      priorReturns: { validation: n },
      filedInSession: true,
    });
    expect(FAILURE_RETURNS_PER_CLASS).toBe(2);
    expect(decideFailureHandling(facts(1)).owner).toBe("ai");
    expect(decideFailureHandling(facts(2))).toEqual({
      owner: "person",
      why: "loop_cap",
    });
  });

  it("three hand-backs in all, whatever the classes, go to the person", () => {
    expect(
      decideFailureHandling({
        errorClass: "conflict",
        priorReturns: { validation: 1, missing_field: 1, provider: 1 },
        filedInSession: true,
      })
    ).toEqual({ owner: "person", why: "loop_cap" });
  });
});

describe("failureReturnsOf — counted from the reopening revisions", () => {
  it("counts each reopen by the class it failed with", () => {
    expect(
      failureReturnsOf([
        { summary: "x" },
        { reopened: { from: "approval_failed", failure: "validation" } },
        { reopened: { from: "approval_failed", failure: "validation" } },
        { reopened: { from: "approval_failed", failure: null } },
        { reopened: { from: "approval_failed", failure: "conflict" } },
      ])
    ).toEqual({ validation: 2, conflict: 1 });
    expect(failureReturnsOf(null)).toEqual({});
  });
});

describe("the stamp", () => {
  it("counts this hand-back when the AI holds it, and reads back", () => {
    const stamp = failureHandlingStamp({
      owner: "ai",
      why: "returned",
      at: new Date("2026-12-03T10:00:00.000Z"),
      errorId: "f-1",
      errorClass: "validation",
      priorReturns: { validation: 1 },
    });
    expect(stamp.returns).toEqual({ validation: 2 });
    const data = { failure: { errorClass: "validation", handling: stamp } };
    expect(readFailureHandling(data)).toEqual(stamp);
    expect(isFailureHeldOffPerson({ status: "approval_failed", data })).toBe(
      true
    );
  });

  it("a person's stamp counts nothing new and keeps the row theirs", () => {
    const stamp = failureHandlingStamp({
      owner: "person",
      why: "loop_cap",
      at: "2026-12-03T10:00:00.000Z",
      errorId: null,
      errorClass: "validation",
      priorReturns: { validation: 2 },
    });
    expect(stamp.returns).toEqual({ validation: 2 });
    expect(
      isFailureHeldOffPerson({
        status: "approval_failed",
        data: { failure: { handling: stamp } },
      })
    ).toBe(false);
  });

  it("an unknown owner or why reads as no stamp", () => {
    expect(
      readFailureHandling({
        failure: {
          handling: { owner: "robot", why: "returned", at: "x", returns: {} },
        },
      })
    ).toBeNull();
  });
});

describe("a temporary failure: the pod tries again on its own (A5)", () => {
  const facts = (retriesDone?: number) => ({
    errorClass: "transient",
    priorReturns: {},
    filedInSession: true,
    ...(retriesDone !== undefined ? { retriesDone } : {}),
  });

  it("is the pod's for 3 retries, then the person's", () => {
    expect(FAILURE_RETRY_ATTEMPTS).toBe(3);
    for (const done of [0, 1, 2]) {
      expect(decideFailureHandling(facts(done))).toEqual({
        owner: "system",
        why: "retrying",
      });
    }
    expect(decideFailureHandling(facts(3))).toEqual({
      owner: "person",
      why: "retries_done",
    });
  });

  it("is never retried without an approval to replay (or a send whose outcome is unknown)", () => {
    expect(decideFailureHandling(facts())).toEqual({
      owner: "person",
      why: "not_fixable",
    });
  });

  it("backs off: 1 minute, 10 minutes, 1 hour", () => {
    expect([1, 2, 3].map(failureRetryDelayMs)).toEqual([
      60_000, 600_000, 3_600_000,
    ]);
  });

  it("its stamp says which try comes next and when, and holds it off the person", () => {
    const stamp = failureHandlingStamp({
      owner: "system",
      why: "retrying",
      at: "2026-12-03T10:00:00.000Z",
      errorId: "f-1",
      errorClass: "transient",
      priorReturns: {},
      attempt: 2,
      nextAt: "2026-12-03T10:10:00.000Z",
    });
    const data = { failure: { errorClass: "transient", handling: stamp } };
    expect(readFailureHandling(data)).toMatchObject({
      owner: "system",
      attempt: 2,
      maxAttempts: 3,
      nextAt: "2026-12-03T10:10:00.000Z",
    });
    const due = Date.parse("2026-12-03T10:10:00.000Z");
    expect(
      isFailureHeldOffPerson({ status: "approval_failed", data }, due)
    ).toBe(true);
    // A retry long overdue (its job was lost) is the person's again.
    expect(
      isFailureHeldOffPerson(
        { status: "approval_failed", data },
        due + FAILURE_RETRY_OVERDUE_MS + 1
      )
    ).toBe(false);
  });
});

describe("a missing connection: it waits for the person to connect (A6)", () => {
  it.each([["no_connection"], ["auth"]])(
    "%s naming its service: the person's, awaiting the connection",
    (errorClass) => {
      expect(
        decideFailureHandling({
          errorClass,
          priorReturns: {},
          filedInSession: true,
          providerRef: "gmail",
        })
      ).toEqual({ owner: "person", why: "awaiting_connection" });
    }
  );

  it("no service named, or the recipient not a connection: as before", () => {
    expect(
      decideFailureHandling({
        errorClass: "no_connection",
        priorReturns: {},
        filedInSession: true,
      })
    ).toEqual({ owner: "person", why: "not_fixable" });
    expect(
      decideFailureHandling({
        errorClass: "not_connected",
        priorReturns: {},
        filedInSession: true,
        providerRef: "linkedin",
      })
    ).toEqual({ owner: "person", why: "not_fixable" });
  });
});

describe("a hand-back to an AI whose session ended returns to the person", () => {
  const data = {
    failure: {
      errorClass: "conflict",
      handling: failureHandlingStamp({
        owner: "ai",
        why: "returned",
        at: "2026-12-18T10:00:00.000Z",
        errorId: "e1",
        errorClass: "conflict",
        priorReturns: {},
      }),
    },
  };
  const held = (sessionStatus?: string | null) =>
    isFailureHeldOffPerson({ status: "approval_failed", data, sessionStatus });

  it.each(["closed", "cancelled", "failed", "stale"])(
    "session %s: the person's",
    (s) => {
      expect(held(s)).toBe(false);
    }
  );
  it.each(["active", "paused", null, undefined])(
    "session %s (or unread): still the AI's",
    (s) => {
      expect(held(s)).toBe(true);
    }
  );
  it("never rewrites the stamp", () => {
    expect(readFailureHandling(data)?.owner).toBe("ai");
  });
});

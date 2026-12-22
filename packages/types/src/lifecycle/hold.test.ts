/**
 * The hold rule and the occurred-time bounds (status-flow W4), pure: what
 * every status door (entity, goal, session) applies through `decideMoveHold`
 * and `resolveOccurredAt`.
 */
import { describe, expect, it } from "vitest";
import {
  HOLD_DEV_MOVES_HELP,
  HOLD_REQUIRED_MESSAGE,
  HOLD_UNSPECIFIED_BY_AGENT_MESSAGE,
  HOLD_WAIT_MOVES_HELP,
  HOLD_WAKE_NOT_A_SESSION_MESSAGE,
  decideMoveHold,
  holdProblem,
  holdResumesAt,
  holdWaitSlotMatches,
  holdWokenBy,
  parseHoldDevRef,
  untilFactLabel,
  HOLD_AI_MOVES,
  parseHoldWaitRef,
  repairHoldUntil,
  resolveOccurredAt,
  untilProblem,
  type RecordedHold,
} from "./hold.js";

const NOW = new Date("2026-10-29T12:00:00.000Z");
const DAY = 86_400_000;
const pause = {
  from: "active",
  fromCategory: "active",
  toCategory: "paused",
  since: NOW,
  // Every fixture date is relative to NOW; the real clock would age them out.
  now: NOW,
} as const;

describe("decideMoveHold", () => {
  it("refuses an agent's pause without a hold, naming the field", () => {
    const d = decideMoveHold({ ...pause, actorKind: "agent" });
    expect(d).toEqual({
      ok: false,
      code: "HOLD_REQUIRED",
      message: HOLD_REQUIRED_MESSAGE,
    });
    expect(HOLD_REQUIRED_MESSAGE).toContain("`hold`");
  });

  it("records a person's pause without a hold as unspecified, reviewed in 14 days", () => {
    const d = decideMoveHold({ ...pause, actorKind: "human" });
    expect(d).toEqual({
      ok: true,
      hold: {
        on: "unspecified",
        ref: null,
        reason: null,
        until: null,
        reviewBy: new Date(NOW.getTime() + 14 * DAY).toISOString(),
        resumeTo: "active",
        since: NOW.toISOString(),
      },
    });
  });

  it("records the system's pause with its own fallback, 7 days for a run", () => {
    const d = decideMoveHold({
      ...pause,
      actorKind: "system",
      fallback: { on: "nobody", reason: "idle" },
      base: "run",
    });
    expect(d.ok && d.hold).toMatchObject({
      on: "nobody",
      reason: "idle",
      reviewBy: new Date(NOW.getTime() + 7 * DAY).toISOString(),
    });
  });

  it("stores a given review date in the one stamp shape the watcher compares", () => {
    const d = decideMoveHold({
      ...pause,
      actorKind: "agent",
      given: { on: "external", reviewBy: "2026-12-01" },
    });
    expect(d.ok && d.hold.reviewBy).toBe("2026-12-01T00:00:00.000Z");
  });

  it("takes an agent's hold; a dated resume needs no review date", () => {
    const d = decideMoveHold({
      ...pause,
      actorKind: "agent",
      given: {
        on: "external",
        ref: "company:acme",
        until: { date: "2026-11-10T00:00:00.000Z" },
      },
    });
    expect(d.ok && d.hold).toMatchObject({
      on: "external",
      ref: "company:acme",
      // A whole day is stored as the day (round 2), never midnight UTC.
      until: { date: "2026-11-10" },
      reviewBy: null,
      resumeTo: "active",
    });
  });

  it("round 2: a whole day is recorded as the day, a time as its instant; each says when it resumes in the owner's zone", () => {
    const record = (date: string) => {
      const d = decideMoveHold({
        ...pause,
        actorKind: "agent",
        given: { on: "date", until: { date } },
      });
      return d.ok ? d.hold : null;
    };
    const day = record("2026-12-18")!;
    expect(day.until).toEqual({ date: "2026-12-18" });
    // The start of the 18th in Paris (CET, +01:00) is 23:00 UTC the 17th.
    expect(holdResumesAt(day, "Europe/Paris")).toBe("2026-12-17T23:00:00.000Z");
    expect(holdResumesAt(day)).toBe("2026-12-18T00:00:00.000Z");
    const time = record("2026-12-18T09:30:00+01:00")!;
    expect(time.until).toEqual({ date: "2026-12-18T08:30:00.000Z" });
    expect(holdResumesAt(time, "Europe/Paris")).toBe(
      "2026-12-18T08:30:00.000Z"
    );
    // An old row (a day stored at midnight UTC) still reads as that day.
    expect(
      holdResumesAt(
        { until: { date: "2026-12-18T00:00:00.000Z" } },
        "Europe/Paris"
      )
    ).toBe("2026-12-17T23:00:00.000Z");
    expect(holdResumesAt({ until: { moves: "pr:a/b#1" } }, "UTC")).toBeNull();
    expect(holdResumesAt({ until: null })).toBeNull();
  });

  it("refuses a hold whose date has passed, and a moves ref naming no subject", () => {
    expect(
      decideMoveHold({
        ...pause,
        actorKind: "human",
        given: { on: "date", until: { date: "2026-10-01" } },
      })
    ).toMatchObject({ ok: false, code: "HOLD_INVALID" });
    expect(
      decideMoveHold({
        ...pause,
        actorKind: "human",
        given: { on: "thing", until: { moves: "proposal:p1" } },
      })
    ).toMatchObject({ ok: false, code: "HOLD_INVALID" });
  });

  it("refuses a hold on a move that is not a pause; none needed there", () => {
    const resume = {
      ...pause,
      from: "on-hold",
      fromCategory: "paused",
      toCategory: "active",
    };
    expect(
      decideMoveHold({ ...resume, actorKind: "agent", given: { on: "nobody" } })
    ).toMatchObject({ ok: false, code: "HOLD_NOT_A_PAUSE" });
    expect(decideMoveHold({ ...resume, actorKind: "agent" })).toEqual({
      ok: true,
      hold: null,
    });
  });

  it("carries the hold in force across a paused → paused move (the reaper's stale)", () => {
    const current: RecordedHold = {
      on: "person",
      until: { date: "2026-11-10T00:00:00.000Z" },
      resumeTo: "active",
      since: "2026-10-20T00:00:00.000Z",
    };
    const stale = {
      ...pause,
      from: "paused",
      fromCategory: "paused",
      actorKind: "system" as const,
      fallback: { on: "nobody" as const },
    };
    expect(decideMoveHold({ ...stale, current })).toEqual({
      ok: true,
      hold: current,
    });
    // An agent need not restate it either.
    expect(decideMoveHold({ ...stale, actorKind: "agent", current })).toEqual({
      ok: true,
      hold: current,
    });
    // A new hold replaces it but keeps where the pause began.
    const d = decideMoveHold({
      ...stale,
      current,
      given: { on: "decision", ref: "stage:review" },
    });
    expect(d.ok && d.hold).toMatchObject({
      on: "decision",
      resumeTo: "active",
    });
  });
});

describe("decideMoveHold — review fixes", () => {
  const passed = {
    on: "external" as const,
    until: { date: "2026-10-20T00:00:00.000Z" },
  };

  it("an approved replay keeps a hold whose date passed while the proposal waited", () => {
    // Refused when filed now…
    expect(
      decideMoveHold({ ...pause, actorKind: "agent", given: passed, now: NOW })
    ).toMatchObject({ ok: false, code: "HOLD_INVALID" });
    // …but a person approved it: only its SHAPE is checked; the sweep resumes it.
    const d = decideMoveHold({
      ...pause,
      actorKind: "agent",
      approved: true,
      given: passed,
      now: NOW,
    });
    expect(d.ok && d.hold).toMatchObject({
      on: "external",
      // A whole day (even spelled at midnight UTC) is stored as the day.
      until: { date: "2026-10-20" },
    });
    // A malformed one is still refused.
    expect(
      decideMoveHold({
        ...pause,
        actorKind: "agent",
        approved: true,
        given: { on: "thing", until: { moves: "nope" } },
      })
    ).toMatchObject({ ok: false, code: "HOLD_INVALID" });
  });

  it("an agent's `unspecified` is refused, unless a person approved the move", () => {
    expect(
      decideMoveHold({
        ...pause,
        actorKind: "agent",
        given: { on: "unspecified" },
      })
    ).toEqual({
      ok: false,
      code: "HOLD_INVALID",
      message: HOLD_UNSPECIFIED_BY_AGENT_MESSAGE,
    });
    expect(
      decideMoveHold({
        ...pause,
        actorKind: "agent",
        approved: true,
        given: { on: "unspecified" },
      }).ok
    ).toBe(true);
    // The agent-facing list names `nobody` and never offers `unspecified`.
    expect(HOLD_REQUIRED_MESSAGE).toContain('"nobody"');
    expect(HOLD_REQUIRED_MESSAGE).not.toContain("unspecified");
  });

  it("already paused with no hold on record (before holds): the fallback, not a refusal", () => {
    const d = decideMoveHold({
      ...pause,
      from: "stale",
      fromCategory: "paused",
      actorKind: "agent",
      current: null,
    });
    expect(d.ok && d.hold).toMatchObject({ on: "unspecified", resumeTo: null });
  });

  it("a hold's dates are checked against NOW, not the backdated occurred time", () => {
    const since = new Date(NOW.getTime() - 20 * DAY);
    // Ahead of `since`, behind now: passed — refused.
    expect(
      decideMoveHold({
        ...pause,
        since,
        now: NOW,
        actorKind: "human",
        given: {
          on: "date",
          until: { date: new Date(NOW.getTime() - 5 * DAY).toISOString() },
        },
      })
    ).toMatchObject({ ok: false, code: "HOLD_INVALID" });
    const d = decideMoveHold({
      ...pause,
      since,
      now: NOW,
      actorKind: "human",
      given: {
        on: "date",
        until: { date: new Date(NOW.getTime() + DAY).toISOString() },
      },
    });
    expect(d.ok && d.hold).toMatchObject({ since: since.toISOString() });
  });
});

describe("a hold that asks to wake its holder (`wake`)", () => {
  const given = {
    on: "thing" as const,
    reason: "waits for the contract",
    until: { moves: "entity:e1" },
    wake: true,
  };

  it("is recorded on a session's pause, by an agent or a person", () => {
    for (const actorKind of ["agent", "human"] as const) {
      const d = decideMoveHold({ ...pause, actorKind, given, wakeable: true });
      expect(d.ok && d.hold).toMatchObject({
        wake: true,
        until: { moves: "entity:e1" },
      });
    }
  });

  it("is refused on a pause that is not a session's: nobody holds it to wake", () => {
    expect(decideMoveHold({ ...pause, actorKind: "agent", given })).toEqual({
      ok: false,
      code: "HOLD_INVALID",
      message: HOLD_WAKE_NOT_A_SESSION_MESSAGE,
    });
  });

  it("is absent from the record unless asked: a hold without it keeps its shape", () => {
    for (const wake of [undefined, false, null]) {
      const d = decideMoveHold({
        ...pause,
        actorKind: "agent",
        given: { ...given, wake },
        wakeable: true,
      });
      expect(d.ok).toBe(true);
      expect(d.ok && d.hold).not.toHaveProperty("wake");
    }
  });

  it("carries across a move between two pauses, as the rest of the hold does", () => {
    const first = decideMoveHold({
      ...pause,
      actorKind: "agent",
      given,
      wakeable: true,
    });
    const current = first.ok ? first.hold : null;
    const stale = decideMoveHold({
      ...pause,
      from: "paused",
      fromCategory: "paused",
      actorKind: "system",
      current,
      wakeable: true,
    });
    expect(stale.ok && stale.hold).toMatchObject({ wake: true });
  });
});

describe("resolveOccurredAt", () => {
  it("defaults to now, not backdated", () => {
    expect(resolveOccurredAt(undefined, NOW)).toEqual({
      ok: true,
      occurredAt: NOW,
      recordedAt: NOW,
      backdated: false,
    });
  });

  it("accepts up to 30 days back, marked backdated", () => {
    const at = new Date(NOW.getTime() - 29 * DAY);
    expect(resolveOccurredAt(at.toISOString(), NOW)).toEqual({
      ok: true,
      occurredAt: at,
      recordedAt: NOW,
      backdated: true,
    });
  });

  it("refuses more than 30 days back, the future, and a non-date", () => {
    expect(
      resolveOccurredAt(new Date(NOW.getTime() - 31 * DAY).toISOString(), NOW)
    ).toMatchObject({ ok: false, message: expect.stringContaining("30 days") });
    expect(
      resolveOccurredAt(new Date(NOW.getTime() + 60_000).toISOString(), NOW)
    ).toMatchObject({ ok: false, message: expect.stringContaining("future") });
    expect(resolveOccurredAt("last tuesday", NOW)).toMatchObject({ ok: false });
  });
});

describe("holdWokenBy", () => {
  const moved = {
    subjectType: "entity",
    subjectId: "e1",
    to: "signed",
    category: "done",
  };
  it("wakes on the awaited thing's move, filtered by status or category", () => {
    expect(holdWokenBy({ moves: "entity:e1" }, moved)).toBe(true);
    expect(holdWokenBy({ moves: "entity:e1", to: "done" }, moved)).toBe(true);
    expect(holdWokenBy({ moves: "entity:e1", to: "signed" }, moved)).toBe(true);
    expect(holdWokenBy({ moves: "entity:e1", to: "lost" }, moved)).toBe(false);
    expect(holdWokenBy({ moves: "entity:e2" }, moved)).toBe(false);
    expect(holdWokenBy({ date: "2026-11-10" }, moved)).toBe(false);
  });
});

describe("a hold on a DEV FACT (pr: / main: / job:)", () => {
  const pauseOn = (until: { moves: string; to?: string }) =>
    decideMoveHold({
      ...pause,
      actorKind: "agent",
      given: { on: "external", until },
    });

  it("names ai:available where a pause is refused, never in the tool descriptions' dev help", () => {
    expect(HOLD_DEV_MOVES_HELP).not.toContain("ai:");
    expect(HOLD_REQUIRED_MESSAGE).toContain('"ai:available"');
    expect(
      holdProblem({ on: "external", until: { moves: "ai:later" } }, NOW)
    ).toContain("'ai:available' when this pod's AI is back");
  });

  it("parses the four forms, and nothing else", () => {
    expect(parseHoldDevRef("pr:Synap-core/backend#47")).toEqual({
      kind: "pr",
      repo: "Synap-core/backend",
      number: 47,
    });
    expect(parseHoldDevRef("main:Synap-core/backend")).toEqual({
      kind: "main",
      repo: "Synap-core/backend",
    });
    expect(parseHoldDevRef("job:dev-feed-h")).toEqual({
      kind: "job",
      name: "dev-feed-h",
    });
    expect(parseHoldDevRef("ai:available")).toEqual({ kind: "ai" });
    for (const bad of [
      "ai:",
      "ai:credits_empty",
      "ai:Available",
      "pr:backend#47",
      "pr:Synap-core/backend",
      "pr:Synap-core/backend#0",
      "main:backend",
      "job:",
      "job:has space",
      "ci:Synap-core/backend",
    ]) {
      expect(parseHoldDevRef(bad), bad).toBeNull();
    }
  });

  it("is recorded in ONE spelling, so its fact finds it by exact match", () => {
    const d = pauseOn({ moves: "pr:Synap-core/Backend#47" });
    expect(d.ok && d.hold?.until).toEqual({
      moves: "pr:synap-core/backend#47",
    });
    const m = pauseOn({ moves: "main:Synap-core/Backend" });
    expect(m.ok && m.hold?.until).toEqual({ moves: "main:synap-core/backend" });
    const a = pauseOn({ moves: HOLD_AI_MOVES });
    expect(a.ok && a.hold?.until).toEqual({ moves: "ai:available" });
    // An open-ended wait still gets its review date.
    expect(d.ok && d.hold?.reviewBy).toBe(
      new Date(NOW.getTime() + 14 * DAY).toISOString()
    );
  });

  it("checks `to` against what the fact can say", () => {
    expect(
      pauseOn({ moves: "pr:Synap-core/backend#47", to: "closed" })
    ).toMatchObject({
      ok: true,
    });
    expect(pauseOn({ moves: "job:dev-feed-h", to: "failed" })).toMatchObject({
      ok: true,
    });
    for (const to of ["checks_failed", "checks_green", "settles"]) {
      expect(pauseOn({ moves: "pr:Synap-core/backend#47", to })).toMatchObject({
        ok: true,
      });
      // A job's verdict is `passed` / `failed`: the PR's checks words are not its.
      expect(pauseOn({ moves: "job:dev-feed-h", to })).toMatchObject({
        ok: false,
        code: "HOLD_INVALID",
      });
    }
    expect(
      pauseOn({ moves: "pr:Synap-core/backend#47", to: "done" })
    ).toMatchObject({
      ok: false,
      code: "HOLD_INVALID",
    });
    expect(pauseOn({ moves: HOLD_AI_MOVES, to: "ok" })).toMatchObject({
      ok: false,
      code: "HOLD_INVALID",
    });
    expect(
      pauseOn({ moves: "main:Synap-core/backend", to: "ok" })
    ).toMatchObject({
      ok: false,
      code: "HOLD_INVALID",
    });
  });

  it("a malformed dev ref is refused with the forms spelled out", () => {
    const d = pauseOn({ moves: "pr:backend#47" });
    expect(d).toMatchObject({ ok: false, code: "HOLD_INVALID" });
    expect(!d.ok && d.message).toContain("pr:<owner/name>#<n>");
    expect(HOLD_REQUIRED_MESSAGE).toContain("job:<devbox job name>");
  });
});

describe("a hold on a HOST (host:<name>)", () => {
  const pauseOn = (until: { moves: string; to?: string }) =>
    decideMoveHold({
      ...pause,
      actorKind: "agent",
      given: { on: "external", until },
    });

  it("parses a host name, and nothing malformed", () => {
    expect(parseHoldDevRef("host:devbox")).toEqual({
      kind: "host",
      name: "devbox",
    });
    for (const bad of [
      "host:",
      "host:has space",
      "host:a/b",
      "host:a:b",
      "hosts:devbox",
    ]) {
      expect(parseHoldDevRef(bad), bad).toBeNull();
    }
    // The name is kept as written (case matters to the fact's `host`), up to 200.
    expect(parseHoldDevRef("host:DevBox")).toEqual({
      kind: "host",
      name: "DevBox",
    });
    expect(parseHoldDevRef(`host:${"a".repeat(200)}`)).not.toBeNull();
    expect(parseHoldDevRef(`host:${"a".repeat(201)}`)).toBeNull();
  });

  it("is recorded as host:<name>, labelled `host <name>`", () => {
    const d = pauseOn({ moves: "host:devbox" });
    expect(d.ok && d.hold?.until).toEqual({ moves: "host:devbox" });
    expect(untilFactLabel({ kind: "host", name: "devbox" })).toBe(
      "host devbox"
    );
  });

  it("accepts only to: healthy, and says so in its help", () => {
    expect(pauseOn({ moves: "host:devbox", to: "healthy" })).toMatchObject({
      ok: true,
    });
    for (const to of ["down", "passed", "ok"]) {
      expect(pauseOn({ moves: "host:devbox", to })).toMatchObject({
        ok: false,
        code: "HOLD_INVALID",
      });
    }
    expect(HOLD_DEV_MOVES_HELP).toContain("host:<host name>");
    expect(HOLD_REQUIRED_MESSAGE).toContain("host:<host name>");
  });
});

// Plan 07f8a997 "Agents wait on anything", W1 part C: sleep until the person
// answers or decides.
describe("a hold that waits on the person (answer: / proposal:)", () => {
  const SID = "8E0B6F2A-1C3D-4E5F-8A9B-0C1D2E3F4A5B";
  const PID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const pauseOn = (until: { moves: string; to?: string }) =>
    decideMoveHold({
      ...pause,
      actorKind: "agent",
      given: { on: "person", until },
    });

  it("parses the two forms, and nothing else", () => {
    expect(parseHoldWaitRef(`answer:${SID}/Founder picks a host`)).toEqual({
      kind: "answer",
      sessionId: SID.toLowerCase(),
      slot: "Founder picks a host",
    });
    // A slot label may itself hold a slash: only the first one splits.
    expect(parseHoldWaitRef(`answer:${SID}/a/b`)).toMatchObject({
      slot: "a/b",
    });
    expect(parseHoldWaitRef(`proposal:${PID}`)).toEqual({
      kind: "proposal",
      proposalId: PID,
    });
    for (const bad of [
      "answer:Founder picks a host",
      `answer:${SID}`,
      `answer:${SID}/`,
      `answer:${SID}/   `,
      `answer:not-a-uuid/slot`,
      `answer:${SID}/${"x".repeat(501)}`,
      "proposal:123",
      `proposal:${PID}x`,
      `question:${PID}`,
    ]) {
      expect(parseHoldWaitRef(bad), bad).toBeNull();
    }
  });

  it("holdProblem takes both forms, refuses a `to`, and spells the forms out on a bad one", () => {
    expect(
      holdProblem({ on: "person", until: { moves: `answer:${SID}/x` } }, NOW)
    ).toBeNull();
    expect(
      holdProblem({ on: "decision", until: { moves: `proposal:${PID}` } }, NOW)
    ).toBeNull();
    expect(
      holdProblem(
        { on: "person", until: { moves: `answer:${SID}/x`, to: "done" } },
        NOW
      )
    ).toMatch(/does not apply to "answer:"/);
    expect(
      holdProblem(
        { on: "decision", until: { moves: `proposal:${PID}`, to: "approved" } },
        NOW
      )
    ).toMatch(/does not apply to "proposal:"/);
    const bad = holdProblem(
      { on: "person", until: { moves: "answer:my slot" } },
      NOW
    );
    expect(bad).toContain(HOLD_WAIT_MOVES_HELP);
    expect(HOLD_REQUIRED_MESSAGE).toContain(
      "answer:<session id>/<slot key or label>"
    );
    expect(HOLD_REQUIRED_MESSAGE).toContain("proposal:<proposal id>");
  });

  it("is recorded in ONE spelling (ids lowercased, the slot as named), with its review date", () => {
    const a = pauseOn({ moves: `answer:${SID}/ Founder picks a host ` });
    expect(a.ok && a.hold?.until).toEqual({
      moves: `answer:${SID.toLowerCase()}/Founder picks a host`,
    });
    const p = pauseOn({ moves: `proposal:${PID.toUpperCase()}` });
    expect(p.ok && p.hold?.until).toEqual({ moves: `proposal:${PID}` });
    expect(a.ok && a.hold?.reviewBy).toBe(
      new Date(NOW.getTime() + 14 * DAY).toISOString()
    );
  });

  it("a slot answers to its key or its label, in any case", () => {
    const slot = { key: "host-choice", label: "Founder picks a host" };
    expect(holdWaitSlotMatches(slot, "host-choice")).toBe(true);
    expect(holdWaitSlotMatches(slot, "founder picks a HOST")).toBe(true);
    expect(holdWaitSlotMatches(slot, "Founder picks")).toBe(false);
    expect(holdWaitSlotMatches(null, "host-choice")).toBe(false);
  });
});

describe("repairHoldUntil: a stored until the rule refuses, re-spelled (W-off-c)", () => {
  const S = "8c1f2c1e-5a8e-4f39-9d55-0d1f6b1c2a33";
  const valid = (u: Parameters<typeof untilProblem>[0]) =>
    untilProblem(u, { dateRef: true }) === null;

  it("leaves a valid until as it is (the same object)", () => {
    const u = { moves: `focus_session:${S}`, to: "done" };
    expect(repairHoldUntil(u, { dateRef: true })).toBe(u);
  });

  it("drops a to where none applies: a wait on the person or a proposal, a fact that takes none, a date: ref", () => {
    for (const [given, want] of [
      [
        { moves: `answer:${S}/host`, to: "answered" },
        { moves: `answer:${S}/host` },
      ],
      [{ moves: `proposal:${S}`, to: "approved" }, { moves: `proposal:${S}` }],
      [{ moves: "ai:available", to: "yes" }, { moves: "ai:available" }],
      [{ moves: "main:acme/app", to: "green" }, { moves: "main:acme/app" }],
      [
        { moves: "date:2026-12-15T10:00:00Z", to: "x" },
        { moves: "date:2026-12-15T10:00:00Z" },
      ],
    ] as const) {
      expect(valid(given)).toBe(false);
      const r = repairHoldUntil(given, { dateRef: true });
      expect(r).toEqual(want);
      expect(valid(r)).toBe(true);
    }
  });

  it("trims, and lowercases a fact's to the fact accepts", () => {
    expect(
      repairHoldUntil(
        { moves: "  pr:acme/app#12 ", to: " Merged " },
        { dateRef: true }
      )
    ).toEqual({ moves: "pr:acme/app#12", to: "merged" });
    expect(
      repairHoldUntil({ moves: "job:nightly", to: "" }, { dateRef: true })
    ).toEqual({ moves: "job:nightly" });
  });

  it("has no repair for what names nothing, or a to the fact does not accept", () => {
    expect(
      repairHoldUntil({ moves: "nonsense" }, { dateRef: true })
    ).toBeNull();
    expect(
      repairHoldUntil(
        { moves: "pr:acme/app#12", to: "deployed" },
        { dateRef: true }
      )
    ).toBeNull();
    expect(repairHoldUntil(null)).toBeNull();
  });
});

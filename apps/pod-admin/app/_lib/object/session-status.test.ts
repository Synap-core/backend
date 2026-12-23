import { describe, expect, it } from "vitest";
import {
  SESSION_STATUSES,
  TERMINAL_SESSION_STATUSES,
} from "@synap-core/types/focus-sessions";
import {
  criteriaVerdictMark,
  criterionRows,
  railGradedKeys,
  deliverableRows,
  draftSummary,
  fillsOutputLabel,
  madeSection,
  outputLanes,
  moveNotice,
  sessionMoves,
  primaryMoveFilled,
  sessionChildren,
  sessionParent,
  sessionRoom,
  sessionStarter,
  sessionStatusMark,
  type SessionMoves,
} from "./session-status";

const draft = { pending: true };
const accepted = { pending: false };

/** "primary · more, more" — the shape a reader sees in the header. */
function shape(m: SessionMoves): string {
  return [m.primary?.key ?? "-", m.more.map((x) => x.key).join(",")].join(
    " · "
  );
}

describe("sessionStatusMark — a draft is its own mark", () => {
  it("marks a draft Drafted, dashed, whatever its stored status", () => {
    for (const status of ["active", "forming", "paused", "scheduled"]) {
      const mark = sessionStatusMark({ status, triage: draft });
      // The tone of a `draft` comes from the one status-tone door (units):
      // muted, so the pill reads neutral ("unknown" kind), never amber.
      expect(mark).toEqual({
        kind: "unknown",
        label: "Drafted",
        glyph: "draft",
        draft: true,
      });
    }
  });

  it("never draws an accepted session like a draft", () => {
    const mark = sessionStatusMark({ status: "active", triage: accepted })!;
    expect(mark.draft).toBe(false);
    expect(mark.label).toBe("Active");
    expect(mark.glyph).toBe("moving");
    expect(mark.label).not.toBe(
      sessionStatusMark({ status: "active", triage: draft })!.label
    );
  });

  it("gives every stored status a word from the vocabulary and a glyph", () => {
    for (const status of SESSION_STATUSES) {
      const mark = sessionStatusMark({ status })!;
      expect(mark.label).toBeTruthy();
      expect(mark.label).not.toBe(status);
      expect(mark.glyph).not.toBeNull();
      expect(mark.glyph).not.toBe("draft");
    }
  });

  it("does not draw a session closed with required work open as done", () => {
    const report = { closedNotDone: { reason: "out of time" } };
    const notDone = sessionStatusMark({
      status: "closed",
      verificationReport: report,
    })!;
    expect(notDone).toMatchObject({ label: "Not done", glyph: "stopped" });
    expect(notDone.kind).not.toBe("healthy");
    expect(sessionStatusMark({ status: "closed" })).toMatchObject({
      kind: "healthy",
      glyph: "check",
    });
  });

  it("keeps the dot for a status this build does not know", () => {
    expect(sessionStatusMark({ status: "teleported" })!.glyph).toBeNull();
    expect(sessionStatusMark({ status: "" })).toBeNull();
  });
});

describe("sessionMoves — the next move first, the rest in the menu", () => {
  const owner = (status: string, triage = accepted) =>
    shape(sessionMoves({ status, triage, viewerRole: "owner" }));

  it("offers Accept on a draft, and Discard beside it — nothing else", () => {
    for (const status of ["active", "forming", "paused", "scheduled"]) {
      expect(owner(status, draft)).toBe("accept · discard");
    }
  });

  it("moves each open status forward", () => {
    expect(owner("active")).toBe("close · pause,cancel");
    // A planned step has not started: it is started, never paused (P1).
    expect(owner("forming")).toBe("start · cancel");
    expect(owner("paused")).toBe("resume · close,cancel");
    expect(owner("stale")).toBe("resume · close,cancel");
    expect(owner("scheduled")).toBe("start · cancel");
  });

  it("offers no move on an ended session", () => {
    for (const status of TERMINAL_SESSION_STATUSES) {
      expect(owner(status)).toBe("- · ");
    }
  });

  it("offers a member of a shared session nothing, draft or not", () => {
    for (const viewerRole of ["member", null, undefined]) {
      expect(
        shape(sessionMoves({ status: "active", triage: draft, viewerRole }))
      ).toBe("- · ");
      expect(shape(sessionMoves({ status: "paused", viewerRole }))).toBe(
        "- · "
      );
    }
  });

  it("names each move's door, and only plain flips go through update", () => {
    const all = [
      sessionMoves({ status: "active", triage: draft, viewerRole: "owner" }),
      sessionMoves({ status: "active", viewerRole: "owner" }),
      sessionMoves({ status: "paused", viewerRole: "owner" }),
      sessionMoves({ status: "scheduled", viewerRole: "owner" }),
    ].flatMap((m) => [m.primary!, ...m.more]);
    const doors = Object.fromEntries(
      all.map((m) => [m.key, [m.door, m.toStatus ?? null, m.confirm]])
    );
    expect(doors).toEqual({
      accept: ["acceptFromTriage", null, false],
      discard: ["discardFromTriage", null, true],
      start: ["update", "active", false],
      pause: ["update", "paused", false],
      resume: ["update", "active", false],
      close: ["close", null, true],
      cancel: ["cancel", null, true],
    });
  });

  it("labels each move with the vocabulary's verb", () => {
    const m = sessionMoves({
      status: "active",
      triage: draft,
      viewerRole: "owner",
    });
    expect(m.primary!.label).toBe("Accept");
    expect(m.more[0]!.label).toBe("Discard");
  });
});

describe("sessionStarter", () => {
  it("names the agent at the head of the roster, as the pod resolved it", () => {
    expect(
      sessionStarter({
        origin: "agent",
        agentIds: ["a1", "a2"],
        participants: [
          { id: "a2", name: "Codex" },
          { id: "a1", name: "Claude Code on devbox" },
        ],
      })
    ).toEqual({ by: "agent", id: "a1", name: "Claude Code on devbox" });
  });

  it("says who else could have started it, and guesses nothing", () => {
    expect(sessionStarter({ origin: "human", viewerRole: "owner" })).toEqual({
      by: "person",
      you: true,
    });
    expect(
      sessionStarter({ origin: "automation", metadata: { automationId: "r1" } })
    ).toEqual({ by: "automation", id: "r1" });
    expect(sessionStarter({ origin: "playbook", playbookId: "p1" })).toEqual({
      by: "playbook",
      id: "p1",
    });
    expect(sessionStarter({ origin: null })).toBeNull();
    expect(sessionStarter({ origin: "agent", agentIds: [] })).toEqual({
      by: "agent",
      id: null,
      name: null,
    });
  });

  it("an agent's session is born open (founder 6207d8da): no Drafted mark, no Accept, only the agent named as its starter", () => {
    // The pod stamps its acceptance at birth, so its projection is not pending.
    const bornOpen = { pending: false };
    const mark = sessionStatusMark({ status: "active", triage: bornOpen })!;
    expect(mark.draft).toBe(false);
    expect(mark.glyph).not.toBe("draft");
    const moves = shape(
      sessionMoves({ status: "active", triage: bornOpen, viewerRole: "owner" })
    );
    expect(moves).not.toContain("accept");
    expect(moves).not.toContain("discard");
    expect(sessionStarter({ origin: "agent", agentIds: ["a1"] })).toEqual({
      by: "agent",
      id: "a1",
      name: null,
    });
  });

  it("says what accepting a draft does (a draft now exists only when the agent asked for one, or its run is held)", () => {
    const agent = { by: "agent" as const, id: "a1", name: "Claude Code" };
    expect(draftSummary(agent, true)).toBe(
      "Claude Code started this as a draft. Its run waits until you accept it."
    );
    expect(draftSummary({ by: "automation", id: null }, false)).toMatch(
      /^An automation started this as a draft\. Accept it/
    );
  });
});

describe("deliverables and criteria", () => {
  it("counts only the pod's done stamp, never an agent's claim", () => {
    expect(
      deliverableRows([
        { key: "brief", label: "Brief", status: "done" },
        { label: "Draft", claimedDone: true },
        { label: "  " },
        "junk",
      ])
    ).toEqual([
      { key: "brief", label: "Brief", done: true, door: null },
      // No stored key: THE slot key the pod would stamp, never an index.
      { key: "draft", label: "Draft", done: false, door: null },
    ]);
    expect(deliverableRows(null)).toEqual([]);
  });

  it("counts a confirm / choose the person answered, whose decision was filed, as delivered", () => {
    const answer = (mode: string) => ({
      text: "Yes",
      messageId: null,
      answeredBy: "u1",
      answeredAt: "2026-11-02T10:00:00.000Z",
      askSnapshot: { mode },
    });
    expect(
      deliverableRows([
        {
          key: "pick",
          label: "Pick",
          decisionId: "d1",
          answer: answer("choose"),
        },
        // A form answer files no decision: still owed.
        {
          key: "form",
          label: "Form",
          decisionId: "d2",
          answer: answer("form"),
        },
        // No filed decision: still owed.
        { key: "ok", label: "Ok", answer: answer("confirm") },
      ]).map((r) => r.done)
    ).toEqual([true, false, false]);
  });

  it("pairs each criterion with its current verdict", () => {
    expect(
      criterionRows(
        [
          { key: "tests", statement: "Tests pass" },
          { key: "docs", statement: "Docs updated", required: false },
        ],
        [{ criterionKey: "tests", verdict: "fail" }]
      )
    ).toEqual([
      {
        key: "tests",
        statement: "Tests pass",
        verdict: "fail",
        required: true,
      },
      {
        key: "docs",
        statement: "Docs updated",
        verdict: null,
        required: false,
      },
    ]);
  });
});

describe("sessionRoom — no room, a failed read and an empty room are three facts", () => {
  const people = [{ id: "a1", name: "Claude Code" }];

  it("omits a session with no room", () => {
    expect(sessionRoom(undefined, null, people, true)).toEqual({
      state: "none",
    });
    expect(
      sessionRoom(
        { status: "ok", channelId: null, items: [], hasMore: false },
        null,
        people,
        true
      )
    ).toEqual({ state: "none" });
  });

  it("keeps the room's door when its messages could not be read", () => {
    expect(
      sessionRoom({ status: "unavailable", reason: "x" }, "c1", people, true)
    ).toEqual({ state: "failed", channelId: "c1" });
  });

  it("reads the newest message, named for the viewer", () => {
    const room = sessionRoom(
      {
        status: "ok",
        channelId: "c1",
        items: [
          {
            id: "m2",
            at: "2026-10-23T10:00:00.000Z",
            author: "agent",
            agentUserId: "a1",
            text: "Done with step 2",
          },
          {
            id: "m1",
            at: "2026-10-23T09:00:00.000Z",
            author: "person",
            text: "Go",
          },
        ],
        hasMore: false,
      },
      "c1",
      people,
      true
    );
    expect(room).toEqual({
      state: "ok",
      channelId: "c1",
      lastAt: "2026-10-23T10:00:00.000Z",
      latest: { author: "Claude Code", text: "Done with step 2" },
    });
    expect(
      sessionRoom(
        { status: "ok", channelId: "c1", items: [], hasMore: false },
        "c1",
        people,
        true
      )
    ).toEqual({ state: "ok", channelId: "c1", lastAt: null, latest: null });
  });
});

describe("moveNotice — only what the new mark cannot say", () => {
  it("reports a held run, a lost race and withdrawn proposals", () => {
    expect(
      moveNotice("acceptFromTriage", {
        accepted: true,
        heldRun: { status: "started", runId: "r" },
      })
    ).toEqual({ text: "Accepted. Its run has started.", warning: false });
    expect(
      moveNotice("acceptFromTriage", {
        accepted: true,
        heldRun: { status: "failed" },
      })?.warning
    ).toBe(true);
    expect(moveNotice("acceptFromTriage", { accepted: true })).toBeNull();
    expect(
      moveNotice("acceptFromTriage", { accepted: false, reason: "not_pending" })
        ?.text
    ).toBe("This draft was already decided.");
    expect(
      moveNotice("discardFromTriage", { discarded: true, expiredEphemerals: 2 })
        ?.text
    ).toBe("Discarded. 2 changes it proposed were withdrawn.");
    expect(
      moveNotice("close", { warnings: ["2 criteria are not met."] })
    ).toEqual({ text: "2 criteria are not met.", warning: true });
    expect(moveNotice("update", { status: "paused" })).toBeNull();
  });
});

describe("criteriaVerdictMark — ONE mark for the session verdict", () => {
  it("count from the pod's verdict, tone from its state, its word as the name", () => {
    expect(
      criteriaVerdictMark({ passed: 2, total: 3, state: "incomplete" })
    ).toEqual({
      kind: "stale",
      label: "2 of 3 criteria met",
      state: "Partly checked",
    });
    expect(
      criteriaVerdictMark({ passed: 1, total: 3, state: "failing" })
    ).toMatchObject({ kind: "down", state: "Not yet met" });
    expect(
      criteriaVerdictMark({ passed: 1, total: 1, state: "passing" })
    ).toEqual({ kind: "healthy", label: "1 of 1 criterion met", state: "Met" });
  });

  it("no criteria declared: no mark", () => {
    expect(
      criteriaVerdictMark({ passed: 0, total: 0, state: "none" })
    ).toBeNull();
    expect(criteriaVerdictMark(null)).toBeNull();
  });
});

describe("railGradedKeys — the criteria a session's rail grades", () => {
  const rows = ["a", "b", "c", "d", "e", "f", "g"].map((key) => ({ key }));

  it("the ones shown before Show all", () => {
    expect([...railGradedKeys(rows, 5)]).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("a criterion past the cap is not one of them: Needs you keeps its grade", () => {
    expect(railGradedKeys(rows, 5).has("f")).toBe(false);
  });

  it("fewer than the cap: every one", () => {
    expect([...railGradedKeys(rows.slice(0, 2), 5)]).toEqual(["a", "b"]);
  });
});

describe("sessionParent — no parent and a failed read are two facts", () => {
  it("omits a session with no parent", () => {
    expect(sessionParent(undefined)).toEqual({ state: "none" });
    expect(sessionParent({ status: "ok", session: null })).toEqual({
      state: "none",
    });
  });

  it("says a failed read failed", () => {
    expect(sessionParent({ status: "unavailable", reason: "x" })).toEqual({
      state: "failed",
    });
  });

  it("a child closed not done reads Not done in its lineage row", () => {
    expect(
      sessionChildren({
        status: "ok",
        total: 1,
        items: [
          { id: "k", title: "Kid", status: "closed", closedAs: "not_done" },
        ],
      })
    ).toMatchObject({
      state: "ok",
      rows: [{ mark: { kind: "stale", label: "Not done" } }],
    });
  });

  it("names the parent with its status mark", () => {
    expect(
      sessionParent({
        status: "ok",
        session: { id: "p1", title: "Ship the wave", status: "active" },
      })
    ).toEqual({
      state: "ok",
      row: {
        key: "p1",
        id: "p1",
        title: "Ship the wave",
        mark: { kind: expect.any(String), label: "Active" },
        forOutput: null,
        forOutputLabel: null,
      },
    });
  });
});

describe("sessionChildren — the first rows and the exact total", () => {
  const item = (id: string, status = "active") => ({
    id,
    title: `Lane ${id}`,
    status,
  });

  it("omits a session that spawned nothing", () => {
    expect(sessionChildren(undefined)).toEqual({ state: "none" });
    expect(sessionChildren({ status: "ok", total: 0, items: [] })).toEqual({
      state: "none",
    });
  });

  it('says a failed read failed, never "no sub-sessions"', () => {
    expect(sessionChildren({ status: "unavailable", reason: "x" })).toEqual({
      state: "failed",
    });
  });

  it('keeps the total past the packet\'s cut, so "Show all" can name it', () => {
    const view = sessionChildren({
      status: "ok",
      total: 7,
      items: ["a", "b", "c", "d", "e"].map((id) => item(id)),
    });
    expect(view.state).toBe("ok");
    if (view.state !== "ok") return;
    expect(view.total).toBe(7);
    expect(view.rows.map((r) => r.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("gives each row its status mark, and a name when the title is blank", () => {
    const view = sessionChildren({
      status: "ok",
      total: 1,
      items: [{ id: "a", title: "  ", status: "closed" }],
    });
    expect(view).toEqual({
      state: "ok",
      total: 1,
      rows: [
        {
          key: "a",
          id: "a",
          title: "Untitled session",
          mark: { kind: expect.any(String), label: expect.any(String) },
          forOutput: null,
          forOutputLabel: null,
        },
      ],
    });
  });
});

describe("a deliverable is a door to where it lives", () => {
  it("carries its ref: a page outside the pod, or an object in it", () => {
    const rows = deliverableRows([
      {
        key: "pull-request",
        label: "Pull request",
        status: "done",
        ref: { url: "https://github.com/Synap-core/backend/pull/1" },
      },
      { key: "brief", label: "Brief", ref: { kind: "document", id: "d1" } },
      { key: "none", label: "None", ref: { url: "  " } },
      { key: "bare", label: "Bare" },
    ]);
    expect(rows.map((r) => r.door)).toEqual([
      { url: "https://github.com/Synap-core/backend/pull/1" },
      { kind: "document", id: "d1" },
      null,
      null,
    ]);
  });
});

describe("which lane fills which output (W7 forOutput)", () => {
  const children = sessionChildren({
    status: "ok",
    total: 3,
    items: [
      { id: "a", title: "Lane A", status: "active", forOutput: "pull-request" },
      { id: "b", title: "Lane B", status: "closed", forOutput: "pull-request" },
      { id: "c", title: "Look around", status: "active" },
    ],
  });
  const deliverables = deliverableRows([
    { key: "pull-request", label: "Pull request" },
  ]);

  it("each child row keeps the output it was spawned for", () => {
    expect(
      children.state === "ok" && children.rows.map((r) => r.forOutput)
    ).toEqual(["pull-request", "pull-request", null]);
  });

  it("an output names every lane that delivers it, and no other", () => {
    const lanes = outputLanes(children);
    expect(lanes.get("pull-request")?.map((r) => r.id)).toEqual(["a", "b"]);
    expect([...lanes.keys()]).toEqual(["pull-request"]);
    expect(outputLanes({ state: "failed" }).size).toBe(0);
  });

  it("a lane names the output it fills by its label, never the raw key", () => {
    const lane = (forOutput: string | null, forOutputLabel: string | null) => ({
      forOutput,
      forOutputLabel,
    });
    // The label the pod named on the packet wins.
    expect(fillsOutputLabel(lane("pull-request", "The PR"), deliverables)).toBe(
      "The PR"
    );
    // A row read without it (Show all): the deliverable's own label.
    expect(fillsOutputLabel(lane("pull-request", null), deliverables)).toBe(
      "Pull request"
    );
    // An output since withdrawn: its key in words.
    expect(fillsOutputLabel(lane("release-notes", null), deliverables)).toBe(
      "Release notes"
    );
    expect(fillsOutputLabel(lane(null, null), deliverables)).toBeNull();
  });

  it("a child row keeps the label the pod named", () => {
    const view = sessionChildren({
      status: "ok",
      total: 1,
      items: [
        {
          id: "a",
          title: "Lane A",
          status: "active",
          forOutput: "pull-request",
          forOutputLabel: "Pull request",
        },
      ],
    });
    expect(view).toMatchObject({
      rows: [{ forOutput: "pull-request", forOutputLabel: "Pull request" }],
    });
  });
});

describe("madeSection — what it made: nothing and a failed read are two facts", () => {
  it("a failed read is a section that says so, never an omitted one", () => {
    expect(madeSection({ error: new Error("x"), data: undefined })).toEqual({
      state: "failed",
    });
  });

  it("nothing made, or still loading, draws nothing", () => {
    expect(madeSection({ error: null, data: { outputs: [] } })).toEqual({
      state: "none",
    });
    expect(madeSection({ error: null, data: undefined })).toEqual({
      state: "none",
    });
  });

  it("lists what it made", () => {
    expect(madeSection({ error: null, data: { outputs: [1, 2] } })).toEqual({
      state: "ok",
      items: [1, 2],
    });
  });
});

describe("primaryMoveFilled: one filled button on the session page", () => {
  const rest = {
    runIsTheNextMove: false,
    changeOpen: false,
    reviewIsTheNextMove: false,
    askWaits: false,
  };
  it("the status move is filled only when nothing else is the next move", () => {
    expect(primaryMoveFilled(rest)).toBe(true);
    // Review 0d30741a: with a change open, Close and Approve were both filled.
    expect(primaryMoveFilled({ ...rest, changeOpen: true })).toBe(false);
    expect(primaryMoveFilled({ ...rest, runIsTheNextMove: true })).toBe(false);
    expect(primaryMoveFilled({ ...rest, reviewIsTheNextMove: true })).toBe(
      false
    );
    // Decision 79eb0b7b: an agent's hand-back leads; its answer is the move.
    expect(primaryMoveFilled({ ...rest, handBackOpen: true })).toBe(false);
  });

  it("steps back while a question waits on the person (review 8a3cf0d7)", () => {
    // Close and three "Send answer" were filled at rest: the answer leads.
    expect(primaryMoveFilled({ ...rest, askWaits: true })).toBe(false);
  });
});

/**
 * `criteriaDiffer` — is a session update's criteria list a CHANGE? An agent's
 * change files a CRITERIA_CHANGE proposal, so an echo read as a change files
 * one for nothing (lane f0d016fb).
 *
 * The incident shape: a playbook-born session's list is copied by the
 * tolerant reader (`collectPlaybookCriteria`), never through the write schema,
 * so an evidence check is stored without `evidenceKey`. The agent re-sends the
 * list as it read it; the door parses it with the write schema, which fills
 * `evidenceKey`, and a raw comparison read that as a change.
 *
 * Pure: the real function and the real write schema. The door is driven in
 * `governance-seams.pglite.test.ts` ("a criteria change is filed alone").
 */
import { describe, it, expect } from "vitest";
import {
  MAX_SESSION_CRITERIA,
  MAX_STORED_SESSION_CRITERIA,
  type SessionCriterion,
} from "@synap/playbooks";
import { storedSessionCriteriaSchema } from "../../../schemas/session-criteria.js";
import {
  agentStartedSession,
  criteriaChangeKeys,
  criteriaDiffer,
  criteriaSplitMessage,
} from "../update-session.js";

/** As `collectPlaybookCriteria` stores it: no `evidenceKey`. */
const STORED = [
  {
    key: "typecheck",
    statement: "Typecheck passes",
    check: { kind: "evidence" },
    stageKey: "build",
  },
  {
    key: "deployed",
    statement: "The change is deployed",
    check: { kind: "human" },
    stageKey: "deploy",
  },
];

/** What the door compares: the agent's list after the whole-list schema. */
const parsed = (list: unknown) =>
  storedSessionCriteriaSchema.parse(list) as SessionCriterion[];

describe("criteriaDiffer", () => {
  it("an echo of a playbook-copied list is NOT a change", () => {
    const echo = parsed(JSON.parse(JSON.stringify([...STORED].reverse())));
    // The schema filled the key the stored copy lacks: the raw lists differ.
    expect(echo.find((c) => c.key === "typecheck")?.check.evidenceKey).toBe(
      "typecheck"
    );
    expect(criteriaDiffer(STORED, echo)).toBe(false);
  });

  it("an echo of a playbook-copied list LONGER than a declared list may be is NOT a change", () => {
    // A playbook's criteria do not use up the session's own: the whole stored
    // list may exceed MAX_SESSION_CRITERIA (up to MAX_STORED_SESSION_CRITERIA).
    const long = [
      ...STORED,
      ...Array.from({ length: MAX_SESSION_CRITERIA }, (_, i) => ({
        key: `step-${i}`,
        statement: `Step ${i} is done`,
        check: { kind: "human" },
        stageKey: "build",
      })),
    ];
    expect(long.length).toBeGreaterThan(MAX_SESSION_CRITERIA);
    expect(long.length).toBeLessThanOrEqual(MAX_STORED_SESSION_CRITERIA);
    const echo = parsed(JSON.parse(JSON.stringify([...long].reverse())));
    expect(echo.find((c) => c.key === "typecheck")?.check.evidenceKey).toBe(
      "typecheck"
    );
    expect(criteriaDiffer(long, echo)).toBe(false);
  });

  it("a changed statement IS a change", () => {
    const next = parsed([
      { ...STORED[0], statement: "Typecheck passes in the api package" },
      STORED[1],
    ]);
    expect(criteriaDiffer(STORED, next)).toBe(true);
  });

  it("a dropped criterion IS a change", () => {
    expect(criteriaDiffer(STORED, parsed([STORED[0]]))).toBe(true);
  });

  it("a stored list the write schema refuses is compared raw: any rewrite is a change (fail-closed)", () => {
    const malformed = [{ ...STORED[1], unknownField: true }];
    // Its own clean rewrite: rules out reading it tolerantly (field dropped).
    expect(criteriaDiffer(malformed, parsed([STORED[1]]))).toBe(true);
    // An empty list: rules out reading an unparsable list as no criteria.
    expect(criteriaDiffer(malformed, [])).toBe(true);
  });

  it("no stored list at all is a change", () => {
    expect(criteriaDiffer(null, parsed([STORED[1]]))).toBe(true);
  });
});

describe("criteriaSplitMessage", () => {
  it("says what applied and what was filed", () => {
    expect(
      criteriaSplitMessage(
        { status: "updated" },
        { status: "proposed", proposalId: "p-1" }
      )
    ).toBe(
      "The rest of this update applied. The criteria change was filed on its own for review (proposal p-1); the criteria stay as they were until a person approves it."
    );
    expect(
      criteriaSplitMessage(
        { status: "proposed", proposalId: "p-2" },
        { status: "not_filed", reason: "Agent proposal limit reached" }
      )
    ).toBe(
      "The rest of this update was filed for review on its own (proposal p-2). The criteria change was not filed: Agent proposal limit reached. Send the criteria again on their own to file them."
    );
    // A reason that already ends a sentence gets no second stop.
    expect(
      criteriaSplitMessage(
        { status: "updated" },
        { status: "not_filed", reason: "Is the session still open?" }
      )
    ).toContain("not filed: Is the session still open? Send");
  });
});

/**
 * `criteriaChangeKeys` — what the C6 predicate reads: a PURE ADDITION (nothing
 * edited or dropped) is the agent's own on a session it started; an edit or a
 * drop needs more. Same canonical form as `criteriaDiffer`, per criterion.
 */
describe("criteriaChangeKeys", () => {
  it("an echo of a playbook-copied list moves nothing (the filled evidenceKey is no edit)", () => {
    const echo = parsed(JSON.parse(JSON.stringify(STORED)));
    expect(criteriaChangeKeys(STORED, echo)).toEqual({
      added: [],
      edited: [],
      dropped: [],
    });
  });

  it("names what was added, edited and dropped, by key", () => {
    const next = parsed([
      { ...STORED[0], statement: "Typecheck passes in api" },
      { key: "notes", statement: "Notes exist", check: { kind: "human" } },
    ]);
    expect(criteriaChangeKeys(STORED, next)).toEqual({
      added: ["notes"],
      edited: ["typecheck"],
      dropped: ["deployed"],
    });
  });

  it("a stored entry the schema refuses reads as EDITED when re-sent (fail-closed)", () => {
    const broken = [{ key: "odd", statement: "", check: { kind: "human" } }];
    const next = parsed([
      { key: "odd", statement: "Odd", check: { kind: "human" } },
    ]);
    expect(criteriaChangeKeys(broken, next).edited).toEqual(["odd"]);
  });

  it("a stored entry with no key is DROPPED (a new list never holds it)", () => {
    expect(criteriaChangeKeys([{ statement: "x" }], []).dropped).toHaveLength(
      1
    );
  });
});

/** `agentStartedSession` — the stored stamp first, `origin` only without one. */
describe("agentStartedSession", () => {
  const A = "agent-a";
  it.each([
    [
      "its stamp, a playbook run",
      { origin: "playbook", metadata: { startedByAgentId: A } },
      true,
    ],
    [
      "another agent's stamp, even with origin agent",
      { origin: "agent", metadata: { startedByAgentId: "agent-b" } },
      false,
    ],
    [
      "no stamp, origin agent (a row from before the stamp)",
      { origin: "agent", metadata: {} },
      true,
    ],
    [
      "no stamp, origin playbook",
      { origin: "playbook", metadata: null },
      false,
    ],
    ["no stamp, origin human", { origin: "human", metadata: {} }, false],
  ])("%s", (_label, row, expected) => {
    expect(agentStartedSession({ ...row, agentIds: [A] }, A)).toBe(expected);
  });

  it("CONTROL: its own stamp, but no longer on the roster", () => {
    expect(
      agentStartedSession(
        { origin: "playbook", metadata: { startedByAgentId: A }, agentIds: [] },
        A
      )
    ).toBe(false);
  });
});

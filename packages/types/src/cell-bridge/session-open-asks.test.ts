/**
 * `sessions.openAsks` (frame contract 63): the owed slots of one read
 * projected to the lean rows a list cell draws with `sessions.ask`. Each row
 * rules out a wrong outcome:
 *  - a slot with an ask is kept, a slot that asks nothing is dropped (rules
 *    out "every owed deliverable listed as a question");
 *  - the read's order is kept (rules out a re-sort that buries the oldest);
 *  - a session with no title is null, never "undefined" or a guess;
 *  - only the lean fields travel (rules out the ask's options or the asker
 *    reaching the list);
 *  - `limit` cuts the rows, never `total`; a full read says it is a floor.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_PUBLISHABLE_READ_OPS,
  CELL_BRIDGE_READ_OPS,
  SESSION_OPEN_ASKS_SCAN_MAX,
  isCellBridgeSynapOnlyReadOp,
  pickBridgeParams,
  sessionOpenAsksAnswer,
  type OpenAskSlotRow,
} from "./index.js";

const ask = { kind: "confirm", lookedAt: [{ id: "e1", title: "Deal" }] };

const slots: OpenAskSlotRow[] = [
  // Oldest owed first, as `listOwedSlots` answers.
  {
    sessionId: "s1",
    sessionTitle: "Pricing page",
    label: "Pick a price",
    ask,
    askVersion: 2,
  },
  // A deliverable handed to the person with no question: not an ask.
  { sessionId: "s2", sessionTitle: "Launch", label: "Write the post" },
  { sessionId: "s3", sessionTitle: null, label: "Which logo?", ask },
  { sessionId: "s1", label: "Approve the copy", ask, askVersion: 1 },
];

describe("sessionOpenAsksAnswer", () => {
  it("keeps the slots that ask, drops the rest, in the read's order, lean", () => {
    expect(sessionOpenAsksAnswer(slots, 20)).toEqual({
      asks: [
        {
          sessionId: "s1",
          sessionTitle: "Pricing page",
          label: "Pick a price",
          askVersion: 2,
        },
        {
          sessionId: "s3",
          sessionTitle: null,
          label: "Which logo?",
          askVersion: null,
        },
        {
          sessionId: "s1",
          sessionTitle: null,
          label: "Approve the copy",
          askVersion: 1,
        },
      ],
      total: 3,
    });
  });

  it("cuts the rows to limit, never the total", () => {
    const answer = sessionOpenAsksAnswer(slots, 1);
    expect(answer.asks.map((a) => a.label)).toEqual(["Pick a price"]);
    expect(answer.total).toBe(3);
    expect(answer.truncated).toBeUndefined();
  });

  it("says the total is a floor when the read came back full", () => {
    const full = Array.from({ length: SESSION_OPEN_ASKS_SCAN_MAX }, (_, i) => ({
      sessionId: `s${i}`,
      label: `Ask ${i}`,
      ask,
    }));
    const answer = sessionOpenAsksAnswer(full, 20);
    expect(answer.asks).toHaveLength(20);
    expect(answer.total).toBe(SESSION_OPEN_ASKS_SCAN_MAX);
    expect(answer.truncated).toBe(true);
  });

  it("answers no asks as an empty list, not an error", () => {
    expect(sessionOpenAsksAnswer([], 20)).toEqual({ asks: [], total: 0 });
  });
});

describe("the sessions.openAsks read", () => {
  it("takes only a limit, is read once over a project, narrows under a filter, Synap's own and never published", () => {
    expect(CELL_BRIDGE_READ_OPS["sessions.openAsks"]).toEqual(["limit"]);
    expect(
      pickBridgeParams("sessions.openAsks", {
        limit: 5,
        projectId: "not-yours",
        workspaceId: "not-yours",
      })
    ).toEqual({ limit: 5 });
    expect(CELL_BRIDGE_PROJECT_MERGED_OPS.has("sessions.openAsks")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["sessions.openAsks"]).toBe("filters");
    expect(isCellBridgeSynapOnlyReadOp("sessions.openAsks")).toBe(true);
    expect(CELL_BRIDGE_PUBLISHABLE_READ_OPS.has("sessions.openAsks")).toBe(
      false
    );
  });
});

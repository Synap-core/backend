/**
 * THE edge read shape (links plan L4). Each row names the wrong rule it
 * RULES OUT: a row that rules out nothing is decoration.
 */
import { describe, expect, it } from "vitest";
import {
  EDGE_OUTCOMES,
  edgeSettledOf,
  edgeViewOf,
  isLiveEdgeRow,
  type EdgeRow,
} from "./index.js";

const AT = "2026-12-14T10:00:00.000Z";
const row = (over: Partial<EdgeRow> = {}): EdgeRow => ({
  id: "l-1",
  linkType: "blocked_by",
  fromType: "session",
  fromId: "s-a",
  toType: "session",
  toId: "s-b",
  createdAt: new Date(AT),
  state: "active",
  ...over,
});

describe("edgeViewOf", () => {
  it.each([
    {
      // Rules out "the target's verdict wins over the link's own state": a
      // released dependency whose blocker later delivered still reads released.
      name: "released, target delivered",
      r: row({
        state: "released",
        releasedAt: AT,
        releasedBy: "u-1",
        releaseReason: "Re-planned",
      }),
      target: { status: "closed", closedAs: "done" as const },
      outcome: "released",
      live: false,
    },
    {
      // Rules out "voided is a kind of released" (a reader counting it).
      name: "voided",
      r: row({ state: "voided", releasedAt: AT, releaseReason: "mistake" }),
      target: undefined,
      outcome: "voided",
      live: false,
    },
    {
      // Rules out "replaced is a stored state": the successor column says it.
      name: "active with a successor",
      r: row({ replacedByLinkId: "l-2" }),
      target: { status: "active" },
      outcome: "replaced",
      live: false,
    },
    {
      // Rules out "the target read now beats the snapshot" (first verdict
      // wins: a delivered snapshot stays delivered after the target reopens).
      name: "snapshot delivered, target reopened",
      r: row({
        settled: { outcome: "delivered", at: AT, transitionEventId: "e-1" },
      }),
      target: { status: "active" },
      outcome: "delivered",
      live: true,
    },
    {
      // Rules out "settled means not live": a delivered blocker's link still
      // holds the history and stays active until someone releases it.
      name: "snapshot dropped",
      r: row({
        settled: { outcome: "dropped", at: AT, transitionEventId: null },
      }),
      target: undefined,
      outcome: "dropped",
      live: true,
    },
    {
      // Rules out "no snapshot ⇒ open" when the reader DID read the target.
      name: "no snapshot, target closed done",
      r: row(),
      target: { status: "closed", closedAs: "done" as const },
      outcome: "delivered",
      live: true,
    },
    {
      // Rules out "no target ⇒ dropped/unknown": an unread target is open.
      name: "no snapshot, no target",
      r: row(),
      target: undefined,
      outcome: "open",
      live: true,
    },
    {
      // Rules out "an unknown state hides the row": a reader older than a new
      // state keeps counting it (never a silent disappearance).
      name: "unknown stored state",
      r: row({ state: "archived_by_future_code" }),
      target: undefined,
      outcome: "open",
      live: true,
    },
    {
      // Rules out "a malformed snapshot is a verdict".
      name: "malformed snapshot",
      r: row({ settled: { outcome: "won", at: AT } }),
      target: undefined,
      outcome: "open",
      live: true,
    },
  ])("$name → $outcome (live $live)", ({ r, target, outcome, live }) => {
    const v = edgeViewOf(r, target);
    expect(v.outcome).toBe(outcome);
    expect(v.live).toBe(live);
    expect(isLiveEdgeRow(r)).toBe(live);
    expect(EDGE_OUTCOMES).toContain(v.outcome);
  });

  it("a released link carries who, when and why; an active one carries none of it", () => {
    const released = edgeViewOf(
      row({
        state: "released",
        releasedAt: new Date(AT),
        releasedBy: "agent-1",
        releaseReason: "The blocker was dropped",
      })
    );
    expect(released).toMatchObject({
      id: "l-1",
      type: "blocked_by",
      from: { kind: "session", id: "s-a" },
      to: { kind: "session", id: "s-b" },
      created: AT,
      releasedAt: AT,
      releasedBy: "agent-1",
      reason: "The blocker was dropped",
      settledAt: null,
    });
    // Stale release facts on an ACTIVE row (a re-link that reused nothing)
    // are never reported as if it had been released.
    const active = edgeViewOf(
      row({ releasedAt: AT, releasedBy: "x", releaseReason: "stale" })
    );
    expect(active).toMatchObject({
      releasedAt: null,
      releasedBy: null,
      reason: null,
    });
  });

  it("the snapshot's time is settledAt", () => {
    expect(
      edgeViewOf(
        row({
          settled: { outcome: "delivered", at: AT, transitionEventId: "e" },
        })
      ).settledAt
    ).toBe(AT);
    expect(edgeSettledOf(null)).toBeNull();
    expect(edgeSettledOf({ outcome: "dropped", at: 5 })).toBeNull();
  });
});

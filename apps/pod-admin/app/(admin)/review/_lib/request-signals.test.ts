/**
 * One row per request (`request-signals.ts`): the needs-you signals fold and
 * sample, the page does not. Shaped like the real queue of 30 Dec 2026: a
 * group past the 20 sampled ids, a page that stopped before the last ones.
 */
import { describe, expect, it } from "vitest";
import {
  requestSignals,
  signalIdOf,
  type WaitingRequest,
} from "./request-signals";
import {
  focusedRow,
  reviewRows,
  type ProposalFacts,
  type ReviewSignal,
} from "./review-rows";

const request = (
  id: string,
  over: Partial<WaitingRequest> = {}
): WaitingRequest => ({
  id,
  proposalType: "create",
  targetType: "document",
  targetName: `Doc ${id}`,
  data: {},
  createdAt: "2026-12-29T10:00:00.000Z",
  viewerCanReview: true,
  revisionHistory: [],
  class: "objectWork",
  revertable: true,
  sessionId: "s1",
  ...over,
});

const cluster = (
  id: string,
  members: string[],
  over: Partial<ReviewSignal> = {}
): ReviewSignal => ({
  id: `cluster:${id}`,
  kind: "proposal-cluster",
  title: `Create Document “Doc ${members[0]}”`,
  count: members.length,
  repeatCount: 1,
  groupKey: "session:s1",
  sessionTitle: "Notes from the Monday call",
  ageBucket: "recent",
  occurredAt: "2026-12-29T10:00:00.000Z",
  category: "governance",
  class: "objectWork",
  target: { kind: "proposal", id: members[0]! },
  proposalIds: members.slice(0, 20),
  ...over,
});

const ids = (signals: readonly ReviewSignal[]) =>
  signals.map((s) => (s.target?.kind === "proposal" ? s.target.id : s.id));

const factsOf = (requests: readonly WaitingRequest[]) =>
  new Map(
    requests.map((r) => [
      r.id,
      { ...r, requestData: r.data } as unknown as ProposalFacts,
    ])
  );

describe("requestSignals", () => {
  it("lists every member of a group past the pod's 20 sampled ids, and the sweep takes each", () => {
    const requests = Array.from({ length: 25 }, (_, i) => request(`n${i}`));
    const signal = cluster(
      "notes",
      requests.map((r) => r.id)
    );
    // The folded signal alone: one row nobody can approve.
    expect(reviewRows([signal], factsOf(requests))[0]!.sweep).toBe(false);

    const out = requestSignals([signal], requests, { cut: false });
    expect(ids(out)).toEqual(requests.map((r) => r.id));
    const rows = reviewRows(out, factsOf(requests));
    expect(rows).toHaveLength(25);
    expect(rows.every((r) => r.sweep && r.count === 1)).toBe(true);
    // Each says its own name, never the sample's 25 times.
    expect(new Set(rows.map((r) => r.title)).size).toBe(25);
    expect(new Set(rows.map((r) => r.key)).size).toBe(25);
    expect(rows.every((r) => r.sessionId === "s1")).toBe(true);
  });

  it("gives the members past the sample to their own group, by session and change", () => {
    const mine = Array.from({ length: 21 }, (_, i) => request(`a${i}`));
    const other = request("b", { sessionId: "s2" });
    const otherChange = request("c", { proposalType: "delete" });
    const group = cluster(
      "a",
      mine.map((r) => r.id)
    );
    const out = requestSignals([group], [...mine, other, otherChange], {
      cut: false,
    });
    expect(ids(out)).toEqual(mine.map((r) => r.id));
  });

  it("adds the requests past the signals' page, named and filed as the pod named them", () => {
    const seen = request("seen");
    const past = request("past", {
      sessionId: "s9",
      sessionGoal: "Security review",
      package: "data-changes",
      agentUserId: "agent-1",
      agentActorName: "Claude Code",
    });
    const hidden = request("hidden", { sessionId: "private" });
    const signals = [cluster("seen", ["seen"])];
    const all = [seen, past, hidden];
    // Read whole: what no signal stands for is left out on purpose.
    expect(ids(requestSignals(signals, all, { cut: false }))).toEqual(["seen"]);

    const out = requestSignals(signals, all, { cut: true });
    expect(ids(out)).toEqual(["seen", "past", "hidden"]);
    const rows = reviewRows(out, factsOf(all));
    expect(rows[1]).toMatchObject({
      sessionId: "s9",
      sessionTitle: "Security review",
      agent: { id: "agent-1", label: "Claude Code" },
      sweep: true,
    });
    // A session the reader may not open is never implied.
    expect(rows[2]).toMatchObject({ sessionId: null, sessionTitle: null });
  });

  it("keeps a signal that stands for one request, and everything that is not one", () => {
    const ask = {
      ...cluster("x", ["x"]),
      id: "slot:1",
      kind: "owed-slot",
      target: { kind: "session", id: "s1" },
      proposalIds: undefined,
    } as ReviewSignal;
    const one = cluster("one", ["one"]);
    expect(
      requestSignals([ask, one], [request("one")], { cut: false })
    ).toEqual([ask, one]);
  });

  it("keeps a member the list read did not carry: unread, never dropped", () => {
    const out = requestSignals([cluster("a", ["a1", "a2"])], [request("a1")], {
      cut: false,
    });
    expect(ids(out)).toEqual(["a1", "a2"]);
    const rows = reviewRows(out, factsOf([request("a1")]));
    expect(rows.map((r) => r.sweep)).toEqual([true, false]);
  });

  it("a link to the group's own signal still lands on it", () => {
    const requests = [request("a1"), request("a2")];
    const rows = reviewRows(
      requestSignals([cluster("a", ["a1", "a2"])], requests, { cut: false }),
      factsOf(requests)
    );
    expect(signalIdOf(rows[1]!.key)).toBe("cluster:a");
    expect(focusedRow(rows, "cluster:a")?.key).toBe(rows[0]!.key);
    expect(focusedRow(rows, "a2")?.key).toBe(rows[1]!.key);
  });
});

/**
 * A WITHDRAWN slot is a record: it never shadows or absorbs a live slot that
 * took its words. Every label lookup over stored slots that can reach one is
 * pinned here (the same words under a NEW key beside a withdrawn slot).
 * Pure functions only.
 */
import { describe, it, expect } from "vitest";
import type { ExpectedOutput } from "@synap/playbooks";
import { newlyAskedSlots } from "../slot-asked-event.js";
import { newlyBlockedSlots } from "../block-guidelines.js";
import { stampBlocked, stampUnblocked } from "../block-output.js";
import { stampDelegated } from "../delegate-output.js";
import { stampReturned } from "../return-delegated-slot.js";
import { stampAnswered } from "../answer-slot.js";

const ASK = { mode: "act", steps: ["Rotate it"] } as never;
const withdrawn = (over: Partial<ExpectedOutput> = {}): ExpectedOutput =>
  ({
    key: "old",
    kind: "access",
    label: "Rotate token",
    owner: "human",
    blockedReason: "physical",
    ask: ASK,
    retiredAt: "2026-12-01T00:00:00.000Z",
    ...over,
  }) as ExpectedOutput;
const live = (over: Partial<ExpectedOutput> = {}): ExpectedOutput =>
  ({
    key: "new",
    kind: "access",
    label: "Rotate token",
    owner: "human",
    blockedReason: "physical",
    ask: ASK,
    ...over,
  }) as ExpectedOutput;

describe("a withdrawn namesake is not the slot", () => {
  it("newlyAskedSlots: the same ask under a new key beside a withdrawn slot is a new ask", () => {
    expect(newlyAskedSlots([withdrawn()], [withdrawn(), live()])).toEqual([
      live(),
    ]);
  });

  it("newlyAskedSlots CONTROL: the same ask on a live slot is still not new", () => {
    expect(newlyAskedSlots([live()], [live()])).toEqual([]);
  });

  it("newlyBlockedSlots: the same block under a new key beside a withdrawn slot is declared", () => {
    expect(
      newlyBlockedSlots([withdrawn()], [withdrawn(), live()]).map(
        (b) => b.label
      )
    ).toEqual(["Rotate token"]);
  });

  const pair = (): ExpectedOutput[] => [
    withdrawn({ owner: undefined, blockedReason: undefined, ask: undefined }),
    {
      key: "new",
      kind: "access",
      label: "Rotate token",
      owner: undefined,
    } as ExpectedOutput,
  ];

  it("stampBlocked touches the live slot only", () => {
    const [w, l] = stampBlocked(pair(), "Rotate token", "physical", "why");
    expect(w).toEqual(pair()[0]);
    expect(l!.owner).toBe("human");
  });

  it("stampUnblocked touches the live slot only", () => {
    const both = [withdrawn(), live()];
    const [w, l] = stampUnblocked(both, "Rotate token");
    expect(w).toEqual(both[0]);
    expect(l!.owner).toBeUndefined();
  });

  it("stampDelegated touches the live slot only", () => {
    const [w, l] = stampDelegated(pair(), "Rotate token", "reviewer");
    expect(w).toEqual(pair()[0]);
    expect(l!.delegatedTo).toBe("reviewer");
  });

  it("stampReturned touches the live slot only", () => {
    const both = [
      withdrawn({ delegatedTo: "reviewer" } as never),
      live({ delegatedTo: "reviewer" } as never),
    ];
    const [w, l] = stampReturned(both, "Rotate token", "no");
    expect(w).toEqual(both[0]);
    expect(l!.returnedReason).toBe("no");
    expect(l!.delegatedTo).toBeUndefined();
  });
});

describe("labels are not unique: a door that picked the SECOND namesake stamps it", () => {
  // Two live slots, one label, told apart by key (`addOutput` appends, birth
  // keeps duplicates, a done slot is live, pod admin answers by key).
  const twins = (): ExpectedOutput[] => [
    live({ key: "first" }),
    live({ key: "second" }),
  ];
  const second = { key: "second", label: "Rotate token" };

  it("stampUnblocked by key hands back the second, not the first", () => {
    const [a, b] = stampUnblocked(twins(), second);
    expect(a!.owner).toBe("human");
    expect(b!.owner).toBeUndefined();
  });

  it("stampBlocked by key blocks the second only", () => {
    const open = twins().map((o) => ({ ...o, owner: undefined }));
    const [a, b] = stampBlocked(
      open as ExpectedOutput[],
      second,
      "physical",
      "why"
    );
    expect(a!.owner).toBeUndefined();
    expect(b!.owner).toBe("human");
  });

  it("stampDelegated by key delegates the second only", () => {
    const [a, b] = stampDelegated(twins(), second, "reviewer");
    expect(a!.delegatedTo).toBeUndefined();
    expect(b!.delegatedTo).toBe("reviewer");
  });

  it("stampReturned by key returns the second only", () => {
    const both = twins().map((o) => ({ ...o, delegatedTo: "reviewer" }));
    const [a, b] = stampReturned(both as ExpectedOutput[], second, "no");
    expect(a!.delegatedTo).toBe("reviewer");
    expect(b!.delegatedTo).toBeUndefined();
  });

  it("stampAnswered at index 1 hands the second slot back (the answer and the hand-back land on one slot)", () => {
    const answer = { type: "text", value: "done" } as never;
    const out = stampAnswered(twins(), 1, { value: answer } as never);
    expect(out[1]!.owner).toBeUndefined();
    expect(out[0]!.owner).toBe("human");
  });

  it("a bare label still stamps every live namesake (the old behaviour)", () => {
    const [a, b] = stampUnblocked(twins(), "Rotate token");
    expect(a!.owner).toBeUndefined();
    expect(b!.owner).toBeUndefined();
  });
});

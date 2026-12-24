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

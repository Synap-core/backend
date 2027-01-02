/**
 * Every pair the worker can write is in exactly one place: handed over once
 * its approver was asked (`HANDED_OVER`), applied by an executor of its own,
 * or filed by no door of the pod (`NOT_HANDED_OVER`), then handed over on
 * nobody's yes.
 *
 * The pairs are `MATERIALIZED_DOORS`, held equal to what the worker writes by
 * `catch-all-effect-receipt.test.ts`: a pair the worker learns to write is red
 * there, then here. What each entry asks is held by
 * `handed-over.pglite.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { registerApproveExecutors } from "../routers/proposals/approve-executors.js";
import { proposalExecRegistry } from "../routers/proposals/execution-registry.js";
import { MATERIALIZED_DOORS } from "../routers/proposals/executors/catch-all.js";
import {
  HANDED_OVER,
  NOT_HANDED_OVER,
} from "../services/proposals/handed-over.js";

registerApproveExecutors();
const places = (pair: string) =>
  [
    Object.hasOwn(HANDED_OVER, pair),
    !!proposalExecRegistry.resolveExact(pair),
    Object.hasOwn(NOT_HANDED_OVER, pair),
  ].filter(Boolean).length;

describe("what the worker can write", () => {
  it("is in exactly one place", () => {
    expect(MATERIALIZED_DOORS.size).toBeGreaterThan(15);
    expect(
      [...MATERIALIZED_DOORS].filter((pair) => places(pair) !== 1),
      "say in HANDED_OVER who may approve it, or in NOT_HANDED_OVER what to do instead"
    ).toEqual([]);
    expect(places("made_up/create")).toBe(0);
  });

  it("no entry outlives what the worker writes", () => {
    expect(
      [...Object.keys(HANDED_OVER), ...Object.keys(NOT_HANDED_OVER)].filter(
        (pair) =>
          !MATERIALIZED_DOORS.has(pair) &&
          // Its own verb, for a write of the worker's.
          pair !== "relation/expose"
      )
    ).toEqual([]);
  });
});

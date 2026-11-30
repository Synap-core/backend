/**
 * WHO WORKS THE RUN NOW (`runWorkerOf`, finding dd19a067): the holder wins
 * over `runOn`, because every hand-off rewrites `holder` and never `runOn`
 * (`requeueRunForHandOff`; `run-blocked-ask.ts` to another agent, or to
 * Synap AI with executor `is-agent`). A Synap AI turn is owed only to a
 * `synap_ai` holder, or to a run with NO holder whose executor is `is-agent`.
 *
 * The rows that rule a wrong rule out are the ones where `runOn` and `holder`
 * DISAGREE (both directions), and the holders that are neither Synap AI nor a
 * named agent (an agent not named yet, a person, the pod, nobody): a rule
 * that reads `runOn` first, or falls back to Synap AI on "no agent", fails
 * them.
 */
import { describe, expect, it } from "vitest";
import { agentHolderOf, runWorkerOf } from "./run-holder.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const holder = (kind: string, id: string | null = null) => ({
  kind,
  id,
  assignedAt: "2026-11-28T13:00:00.000Z",
  claimedAt: null,
});
const runOn = (agentUserId: string | null) => ({
  executor: agentUserId ? "external-agent" : "is-agent",
  agentUserId,
  via: "named",
  passedOver: null,
});

describe("runWorkerOf: the holder wins", () => {
  it.each([
    [
      "runOn names agent A, the run was handed to Synap AI (holder synap_ai)",
      { holder: holder("synap_ai"), runOn: runOn(A), executor: "is-agent" },
      { kind: "synap_ai" },
    ],
    [
      "runOn names agent A, the run was handed to agent B",
      {
        holder: holder("agent", B),
        runOn: runOn(A),
        executor: "external-agent",
      },
      { kind: "agent", agentUserId: B },
    ],
    [
      "started on Synap AI, then handed to agent B",
      { holder: holder("agent", B), runOn: runOn(null), executor: "is-agent" },
      { kind: "agent", agentUserId: B },
    ],
    [
      "an agent not named yet (holder agent, id null): nobody, never Synap AI",
      {
        holder: holder("agent", null),
        runOn: runOn(null),
        executor: "is-agent",
      },
      { kind: "none" },
    ],
    [
      "a person holds it",
      { holder: holder("person", A), runOn: null, executor: "is-agent" },
      { kind: "none" },
    ],
    [
      "the pod's own process holds it",
      { holder: holder("machine"), runOn: null, executor: "is-agent" },
      { kind: "none" },
    ],
    [
      "nobody could take it",
      { holder: holder("none"), runOn: null, executor: "is-agent" },
      { kind: "none" },
    ],
    [
      "no holder recorded, runOn names agent A",
      { holder: null, runOn: runOn(A), executor: "external-agent" },
      { kind: "agent", agentUserId: A },
    ],
    [
      "no holder recorded, executor is-agent",
      { holder: null, runOn: null, executor: "is-agent" },
      { kind: "synap_ai" },
    ],
    [
      "no holder recorded, executor external-agent, no agent named",
      { holder: null, runOn: null, executor: "external-agent" },
      { kind: "none" },
    ],
  ])("%s", (_case, run, expected) => {
    expect(runWorkerOf(run)).toEqual(expected);
  });
});

describe("agentHolderOf", () => {
  it("names only an agent holder with an id", () => {
    expect(agentHolderOf(holder("agent", A))).toBe(A);
    expect(agentHolderOf(holder("agent", null))).toBeNull();
    expect(agentHolderOf(holder("synap_ai", A))).toBeNull();
    expect(agentHolderOf(null)).toBeNull();
  });
});

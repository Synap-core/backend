import { describe, it, expect } from "vitest";
import {
  deriveForceProposeWrites,
  deriveRunForceProposeWrites,
  buildRunSessionMetadata,
  buildDefinitionSnapshot,
  IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES,
  type RunChainContext,
} from "./run-playbook.js";
import type { Playbook } from "@synap/database/schema";

/**
 * These cover the LOAD-BEARING semantics ported from the (now-deleted) jobs-local
 * executePlaybookRun into the ONE spine (runPlaybook): the propose-only
 * governance stamp, the automation chain-context stamp, and the run
 * definitionSnapshot. Dropping any of them = auto-executing writes / a broken
 * depth floor / an un-diffable run, so they are pinned here as pure assertions.
 */

describe("deriveForceProposeWrites (propose-only governance stamp)", () => {
  it("is true only when metadata.governance.forceProposeWrites === true", () => {
    expect(
      deriveForceProposeWrites({ governance: { forceProposeWrites: true } })
    ).toBe(true);
  });

  it("is false for absent / falsy / non-boolean governance", () => {
    expect(deriveForceProposeWrites(null)).toBe(false);
    expect(deriveForceProposeWrites(undefined)).toBe(false);
    expect(deriveForceProposeWrites({})).toBe(false);
    expect(deriveForceProposeWrites({ governance: {} })).toBe(false);
    expect(
      deriveForceProposeWrites({ governance: { forceProposeWrites: false } })
    ).toBe(false);
    // A truthy-but-not-true value must NOT enable it (mirrors the old `=== true`).
    expect(
      deriveForceProposeWrites({ governance: { forceProposeWrites: "yes" } })
    ).toBe(false);
  });
});

describe("deriveRunForceProposeWrites (which runs ask first)", () => {
  it("an automation that asks first stamps an unstamped playbook's run", () => {
    // Founder, 27 Dec 2026, session dacc0961: the `playbook_run` step of an
    // automation stamped `forceProposeWrites` hands the spine its flag.
    expect(
      deriveRunForceProposeWrites({
        playbookMetadata: {},
        automationAsksFirst: true,
      })
    ).toBe(true);
  });

  it("the playbook's own stamp and a proposing batch still stamp it", () => {
    expect(
      deriveRunForceProposeWrites({
        playbookMetadata: { governance: { forceProposeWrites: true } },
      })
    ).toBe(true);
    expect(
      deriveRunForceProposeWrites({
        playbookMetadata: null,
        batchProposeWrites: true,
      })
    ).toBe(true);
  });

  it("control: nothing asks first, nothing is stamped", () => {
    expect(
      deriveRunForceProposeWrites({
        playbookMetadata: {},
        batchProposeWrites: false,
        automationAsksFirst: false,
      })
    ).toBe(false);
  });
});

describe("buildRunSessionMetadata (session metadata stamps)", () => {
  const chain: RunChainContext = {
    automationRunId: "run-1",
    automationId: "auto-1",
    chainDepth: 2,
    rootRunId: "root-1",
    chainAutomationIds: ["auto-1"],
  };

  it("stamps governance when forceProposeWrites is set", () => {
    expect(buildRunSessionMetadata({ forceProposeWrites: true })).toEqual({
      governance: { forceProposeWrites: true },
    });
  });

  it("stamps the automation chain context (F2 depth floor) when provided", () => {
    const meta = buildRunSessionMetadata({
      chainContext: chain,
      forceProposeWrites: false,
    });
    expect(meta).toEqual({
      automationId: "auto-1",
      automationRunId: "run-1",
      automationChainContext: {
        automationRunId: "run-1",
        automationId: "auto-1",
        chainDepth: 2,
        rootRunId: "root-1",
        chainAutomationIds: ["auto-1"],
      },
    });
  });

  it("ALSO stamps automationId/automationRunId TOP-LEVEL — the filter `session-kind.ts` reads", () => {
    // `sessionAutomationWhere`/`AUTOMATION_KEYS` read only the top-level keys,
    // not `automationChainContext` (a different consumer's shape). Without
    // this, a playbook_run session opened from a scheduled automation was
    // invisible to that automation's "run sessions" filter even though its
    // kind still correctly derived as `run` via origin/playbookId.
    const meta = buildRunSessionMetadata({
      chainContext: chain,
      forceProposeWrites: false,
    });
    expect(meta.automationId).toBe("auto-1");
    expect(meta.automationRunId).toBe("run-1");
  });

  it("stamps the triggering event id NESTED, never as a top-level key (0256)", () => {
    // The session's answer to "which fact am I here because of". NESTED under
    // `automationChainContext` deliberately: `session-kind.ts` classifies a row
    // as `kind:'run'` from the TOP-LEVEL automation keys, so a new sibling up
    // there is a classification hazard for no gain.
    const meta = buildRunSessionMetadata({
      chainContext: { ...chain, triggerEventId: "evt-1" },
      forceProposeWrites: false,
    });
    expect(
      (meta.automationChainContext as Record<string, unknown>).triggerEventId
    ).toBe("evt-1");
    expect("triggerEventId" in meta).toBe(false);
  });

  it("OMITS triggerEventId when the run had no triggering event", () => {
    // A cron / manual / webhook run has no event row. Absent, not null: an
    // explicit null would read as "the event was lost" rather than "none".
    const meta = buildRunSessionMetadata({
      chainContext: chain,
      forceProposeWrites: false,
    });
    expect(
      "triggerEventId" in
        (meta.automationChainContext as Record<string, unknown>)
    ).toBe(false);
  });

  it("defaults chainDepth/rootRunId/chainAutomationIds like the old jobs stamp", () => {
    const meta = buildRunSessionMetadata({
      chainContext: {
        automationRunId: "run-9",
        automationId: "auto-9",
      } as RunChainContext,
      forceProposeWrites: false,
    });
    expect(meta).toEqual({
      automationId: "auto-9",
      automationRunId: "run-9",
      automationChainContext: {
        automationRunId: "run-9",
        automationId: "auto-9",
        chainDepth: 0,
        rootRunId: "run-9",
        chainAutomationIds: [],
      },
    });
  });

  it("carries BOTH stamps together and is empty when neither applies", () => {
    expect(
      buildRunSessionMetadata({ chainContext: chain, forceProposeWrites: true })
    ).toEqual({
      automationId: "auto-1",
      automationRunId: "run-1",
      automationChainContext: {
        automationRunId: "run-1",
        automationId: "auto-1",
        chainDepth: 2,
        rootRunId: "root-1",
        chainAutomationIds: ["auto-1"],
      },
      governance: { forceProposeWrites: true },
    });
    expect(buildRunSessionMetadata({ forceProposeWrites: false })).toEqual({});
  });
});

describe("buildDefinitionSnapshot (D3c run snapshot)", () => {
  it("snapshots version/goalTemplate/stages/params/expectedOutputs/criteria", () => {
    const playbook = {
      version: 3,
      goalTemplate: "Do {{x}}",
      stages: [{ key: "s1" }],
      params: [{ name: "x" }],
      expectedOutputs: [{ label: "out" }],
      criteria: [{ key: "c1" }],
      guidance: [{ ref: "kind:brand-voice-guide" }],
    } as unknown as Playbook;
    expect(buildDefinitionSnapshot(playbook)).toEqual({
      version: 3,
      goalTemplate: "Do {{x}}",
      stages: [{ key: "s1" }],
      params: [{ name: "x" }],
      expectedOutputs: [{ label: "out" }],
      criteria: [{ key: "c1" }],
      // The DECLARED refs; the executor adds what the run used.
      guidance: { declared: [{ ref: "kind:brand-voice-guide" }] },
    });
  });
});

describe("IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES (subject-idempotency reuse gate)", () => {
  // A session is reused iff its status is NOT in this set: in flight is reused
  // (no daily re-dispatch, the Stellar runaway), terminal or an appointment is not.
  const IN_FLIGHT = ["active", "paused", "stale", "forming"] as const;
  const TERMINAL = ["closed", "failed", "cancelled"] as const;

  it("reuses every in-flight state, so a stuck or aged subject is not re-dispatched", () => {
    for (const status of IN_FLIGHT) {
      expect(IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES).not.toContain(status);
    }
  });

  it("does not reuse a terminal session or a scheduled appointment", () => {
    expect([...IDEMPOTENCY_NON_REUSABLE_SESSION_STATUSES].sort()).toEqual(
      [...TERMINAL, "scheduled"].sort()
    );
  });
});

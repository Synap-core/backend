/**
 * An unverified run acts on nothing (decision bc17d17f). The gate is one
 * function (`node-effects.ts`), called at both places the executor dispatches
 * a step; every output type and node type is classified, so a new step must
 * decide whether an unverified run may run it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  READ_ONLY_NODE_TYPES,
  PREVIEWED_NODE_TYPES,
  UNVERIFIED_HELD_OUTPUT_TYPES,
  UNVERIFIED_RUN_OUTPUT_TYPES,
  heldOnUnverifiedRun,
  unverifiedHoldOutput,
  wasHeldUnverified,
} from "../node-effects.js";
import { firedByItsOwnWebhook } from "../../utils/observation-door.js";
import {
  nestedRunChain,
  nextRunCause,
  rootRunCause,
} from "../../utils/automation-start.js";
import {
  automationChainOfCause,
  type TransitionCause,
} from "@synap-core/types/lifecycle";

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("the unverified-run gate", () => {
  it("holds a record-update step of an unverified run and says why", () => {
    const node = {
      type: "output",
      data: { outputType: "entity_update", config: {} },
    };
    expect(unverifiedHoldOutput({ unverified: true }, node)).toMatchObject({
      status: "unverified",
      held: true,
      reason: expect.stringContaining("cannot verify"),
    });
  });

  it("runs the same step on a verified run", () => {
    const node = {
      type: "output",
      data: { outputType: "entity_update", config: {} },
    };
    expect(unverifiedHoldOutput({}, node)).toBeNull();
    expect(unverifiedHoldOutput({ unverified: false }, node)).toBeNull();
  });

  it("runs a read-only step on an unverified run", () => {
    for (const type of READ_ONLY_NODE_TYPES) {
      expect(unverifiedHoldOutput({ unverified: true }, { type }), type).toBe(
        null
      );
    }
  });

  it("holds every step that dispatches, waits, starts a run or reaches outside", () => {
    for (const type of PREVIEWED_NODE_TYPES) {
      if (type === "output") continue;
      expect(heldOnUnverifiedRun(type), type).toBe(true);
    }
  });

  it("keeps the three output types that govern themselves", () => {
    for (const t of ["record_observation", "set_state", "move_named"]) {
      expect(heldOnUnverifiedRun("output", t), t).toBe(false);
    }
  });

  it("fails closed on a step type it has never heard of", () => {
    expect(heldOnUnverifiedRun("brand_new_step")).toBe(true);
    expect(heldOnUnverifiedRun("output", "brand_new_output")).toBe(true);
    expect(heldOnUnverifiedRun("output", undefined)).toBe(true);
  });
});

describe("a run fired directly by the webhook its automation is bound to", () => {
  const bound = {
    triggerType: "webhook",
    triggerConfig: { webhookSubscriptionId: "sub-1" },
  };
  const delivery = { type: "webhook", webhookSubscriptionId: "sub-1" };
  const chain = (cause: TransitionCause) => automationChainOfCause(cause)!;
  const direct = chain(nextRunCause(null, "run-1", "auto-1", true));

  it("is that run, and its chain keeps the mark", () => {
    expect(firedByItsOwnWebhook(bound, delivery, direct)).toBe(true);
    expect(direct.unverified).toBe(true);
    // A released worker fire begins its own chain too.
    expect(
      firedByItsOwnWebhook(
        bound,
        delivery,
        chain(rootRunCause("run-2", "auto-1"))
      )
    ).toBe(true);
  });

  it("is not a run of another subscription, trigger type or payload", () => {
    const no = (
      automation: { triggerType: string; triggerConfig: unknown },
      payload: Record<string, unknown> | null
    ) => expect(firedByItsOwnWebhook(automation, payload, direct)).toBe(false);
    no(bound, { ...delivery, webhookSubscriptionId: "sub-2" });
    no({ ...bound, triggerType: "event" }, delivery);
    no({ ...bound, triggerConfig: {} }, delivery);
    no({ ...bound, triggerConfig: null }, delivery);
    no(
      { ...bound, triggerConfig: { webhookSubscriptionId: "" } },
      { type: "webhook", webhookSubscriptionId: "" }
    );
    no(bound, null);
    no(bound, { eventType: "external_webhook.received.completed" });
    // Named in the sender's body only.
    no(bound, { type: "manual", body: delivery, data: delivery });
  });

  it("is not a run further down a chain, whatever started the chain", () => {
    const parent = nextRunCause(null, "run-0", "auto-0", true);
    const reaction: TransitionCause = {
      transitionId: "t-1",
      chainId: "t-1",
      depth: 1,
      seenAutomationIds: [],
    };
    for (const cause of [parent, reaction]) {
      expect(
        firedByItsOwnWebhook(
          bound,
          delivery,
          chain(nextRunCause(cause, "run-1", "auto-1", true))
        )
      ).toBe(false);
    }
    const child = nestedRunChain(direct, {
      runId: "run-c",
      automationId: "auto-c",
    });
    expect(child.ok).toBe(true);
    if (!child.ok) return;
    expect(child.chain.unverified).toBe(true);
    expect(firedByItsOwnWebhook(bound, delivery, child.chain)).toBe(false);
  });
});

describe("wasHeldUnverified", () => {
  const held = { status: "unverified", held: true, reason: "r" };

  it("reads a held step, and a loop with one held item", () => {
    expect(wasHeldUnverified(held)).toBe(true);
    expect(
      wasHeldUnverified({
        status: "completed",
        results: [{ output: { status: "ok" } }, { output: held }],
      })
    ).toBe(true);
  });

  it("is false for anything else", () => {
    for (const o of [
      null,
      "unverified",
      { status: "unverified" },
      { status: "unverified", held: false },
      { status: "completed", results: [{ error: "x" }, null] },
    ]) {
      expect(wasHeldUnverified(o)).toBe(false);
    }
  });
});

describe("every step is classified for an unverified run", () => {
  it("every output type of the executor is held or runs by itself, never both", () => {
    const src = read("../steps/output.ts");
    const start = src.indexOf("switch (data.outputType) {");
    const end = src.indexOf("export function notificationDigest", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const labels = [
      ...src.slice(start, end).matchAll(/^ {4}case "([a-z_]+)":/gm),
    ].map((m) => m[1]!);
    expect(labels.length).toBeGreaterThan(12);
    for (const t of labels) {
      const held = UNVERIFIED_HELD_OUTPUT_TYPES.has(t);
      const own = UNVERIFIED_RUN_OUTPUT_TYPES.has(t);
      expect(held !== own, `${t} must be in exactly one set`).toBe(true);
    }
    for (const t of [
      ...UNVERIFIED_HELD_OUTPUT_TYPES,
      ...UNVERIFIED_RUN_OUTPUT_TYPES,
    ]) {
      expect(labels, t).toContain(t);
    }
  });

  it("the executor asks the gate before both of its dispatch switches", () => {
    const src = read("../automation-executor.ts");
    const main = /unverifiedHoldOutput\(\s*holdGate,\s*node\s*\)/g;
    const child = /unverifiedHoldOutput\(\s*holdGate,\s*childNode\s*\)/g;
    expect(src.match(main)).toHaveLength(1);
    expect(src.match(child)).toHaveLength(1);
    expect(src.search(main)).toBeLessThan(src.indexOf("switch (node.type) {"));
    expect(src.search(child)).toBeLessThan(
      src.indexOf("switch (childNode.type) {")
    );
  });
});

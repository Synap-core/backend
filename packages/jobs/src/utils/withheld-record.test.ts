/**
 * What a run is handed of a session or a goal its readers do not all read: ids,
 * where it stands, its verdict, dates. Asked of EVERY event the catalog names
 * about one, so a field added to an event stays out until it is listed.
 */
import { describe, expect, it } from "vitest";
import { OperationalEventTypes } from "@synap/events/event-types";
import { evaluateCondition } from "../workers/condition-eval.js";
import {
  deepResolveTemplates,
  resolveTemplate,
} from "../workers/template-resolve.js";
import type { StepContext } from "../workers/automation-executor-types.js";
import {
  WORDS_WITHHELD_KEY,
  workInputWithoutWords,
} from "./withheld-record.js";

const WORK = "11111111-1111-4111-8111-111111111111";
const WORDS = "Plan the offsite";

const events = Object.values(OperationalEventTypes)
  .filter((e) => /^(focus_session|slot|playbook_run|track)\./.test(e.type))
  .map((e) => {
    const shape = (e.payload as { shape?: Record<string, unknown> }).shape;
    return [e.type, Object.keys(shape ?? {})] as const;
  });

const handed = (eventType: string, data: Record<string, unknown>) =>
  workInputWithoutWords(
    { eventType, subjectId: `${WORK}/offsite`, data, userId: WORK },
    WORK,
    ["prep"]
  );

describe("a session's or goal's event without its words", () => {
  it("the catalog's events about one are asked", () => {
    expect(events.length).toBeGreaterThan(20);
  });

  it.each(events)("%s: no field carries a sentence", (type, keys) => {
    const said = [...keys, "aFieldAddedLater"];
    for (const value of [WORDS, { note: WORDS }, [WORDS], { a: { b: "x" } }]) {
      const input = handed(
        type,
        Object.fromEntries(said.map((key) => [key, value]))
      );
      expect(input.data).toEqual({});
      expect(JSON.stringify(input)).not.toContain(WORDS);
    }
  });

  it.each(["goal", "summary", "slotKey", "reason", "aFieldAddedLater"])(
    "%s stays out even when it is one word",
    (key) => {
      const input = handed("focus_session.closed.completed", { [key]: "x" });
      expect(input.data).toEqual({});
    }
  );

  it("a step travels only when its playbook declares it", () => {
    const moved = (data: Record<string, unknown>) =>
      handed("focus_session.stage_changed.completed", data).data;
    expect(moved({ fromStage: null, toStage: "prep" })).toEqual({
      fromStage: null,
      toStage: "prep",
    });
    expect(moved({ fromStage: "prep", toStage: "bens-exit" })).toEqual({
      fromStage: "prep",
    });
  });

  it("an id that spells a name stays out", () => {
    const input = handed("slot.transition.completed", {
      subjectId: `${WORK}/offsite`,
      sessionId: WORK,
    });
    expect(JSON.stringify(input)).not.toContain("offsite");
    expect(input.data).toEqual({ sessionId: WORK });
  });

  it("a step that uses a word left out fails and says why; a condition hears there is none", () => {
    const context: StepContext = {
      trigger: {
        payload: handed("focus_session.closed.completed", {
          goal: WORDS,
          status: "completed",
        }),
        subject: null,
      },
      steps: {},
      automation: { id: "a", state: {} },
    };
    expect(context.trigger.payload[WORDS_WITHHELD_KEY]).toBe(true);
    for (const use of [
      () => resolveTemplate("Done: {{trigger.payload.data.goal}}", context),
      () => deepResolveTemplates("{{trigger.payload.data.goal}}", context),
      () => resolveTemplate('{{trigger.payload["data"].goal}}', context),
    ])
      expect(use).toThrow(/left out.*not shared with this space/);
    expect(resolveTemplate("{{trigger.payload.data.status}}", context)).toBe(
      "completed"
    );
    expect(evaluateCondition("trigger.payload.data.goal != ''", context)).toBe(
      false
    );
  });
});

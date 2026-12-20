/**
 * An outside fact's WHEN reads as the author's own trigger label
 * (`ruleWhenWords` + `storedTriggerLabel`), never as a humanized token
 * ("Dev pr merged is recorded", automation 1b287593, 19 Dec 2026). A schedule
 * or a first-party event keeps its generated words: a label an edit left
 * behind never wins over the trigger as it is.
 */
import { describe, expect, it } from "vitest";
import {
  ruleWhenWords,
  storedLabelWords,
  storedTriggerLabel,
} from "./stored-rule-words.js";

const flow = (label: unknown) => ({
  nodes: [
    { id: "t", type: "trigger", data: { label } },
    { id: "s", type: "output", data: { label: "Not the trigger" } },
  ],
  edges: [],
});

describe("the trigger's own label", () => {
  it("is read when it is words, never when it is a token or absent", () => {
    expect(storedTriggerLabel(flow("A pull request merged"))).toBe(
      "A pull request merged"
    );
    expect(storedTriggerLabel(flow("dev.pr_merged"))).toBeNull();
    expect(storedTriggerLabel(flow("  "))).toBeNull();
    expect(storedTriggerLabel(flow(undefined))).toBeNull();
    expect(storedTriggerLabel({ nodes: [], edges: [] })).toBeNull();
    expect(storedLabelWords("entity_create")).toBeNull();
  });

  it("an outside fact reads as it; without one, the token as before", () => {
    const config = { eventPattern: "dev.pr_merged" };
    expect(
      ruleWhenWords(
        "event",
        config,
        null,
        storedTriggerLabel(flow("A pull request merged"))
      ).text
    ).toBe("A pull request merged");
    expect(ruleWhenWords("event", config).text).toBe(
      "Dev pr merged is recorded"
    );
    expect(ruleWhenWords("event", config, null, "dev.pr_merged").text).toBe(
      "Dev pr merged is recorded"
    );
  });

  it("a schedule and a first-party event keep their generated words", () => {
    expect(
      ruleWhenWords(
        "cron",
        { expression: "30 16 * * *", timezone: "Europe/Paris" },
        null,
        "Every morning"
      ).text
    ).toBe("Every day at 16:30 Europe/Paris");
    expect(
      ruleWhenWords(
        "event",
        {
          eventPattern: "entity.create.completed",
          filters: { profileSlug: "finding" },
        },
        null,
        "A finding is created"
      ).text
    ).toBe("A finding was created");
  });
});

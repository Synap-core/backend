import { describe, expect, it } from "vitest";
import {
  keepRecordClause,
  readTriggerRecordClause,
  recordClauseWords,
} from "./record-clause.js";
import { ruleWhenWords } from "./stored-rule-words.js";

const record = {
  profileSlug: "deal",
  filters: [
    { field: "properties.stage", operator: "in", value: ["won", "lost"] },
    { field: "properties.owner", operator: "is_not_empty" },
  ],
};
const config = { eventPattern: "entity.update.completed", record };

describe("a trigger's record clause", () => {
  it("reads the view grammar, its old operator names included", () => {
    expect(readTriggerRecordClause({})).toEqual({ ok: true, clause: null });
    expect(readTriggerRecordClause(config)).toEqual({
      ok: true,
      clause: record,
    });
    expect(
      readTriggerRecordClause({
        ...config,
        record: { filters: [{ field: "title", operator: "eq", value: "a" }] },
      })
    ).toMatchObject({
      clause: { filters: [{ operator: "equals" }] },
    });
  });

  it.each([undefined, "*", "proposal.*", "entity.delete.completed"])(
    "refuses one on %s: no record to read",
    (eventPattern) => {
      expect(readTriggerRecordClause({ eventPattern, record }).ok).toBe(false);
    }
  );

  it("an event trigger sent without it keeps it; a schedule leaves it", () => {
    const next = { eventPattern: "entity.create.completed" };
    expect(keepRecordClause("event", next, config)).toEqual({
      ...next,
      record,
    });
    expect(
      keepRecordClause("event", { ...next, record: null }, config)
    ).toEqual(next);
    expect(
      keepRecordClause("cron", { expression: "0 9 * * *" }, config)
    ).toEqual({ expression: "0 9 * * *" });
  });

  it("an event with no record leaves it behind, unless the caller sent one", () => {
    const next = { eventPattern: "dev.pr_merged" };
    expect(keepRecordClause("event", next, config)).toEqual(next);
    const sent = { ...next, record };
    expect(keepRecordClause("event", sent, config)).toEqual(sent);
    expect(readTriggerRecordClause(sent).ok).toBe(false);
  });

  it("reads as words in the automation's sentence", () => {
    const words = recordClauseWords(config);
    expect(words).toHaveLength(2);
    expect(words[0]).toBe("Stage is any of won, lost");
    expect(ruleWhenWords("event", config).onlyIf).toEqual(words);
  });
});

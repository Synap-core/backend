/**
 * An automation read as a sentence, and the one update each in-place edit
 * sends (`sentence-model.ts`). One automation the sentence shows whole (a
 * schedule and two steps in a line) and one with a switch (the shape of "A
 * pull request moves its change"), read-only in its outline. The outline of
 * the founder's own automations is in `sentence-outline.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { sentenceFit } from "@synap-core/types/automations";
import {
  readAutomationSentence,
  saveSpaceSave,
  scheduleIsValid,
  scheduleSave,
  stepsSave,
  withField,
  withoutStep,
  type AutomationSentenceSource,
} from "./sentence-model";
import { DAILY_DIGEST, EMAIL_FILING, PR_MOVES } from "./sentence.fixture";

const ID = "22222222-2222-4222-8222-222222222222";

describe("an automation the sentence shows whole", () => {
  const read = readAutomationSentence(DAILY_DIGEST);

  it("reads its When through the schedule wording, and offers to change it", () => {
    expect(read.when.words).toMatch(/weekday/i);
    expect(read.when.schedule).toEqual({
      frequency: "weekdays",
      time: "09:00",
      days: [1],
      dayOfMonth: 1,
    });
  });

  it("shows each Then step in line order, with its text fields labelled by the vocabulary", () => {
    expect(read.then.map((l) => l.nodeId)).toEqual(["action-1", "action-2"]);
    expect(read.then[1]!.words).toBe("Create a report");
    // A stored label that is a raw token is never shown as the step's words.
    expect(read.then[0]!.words).not.toMatch(/^notification$/);
    expect(read.then[0]!.words).toMatch(/^[A-Z].*“Your morning digest”$/);
    const fields = read.then[0]!.fields;
    expect(fields.map((f) => f.key)).toEqual(["title", "message"]);
    expect(
      fields.every((f) => f.label.length > 0 && !f.label.includes("_"))
    ).toBe(true);
    // A value under 60 characters with no line break is one line.
    expect(fields.find((f) => f.key === "message")?.multiline).toBe(false);
    // A reference (the kind a record is made of) is not text to type over.
    expect(read.then[1]!.fields.map((f) => f.key)).toEqual(["title"]);
    expect(read.partial).toBeNull();
    expect(read.canRemoveSteps).toBe(true);
  });

  it("a changed field saves ONE flow through the one Then writer: that step changes, the other is kept byte for byte", () => {
    const actions = withField(read.actions, "action-1", "title", "Your digest");
    const save = stepsSave(ID, DAILY_DIGEST, actions);
    expect(save.ok).toBe(true);
    if (!save.ok) return;
    expect(Object.keys(save.input)).toEqual(["id", "flowDefinition"]);
    const flow = save.input.flowDefinition!;
    const stored = DAILY_DIGEST.flowDefinition as typeof flow;
    expect(flow.nodes.map((n) => n.id)).toEqual([
      "trigger",
      "action-1",
      "action-2",
    ]);
    expect(flow.nodes[1]!.data.config).toEqual({
      title: "Your digest",
      message: "What moved since yesterday, and what needs you today.",
    });
    expect(flow.nodes[2]).toEqual(stored.nodes[2]);
    expect(flow.edges).toEqual(stored.edges);
  });

  it("an edit that changes nothing sends nothing", () => {
    expect(stepsSave(ID, DAILY_DIGEST, read.actions)).toEqual({
      ok: false,
      reason: "unchanged",
    });
  });

  it("removing a step keeps one line of steps", () => {
    const save = stepsSave(
      ID,
      DAILY_DIGEST,
      withoutStep(read.actions, "action-1")
    );
    expect(save.ok).toBe(true);
    if (!save.ok) return;
    const flow = save.input.flowDefinition!;
    expect(flow.nodes.map((n) => n.id)).toEqual(["trigger", "action-2"]);
    expect(sentenceFit(flow, "cron").fits).toBe(true);
  });

  it("a new schedule saves the trigger alone, keeping its zone and its other keys", () => {
    const save = scheduleSave(ID, DAILY_DIGEST, {
      frequency: "weekly",
      time: "17:30",
      days: [5, 1],
      dayOfMonth: 1,
    });
    expect(save).toEqual({
      ok: true,
      input: {
        id: ID,
        triggerType: "cron",
        triggerConfig: {
          expression: "30 17 * * 1,5",
          cron: "30 17 * * 1,5",
          timezone: "Europe/Paris",
        },
      },
    });
  });

  it("a schedule stored with no zone keeps its owner's (none is written)", () => {
    const noZone = {
      ...DAILY_DIGEST,
      triggerConfig: { expression: "0 9 * * *" },
    };
    const save = scheduleSave(ID, noZone, {
      frequency: "daily",
      time: "08:00",
      days: [1],
      dayOfMonth: 1,
    });
    expect(save.ok && save.input.triggerConfig).toEqual({
      expression: "0 8 * * *",
      cron: "0 8 * * *",
    });
  });

  it("a schedule the grammar cannot spell is shown, never offered to change", () => {
    const every15 = readAutomationSentence({
      ...DAILY_DIGEST,
      triggerConfig: { expression: "*/15 * * * *" },
    });
    expect(every15.when.schedule).toBeNull();
  });

  it("an incomplete schedule cannot be saved", () => {
    const base = {
      frequency: "weekly" as const,
      time: "09:00",
      days: [1],
      dayOfMonth: 1,
    };
    expect(scheduleIsValid(base)).toBe(true);
    expect(scheduleIsValid({ ...base, days: [] })).toBe(false);
    expect(scheduleIsValid({ ...base, time: "" })).toBe(false);
    expect(
      scheduleIsValid({ ...base, frequency: "monthly", dayOfMonth: 31 })
    ).toBe(false);
    expect(scheduleIsValid({ ...base, frequency: "hourly", time: "" })).toBe(
      true
    );
  });
});

describe("an automation with branches", () => {
  const read = readAutomationSentence(PR_MOVES);

  it("draws each case and its steps read-only, edits none of them, and holds every stored step", () => {
    expect(read.when.words).toBe("When a webhook arrives");
    expect(read.when.schedule).toBeNull();
    expect(read.then).toEqual([]);
    expect(read.partial).toBeNull();
    expect(
      read.outline.map((l) => [
        l.kind,
        l.depth,
        l.kind === "step" ? l.words : "label" in l ? l.label : null,
      ])
    ).toEqual([
      ["switch", 0, "What happened to it"],
      ["case", 0, "“opened:false”"],
      ["step", 1, "Record dev.pr_opened"],
      ["case", 0, "“closed:true”"],
      ["step", 1, "Record dev.pr_merged"],
    ]);
    expect(
      read.outline.every((l) => l.kind !== "step" || l.edit === null)
    ).toBe(true);
    expect(read.canRemoveSteps).toBe(false);
    // Every stored step is held, marked: none dropped.
    expect(read.actions.map((a) => a.nodeId).sort()).toEqual(
      ["pr-action", "pr-merged", "pr-opened"].sort()
    );
    expect(read.actions.every((a) => a.beyond)).toBe(true);
  });

  it("removing a step the sentence does not show is refused, not written", () => {
    expect(
      stepsSave(ID, PR_MOVES, withoutStep(read.actions, "pr-opened"))
    ).toMatchObject({
      ok: false,
      reason: "not_a_sentence_edit",
    });
  });

  it("a line beyond the sentence between two it shows keeps the shown steps editable", () => {
    const mixed: AutomationSentenceSource = {
      triggerType: "event",
      triggerConfig: {
        eventPattern: "entity.create.completed",
        filters: { profileSlug: "lead" },
      },
      flowDefinition: {
        nodes: [
          { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} },
          {
            id: "wait",
            type: "delay",
            position: { x: 0, y: 1 },
            data: { ms: 1000 },
          },
          {
            id: "n",
            type: "output",
            position: { x: 0, y: 2 },
            data: { outputType: "notification", config: { title: "New lead" } },
          },
        ],
        edges: [
          { id: "e1", source: "t", target: "wait" },
          { id: "e2", source: "wait", target: "n" },
        ],
      },
    };
    const r = readAutomationSentence(mixed);
    // The delay is drawn, read-only; the step after it is still the one edited.
    expect(r.partial).toBeNull();
    expect(
      r.outline.map((l) => (l.kind === "step" ? [l.nodeId, !!l.edit] : l.kind))
    ).toEqual([
      ["wait", false],
      ["n", true],
    ]);
    expect(r.then.map((l) => l.nodeId)).toEqual(["n"]);
    const save = stepsSave(
      ID,
      mixed,
      withField(r.actions, "n", "title", "A new lead")
    );
    expect(save.ok).toBe(true);
    if (!save.ok) return;
    const nodes = save.input.flowDefinition!.nodes;
    expect(nodes.find((n) => n.id === "wait")).toEqual(
      (mixed.flowDefinition as { nodes: unknown[] }).nodes[1]
    );
    expect(nodes.find((n) => n.id === "n")!.data.config).toEqual({
      title: "A new lead",
    });
  });
});

describe("the space an all-spaces automation saves to", () => {
  const SPACE = "33333333-3333-4333-8333-333333333333";
  const chosen: AutomationSentenceSource = {
    ...EMAIL_FILING,
    triggerConfig: { ...EMAIL_FILING.triggerConfig, saveWorkspaceId: SPACE },
  };

  it("sets it over the stored trigger, every other key kept", () => {
    expect(saveSpaceSave(ID, EMAIL_FILING, SPACE)).toEqual({
      ok: true,
      input: {
        id: ID,
        triggerConfig: {
          eventPattern: "email.received",
          audience: "me",
          saveWorkspaceId: SPACE,
        },
      },
    });
  });

  it("clears it by removing the key alone", () => {
    expect(saveSpaceSave(ID, chosen, null)).toEqual({
      ok: true,
      input: {
        id: ID,
        triggerConfig: { eventPattern: "email.received", audience: "me" },
      },
    });
  });

  it("sends nothing when the choice is the stored one", () => {
    const unchanged = { ok: false, reason: "unchanged" };
    expect(saveSpaceSave(ID, chosen, SPACE)).toEqual(unchanged);
    expect(saveSpaceSave(ID, EMAIL_FILING, null)).toEqual(unchanged);
  });

  it("survives a new schedule", () => {
    const source: AutomationSentenceSource = {
      ...DAILY_DIGEST,
      triggerConfig: { ...DAILY_DIGEST.triggerConfig, saveWorkspaceId: SPACE },
    };
    const save = scheduleSave(ID, source, {
      ...readAutomationSentence(source).when.schedule!,
      time: "10:00",
    });
    expect(save.ok && save.input.triggerConfig?.saveWorkspaceId).toBe(SPACE);
  });
});

/**
 * An automation read as a sentence, and the one update each in-place edit
 * sends (`sentence-model.ts`). Two automations: one the sentence shows whole
 * (a schedule and two steps in a line) and one with branches it cannot show
 * (the shape of "A pull request moves its change").
 */
import { describe, expect, it } from "vitest";
import { sentenceFit } from "@synap-core/types/automations";
import {
  readAutomationSentence,
  scheduleIsValid,
  scheduleSave,
  stepsSave,
  withField,
  withoutStep,
  type AutomationSentenceSource,
} from "./sentence-model";

const ID = "22222222-2222-4222-8222-222222222222";

export const DAILY_DIGEST: AutomationSentenceSource = {
  triggerType: "cron",
  triggerConfig: {
    expression: "0 9 * * 1-5",
    cron: "0 9 * * 1-5",
    timezone: "Europe/Paris",
  },
  flowDefinition: {
    nodes: [
      { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
      {
        id: "action-1",
        type: "output",
        position: { x: 0, y: 150 },
        data: {
          label: "notification",
          outputType: "notification",
          config: {
            title: "Your morning digest",
            message: "What moved since yesterday, and what needs you today.",
          },
        },
      },
      {
        id: "action-2",
        type: "output",
        position: { x: 0, y: 300 },
        data: {
          label: "entity_create",
          outputType: "entity_create",
          config: { profileSlug: "report", title: "Morning digest" },
        },
      },
    ],
    edges: [
      { id: "e1", source: "trigger", target: "action-1" },
      { id: "e2", source: "action-1", target: "action-2" },
    ],
  },
};

export const PR_MOVES: AutomationSentenceSource = {
  triggerType: "webhook",
  triggerConfig: { webhookSource: { name: "GitHub changes" } },
  flowDefinition: {
    nodes: [
      {
        id: "t",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: { label: "GitHub calls in" },
      },
      {
        id: "pr-action",
        type: "switch",
        position: { x: 0, y: 120 },
        data: {
          label: "What happened to it",
          cases: [{ value: "opened:false" }, { value: "closed:true" }],
        },
      },
      {
        id: "pr-opened",
        type: "output",
        position: { x: -100, y: 240 },
        data: {
          label: "Record dev.pr_opened",
          outputType: "observation",
          config: { type: "dev.pr_opened" },
        },
      },
      {
        id: "pr-merged",
        type: "output",
        position: { x: 100, y: 240 },
        data: {
          label: "Record dev.pr_merged",
          outputType: "observation",
          config: { type: "dev.pr_merged" },
        },
      },
    ],
    edges: [
      { id: "e0", source: "t", target: "pr-action" },
      {
        id: "e1",
        source: "pr-action",
        target: "pr-opened",
        sourceHandle: "opened:false",
      },
      {
        id: "e2",
        source: "pr-action",
        target: "pr-merged",
        sourceHandle: "closed:true",
      },
    ],
  },
};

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
    const fields = read.then[0]!.fields;
    expect(fields.map((f) => f.key)).toEqual(["title", "message"]);
    expect(
      fields.every((f) => f.label.length > 0 && !f.label.includes("_"))
    ).toBe(true);
    // A long value is a text area.
    expect(fields.find((f) => f.key === "message")?.multiline).toBe(false);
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

describe("an automation with branches the sentence cannot show", () => {
  const read = readAutomationSentence(PR_MOVES);

  it("shows the part that fits and says it has branches, never claims a step", () => {
    expect(read.when.words).toBe("When a webhook arrives");
    expect(read.when.schedule).toBeNull();
    expect(read.then).toEqual([]);
    expect(read.partial).toBe("branches");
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
    expect(r.partial).toBe("steps");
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

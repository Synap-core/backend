/**
 * An automation with branches never loses them on save (wave lead's
 * conditions 1 and 2, 18 Dec 2026). Driven from the founder's stored steps of
 * "A pull request moves its change" (`step-panel/pr-moves-its-change.fixture.ts`,
 * 20 nodes as stored on 14 Dec 2026), linked by their switch cases and
 * conditions' arms, plus one plain step after "Mark red" so the sentence has
 * one line it shows.
 *
 * Every save the Overview can make is driven through the real reader and the
 * real writer (`readAutomationSentence` → `withField` / `withoutStep` →
 * `stepsSave` / `scheduleSave` / `eventSave`), never a hand-built flow:
 *   - the steps the sentence does not show come back byte-identical, edges too;
 *   - an edit round-trips: sentence → flow → sentence shows the change, and
 *     nothing else moved;
 *   - an edit the sentence cannot make without touching a branch is refused,
 *     never written;
 *   - a When change sends no steps at all.
 */
import { describe, expect, it } from "vitest";
import { PR_MOVES_ITS_CHANGE_FLOW } from "../step-panel/pr-moves-its-change.fixture";
import {
  eventOptionKey,
  eventSave,
  eventTrigger,
  readAutomationSentence,
  scheduleSave,
  stepsSave,
  withField,
  withoutStep,
  type AutomationSentenceSource,
} from "./sentence-model";

const ID = "22222222-2222-4222-8222-222222222222";

/** The founder's nodes, placed, linked as the switch cases and arms read. */
const EDGES: [string, string, string?][] = [
  ["t", "route"],
  ["route", "into-default", "pull_request"],
  ["route", "wr-action", "workflow_run"],
  ["into-default", "pr-action", "yes"],
  ["pr-action", "upsert", "opened"],
  ["pr-action", "is-draft", "converted_to_draft"],
  ["pr-action", "is-merged", "closed"],
  ["is-merged", "when-merged", "yes"],
  ["is-merged", "is-closed", "no"],
  ["is-closed", "when-closed", "yes"],
  ["is-draft", "when-draft", "yes"],
  ["upsert", "move"],
  ["when-draft", "move"],
  ["when-closed", "move"],
  ["when-merged", "move"],
  ["wr-action", "wr-event", "completed"],
  ["wr-event", "gate-workflow", "pull_request"],
  ["gate-workflow", "find", "CI"],
  ["find", "open-change"],
  ["open-change", "verdict"],
  ["verdict", "mark-ready", "success"],
  ["verdict", "mark-red", "failure"],
  ["mark-red", "tell"],
];

const PR_MOVES: AutomationSentenceSource = {
  triggerType: "webhook",
  triggerConfig: { webhookSource: { name: "GitHub changes" } },
  flowDefinition: {
    nodes: [
      ...PR_MOVES_ITS_CHANGE_FLOW.nodes.map((n, i) => ({
        ...n,
        position: { x: 0, y: i * 120 },
      })),
      {
        id: "tell",
        type: "output",
        position: { x: 0, y: 2400 },
        data: {
          label: "notification",
          outputType: "notification",
          config: { title: "CI went red on a change" },
        },
      },
    ],
    edges: EDGES.map(([source, target, handle], i) => ({
      id: `e${i}`,
      source,
      target,
      ...(handle ? { sourceHandle: handle } : {}),
    })),
  },
};

type Flow = {
  nodes: { id: string; data: Record<string, unknown> }[];
  edges: unknown[];
};
const stored = PR_MOVES.flowDefinition as Flow;
const json = (v: unknown) => JSON.stringify(v);

describe("A pull request moves its change: the sentence never loses a branch", () => {
  const read = readAutomationSentence(PR_MOVES);

  it("shows only its one plain line, says it has branches, and holds every stored step", () => {
    expect(read.partial).toBe("branches");
    expect(read.then.map((l) => l.nodeId)).toEqual(["tell"]);
    expect(read.canRemoveSteps).toBe(false);
    expect(read.actions).toHaveLength(stored.nodes.length - 1);
    expect(read.actions.filter((a) => a.beyond)).toHaveLength(
      stored.nodes.length - 2
    );
  });

  it("an edit round-trips through the one Then writer: sentence → flow → sentence, every other step and edge byte-identical", () => {
    const save = stepsSave(
      ID,
      PR_MOVES,
      withField(read.actions, "tell", "title", "CI went red: look at it")
    );
    expect(save.ok).toBe(true);
    if (!save.ok) return;
    expect(Object.keys(save.input).sort()).toEqual(["flowDefinition", "id"]);
    const flow = save.input.flowDefinition as unknown as Flow;
    // Every step but the edited one, and every edge, as stored, byte for byte.
    expect(json(flow.edges)).toBe(json(stored.edges));
    expect(flow.nodes.map((n) => n.id)).toEqual(stored.nodes.map((n) => n.id));
    for (const node of stored.nodes) {
      if (node.id === "tell") continue;
      expect(json(flow.nodes.find((n) => n.id === node.id))).toBe(json(node));
    }
    // Read back: the change shows, the rest reads as before.
    const again = readAutomationSentence({ ...PR_MOVES, flowDefinition: flow });
    expect(again.then[0]!.fields).toEqual([
      expect.objectContaining({
        key: "title",
        value: "CI went red: look at it",
      }),
    ]);
    expect(again.partial).toBe("branches");
    expect(json(again.actions.filter((a) => a.beyond))).toBe(
      json(read.actions.filter((a) => a.beyond))
    );
  });

  it("saving the sentence as read writes nothing", () => {
    expect(stepsSave(ID, PR_MOVES, read.actions)).toEqual({
      ok: false,
      reason: "unchanged",
    });
  });

  it("removing a step from a flow that is not one line is refused, never written, the shown step included", () => {
    for (const nodeId of ["tell", "move", "mark-ready"]) {
      expect(
        stepsSave(ID, PR_MOVES, withoutStep(read.actions, nodeId))
      ).toMatchObject({
        ok: false,
        reason: "not_a_sentence_edit",
      });
    }
  });

  it("a step beyond the sentence is never editable from it: withField leaves it, and a forged config is refused", () => {
    expect(withField(read.actions, "move", "title", "x")).toEqual(read.actions);
    const forged = read.actions.map((a) =>
      a.nodeId === "move" ? { ...a, config: { title: "x" } } : a
    );
    expect(stepsSave(ID, PR_MOVES, forged)).toMatchObject({
      ok: false,
      reason: "not_a_sentence_edit",
    });
  });

  it("a When change sends the trigger alone, never the steps", () => {
    const daily = {
      ...PR_MOVES,
      triggerType: "cron",
      triggerConfig: { expression: "0 9 * * *" },
    };
    const when = scheduleSave(ID, daily, {
      frequency: "daily",
      time: "10:00",
      days: [1],
      dayOfMonth: 1,
    });
    expect(when.ok && Object.keys(when.input).sort()).toEqual([
      "id",
      "triggerConfig",
      "triggerType",
    ]);
  });
});

describe("eventSave: another event as the When", () => {
  const LEAD_CREATED: AutomationSentenceSource = {
    triggerType: "event",
    triggerConfig: {
      eventPattern: "entity.create.completed",
      filters: { profileSlug: "lead", status: "new" },
    },
    flowDefinition: { nodes: [], edges: [] },
  };

  it("reads the stored event as the catalog option it is", () => {
    expect(readAutomationSentence(LEAD_CREATED).when.event).toEqual({
      pattern: "entity.create.completed",
      profileSlug: "lead",
    });
  });

  it("the same option changes nothing", () => {
    expect(
      eventSave(ID, LEAD_CREATED, {
        pattern: "entity.create.completed",
        label: "A lead is created",
        profileSlug: "lead",
      })
    ).toEqual({ ok: false, reason: "unchanged" });
  });

  it("another option is written through the rule grammar, the old event's conditions not carried over", () => {
    const save = eventSave(ID, LEAD_CREATED, {
      pattern: "entity.update.completed",
      label: "A company is updated",
      profileSlug: "company",
    });
    expect(save).toEqual({
      ok: true,
      input: {
        id: ID,
        triggerType: "event",
        triggerConfig: {
          eventPattern: "entity.update.completed",
          filters: { profileSlug: "company" },
        },
      },
    });
  });

  it("an event the grammar cannot spell back is never offered, nor saved", () => {
    expect(eventTrigger({ pattern: "dev.commit" })).toBeNull();
    expect(
      eventSave(ID, LEAD_CREATED, {
        pattern: "dev.commit",
        label: "A commit is recorded",
      })
    ).toMatchObject({ ok: false, reason: "not_a_sentence_edit" });
    expect(
      readAutomationSentence({
        ...LEAD_CREATED,
        triggerConfig: { eventPattern: "dev.commit" },
      }).when.event
    ).toBeNull();
  });

  it("one key per option: the same event for two kinds are two options", () => {
    expect(
      eventOptionKey({
        pattern: "entity.create.completed",
        profileSlug: "lead",
      })
    ).not.toBe(
      eventOptionKey({
        pattern: "entity.create.completed",
        profileSlug: "deal",
      })
    );
  });
});

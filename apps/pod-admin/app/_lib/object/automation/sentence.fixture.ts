/**
 * Automations as `automations.get` returns them, for the sentence's tests and
 * screenshots: one the sentence shows whole (a weekday schedule and two steps
 * in a line), one with a switch (the shape of "A pull request moves its
 * change", task 18f3ca83), and two as the founder's pod stored them on
 * 19 Dec 2026: a schedule that starts ONE process (cd806df5) and nested
 * conditions with no "otherwise" (1b287593).
 */
import type { AutomationSentenceSource } from "./sentence-model";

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

/** The process cd806df5 starts, and its name as the pod reads it. */
export const COLLECTER_PLAYBOOK_ID = "b3ff3def-c926-4a82-8bd2-f02b38d1993e";
export const COLLECTER_PLAYBOOK_NAME = "Collecter les soirées de Bordeaux";

/** "On schedule (30 16 * * * Europe/Paris), run …" (cd806df5), as stored. */
export const COLLECTER_SOIREES: AutomationSentenceSource = {
  triggerType: "cron",
  triggerConfig: {
    expression: "30 16 * * *",
    timezone: "Europe/Paris",
  },
  flowDefinition: {
    nodes: [
      { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
      {
        id: "run",
        type: "playbook_run",
        position: { x: 0, y: 150 },
        data: {
          label: "Run process",
          playbookId: COLLECTER_PLAYBOOK_ID,
          paramsMapping: {},
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger", target: "run" }],
  },
};

/** "A merged pull request settles its change" (1b287593), as stored. */
export const MERGED_PR_SETTLES: AutomationSentenceSource = {
  triggerType: "event",
  triggerConfig: { eventPattern: "dev.pr_merged" },
  description:
    "A dev.pr_merged fact into the default branch moves the pull request's change to Merged when GitHub's own event did not.",
  flowDefinition: {
    edges: [
      { id: "t--into-default", source: "t", target: "into-default" },
      {
        id: "into-default--find",
        source: "into-default",
        target: "find",
        sourceHandle: "yes",
      },
      { id: "find--has-change", source: "find", target: "has-change" },
      {
        id: "has-change--not-merged",
        source: "has-change",
        target: "not-merged",
        sourceHandle: "yes",
      },
      {
        id: "not-merged--settle",
        source: "not-merged",
        target: "settle",
        sourceHandle: "yes",
      },
    ],
    nodes: [
      {
        id: "t",
        data: {
          label: "A pull request merged",
          config: { eventPattern: "dev.pr_merged" },
          triggerType: "event",
        },
        type: "trigger",
        position: { x: 0, y: 0 },
      },
      {
        id: "into-default",
        data: {
          label: "It merged into the default branch",
          expression: 'trigger.payload.data.intoDefault == "true"',
        },
        type: "condition",
        position: { x: 0, y: 120 },
      },
      {
        id: "find",
        data: {
          label: "Its change",
          limit: 1,
          filter:
            '{"prRef": "{{trigger.payload.data.repo}}#{{trigger.payload.data.number}}"}',
          profileSlug: "change",
        },
        type: "query",
        position: { x: 0, y: 240 },
      },
      {
        id: "has-change",
        data: {
          label: "It has a change",
          expression: "steps.find.output.count >= 1",
        },
        type: "condition",
        position: { x: 0, y: 360 },
      },
      {
        id: "not-merged",
        data: {
          label: "Its change is not Merged yet",
          expression:
            'steps.find.output.entities[0].properties.changeStatus != "merged"',
        },
        type: "condition",
        position: { x: 0, y: 480 },
      },
      {
        id: "settle",
        data: {
          label: "The change is Merged",
          config: {
            entityId: "{{steps.find.output.entities[0].id}}",
            properties: { changeStatus: "merged" },
          },
          outputType: "entity_update",
        },
        type: "output",
        position: { x: 0, y: 600 },
      },
    ],
  },
};

/** Covers all spaces and starts on something that belongs to none. */
export const EMAIL_FILING: AutomationSentenceSource = {
  workspaceId: null,
  triggerType: "event",
  triggerConfig: { eventPattern: "email.received", audience: "me" },
  flowDefinition: {
    nodes: [
      { id: "trigger", type: "trigger", position: { x: 0, y: 0 }, data: {} },
      {
        id: "file",
        type: "output",
        position: { x: 0, y: 150 },
        data: {
          label: "entity_create",
          outputType: "entity_create",
          config: { profileSlug: "note", title: "Filed email" },
        },
      },
    ],
    edges: [{ id: "e1", source: "trigger", target: "file" }],
  },
};

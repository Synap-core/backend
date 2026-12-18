/**
 * Two automations as `automations.get` returns them, for the sentence's tests
 * and screenshots: one the sentence shows whole (a weekday schedule and two
 * steps in a line), and one with branches it cannot show (the shape of "A pull
 * request moves its change", task 18f3ca83).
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

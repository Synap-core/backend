/**
 * Cancel stops only the session's WORK queues (`SESSION_WORK_QUEUES`). The agent
 * turn queue comes from `agent-turn-queue.ts`, a module with no imports, not
 * from the worker (which loads the whole turn runtime). If the worker's queue
 * name ever changes, cancel would silently stop no agent turn: this pins the
 * two spellings together.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SESSION_WORK_QUEUES } from "../cancel-session.js";

const workerSource = readFileSync(
  new URL(
    "../../../../../jobs/src/workers/a2ai-response-trigger.ts",
    import.meta.url
  ),
  "utf8"
);

describe("SESSION_WORK_QUEUES", () => {
  it("names the agent-turn queue exactly as its worker declares it", () => {
    const declared = /export const A2AI_TRIGGER_QUEUE = "([^"]+)"/.exec(
      workerSource
    )?.[1];
    expect(declared).toBeTruthy();
    expect(SESSION_WORK_QUEUES).toContain(declared);
  });
});

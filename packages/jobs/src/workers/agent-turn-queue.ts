/**
 * The agent-turn queue's name, alone in a module with no imports, so code that
 * must find queued turns without starting one (a cancelled session stops its
 * own) can name it without loading the turn runtime. It equals
 * `A2AI_TRIGGER_QUEUE` in `a2ai-response-trigger.ts`, which
 * `session-work-queues.test.ts` (api) checks. Enqueue a turn only through the
 * api's `triggerAutoRespond`.
 */
export const AGENT_TURN_QUEUE = "a2ai-response-trigger";

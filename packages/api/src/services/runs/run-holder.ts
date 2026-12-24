/**
 * Who holds a run, as the doors that RESUME it read it (finding dd19a067).
 *
 * A run its agent holds (`holder.kind = 'agent'`, `starterHolder` for an
 * agent that started the session on a playbook, or a hand-off) is that
 * agent's work, whatever the playbook's `executor` says: a resume (a person's
 * answer, a free message, a hold that wakes, a step's child run ending, a
 * Continue) reaches that agent by its own reach, and never starts a Synap AI
 * turn under another name. A turn nobody asked for there breaks, and its
 * failure ends the agent's run.
 */
import type { RunHolder } from "@synap-core/types/units";
import type { RunOn } from "@synap-core/types/agents";

/** The run's `holder` when one is recorded; `null` = an older run with none. */
function holderOf(holder: unknown): Partial<RunHolder> | null {
  return holder && typeof holder === "object" && "kind" in holder
    ? (holder as Partial<RunHolder>)
    : null;
}

/** The agent that holds the run, or `null` (Synap AI, a person, nobody, an unread row). */
export function agentHolderOf(holder: unknown): string | null {
  const h = holderOf(holder);
  return h?.kind === "agent" && typeof h.id === "string" && h.id !== ""
    ? h.id
    : null;
}

/**
 * WHO WORKS THE RUN NOW, for a door that tells or wakes it:
 *   `synap_ai`  a Synap AI turn is owed;
 *   `agent`     that agent, by its own reach;
 *   `none`      nobody to wake: the room line is all it gets.
 *
 * The HOLDER wins: every hand-off rewrites `holder` and never `runOn`
 * (`requeueRunForHandOff`, `run-blocked-ask.ts` to another agent or to
 * Synap AI), so `runOn` is only what the run was STARTED with. A holder of
 * kind `synap_ai` → Synap AI; `agent` with an id → that agent; any other
 * holder (an agent not named yet, a person, the pod's own process, nobody)
 * → none. Only a run with NO holder recorded (an older row) falls back to
 * `runOn.agentUserId`, then to Synap AI when its executor is `is-agent`.
 * A positive allowlist: a Synap AI turn starts only on those two rungs.
 */
export type RunWorker =
  | { kind: "synap_ai" }
  | { kind: "agent"; agentUserId: string }
  | { kind: "none" };

export function runWorkerOf(run: {
  holder: unknown;
  runOn?: unknown;
  executor?: string | null;
}): RunWorker {
  const h = holderOf(run.holder);
  if (h) {
    if (h.kind === "synap_ai") return { kind: "synap_ai" };
    const agent = agentHolderOf(h);
    return agent ? { kind: "agent", agentUserId: agent } : { kind: "none" };
  }
  const started = (run.runOn as RunOn | null | undefined)?.agentUserId;
  if (typeof started === "string" && started !== "") {
    return { kind: "agent", agentUserId: started };
  }
  return run.executor === "is-agent" ? { kind: "synap_ai" } : { kind: "none" };
}

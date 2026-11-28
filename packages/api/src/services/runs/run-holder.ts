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

/** The agent that holds the run, or `null` (Synap AI, a person, nobody, an unread row). */
export function agentHolderOf(holder: unknown): string | null {
  if (!holder || typeof holder !== "object") return null;
  const h = holder as Partial<RunHolder>;
  return h.kind === "agent" && typeof h.id === "string" && h.id !== ""
    ? h.id
    : null;
}

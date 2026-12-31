/**
 * Know-how › Personalities, who wears each one (founder, 28 Dec 2026,
 * decision c4e710b9): per personality, only the agents that wear it, as its
 * default or as one they can also be. PURE: the page reads
 * `personalities.usedBy` per personality and the agent list once; this
 * shapes each row.
 */

import type { Hold } from "../../../_lib/knowhow/agent-personality-writes";

/** The `personalities.usedBy` agent fields the page reads. */
export interface PersonalityHolder {
  agentUserId: string;
  name: string | null;
  synapAi?: boolean;
  isDefault: boolean;
}

/** An agent as the page knows it from the agent list. */
export interface KnownAgent {
  id: string;
  name: string;
  synapAi: boolean;
  /** The reader's own: they may change what it wears. */
  mine: boolean;
  /**
   * What tells it from a namesake, as the Agents page says it: its computer,
   * else its program, else whose it is. Null when none is known.
   */
  detail: string | null;
}

/** An agent that wears the personality. */
export interface Wearer extends KnownAgent {
  hold: Exclude<Hold, "none">;
  /** Its name, with its detail when another agent beside it has the same name. */
  label: string;
}

const nameKey = (name: string) => name.trim().toLocaleLowerCase();

/**
 * Name each agent; where two in the same list share a name, each says its
 * detail too ("Codex · Studio", "Codex · Laptop").
 */
export function labelled<A extends { name: string; detail: string | null }>(
  agents: readonly A[]
): Array<A & { label: string }> {
  const count = new Map<string, number>();
  for (const a of agents)
    count.set(nameKey(a.name), (count.get(nameKey(a.name)) ?? 0) + 1);
  return agents.map((a) => ({
    ...a,
    label:
      (count.get(nameKey(a.name)) ?? 0) > 1 && a.detail
        ? `${a.name} · ${a.detail}`
        : a.name,
  }));
}

type Ordered = { mine: boolean; synapAi: boolean; label: string };

/** The reader's own first (their Synap AI leading), then the others', by name. */
export function readerFirst(a: Ordered, b: Ordered): number {
  const rank = (x: Ordered) => (x.mine ? (x.synapAi ? 0 : 1) : 2);
  return rank(a) - rank(b) || a.label.localeCompare(b.label);
}

/** How one agent holds the personality now. */
export function holdOf(
  holders: readonly PersonalityHolder[],
  agentUserId: string
): Hold {
  const held = holders.find((h) => h.agentUserId === agentUserId);
  if (!held) return "none";
  return held.isDefault ? "default" : "also";
}

/**
 * Who wears one personality: the agents whose default it is, and the ones
 * that can also be it. Only agents that wear it; an agent the list does not
 * name keeps the name `usedBy` gives, read-only. `null` while its holders
 * are unread (loading, failed): unknown, never drawn as "no agent".
 */
export function whoWears(
  holders: readonly PersonalityHolder[] | undefined,
  agents: ReadonlyMap<string, KnownAgent>,
  unnamed: string
): { defaults: Wearer[]; also: Wearer[] } | null {
  if (!holders) return null;
  const wearers = labelled(
    holders.map((h) => {
      const known = agents.get(h.agentUserId);
      return {
        id: h.agentUserId,
        name: known?.name ?? (h.name?.trim() || unnamed),
        synapAi: known?.synapAi ?? h.synapAi === true,
        mine: known?.mine ?? false,
        detail: known?.detail ?? null,
        hold: h.isDefault ? ("default" as const) : ("also" as const),
      };
    })
  ).sort(readerFirst);
  return {
    defaults: wearers.filter((w) => w.hold === "default"),
    also: wearers.filter((w) => w.hold === "also"),
  };
}

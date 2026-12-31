/**
 * What a name in a skill's or rule's `agentTypes` means, and what to say of
 * one that matches nobody. The column takes any text (an agent's type is the
 * person's to choose), so a name nobody has is WARNED about, never refused.
 */
import { db, inArray } from "@synap/database";
import { ChannelAgentType, users } from "@synap/database/schema";
import { resolveHarness } from "@synap-core/types/agents";
import { CODING_AGENT_READER } from "./turn-tiers.js";

/**
 * The type a pod-run agent ANSWERS as, which is the one `agentTypes` is read
 * against: a person's Synap AI is stored `orchestrator` and the IS answers it
 * as `meta` (`OrchestratorAgent`).
 */
export const ANSWERS_AS: Readonly<Record<string, string>> = {
  orchestrator: "meta",
};

const BUILT_IN: ReadonlySet<string> = new Set([
  CODING_AGENT_READER,
  ...Object.values(ChannelAgentType),
]);

/** Says which names reach no agent today; null when each one is known. */
export async function agentTypesWarning(
  types: readonly string[] | null | undefined
): Promise<string | null> {
  if (!types?.length) return null;
  const stored = types.filter((t) => t in ANSWERS_AS);
  const maybe = types.filter((t) => !BUILT_IN.has(t) && !resolveHarness(t));
  const held = maybe.length
    ? await db
        .select({ agentType: users.agentType })
        .from(users)
        .where(inArray(users.agentType, maybe))
        .limit(500)
    : [];
  const onPod = new Set(held.map((r) => r.agentType));
  const unknown = maybe.filter((t) => !onPod.has(t));
  const said = [
    ...(unknown.length
      ? [
          `No agent on this pod has the type ${unknown.map((t) => `'${t}'`).join(", ")}: until one does, it reaches nobody. For every agent that connects and writes code, use '${CODING_AGENT_READER}'.`,
        ]
      : []),
    ...stored.map(
      (t) => `'${t}' answers as '${ANSWERS_AS[t]}': name that type instead.`
    ),
  ];
  return said.length ? said.join(" ") : null;
}

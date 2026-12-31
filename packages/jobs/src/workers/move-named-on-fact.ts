/**
 * Would one of the person's automations move records on this fact?
 *
 * An unverified fact (`asserted`) moves nothing (`steps/move-named.ts`), so
 * the person is asked once to accept it (`propose-asserted-pr.ts`). That
 * question is filed only when something WOULD have acted: here, an active
 * event automation of theirs whose trigger takes the fact's type and whose
 * flow has a `move_named` step whose text, filled from the fact, names at
 * least one id (security review 24 Dec, finding 56960c4a), or any other step an
 * unverified run holds (`node-effects.ts`, decision bc17d17f). A merged PR
 * whose body names nothing asks nothing for a `move_named` step.
 *
 * Read-only. The automation's own guard is not run: a question it would have
 * refused costs the person one tap, never a move.
 */
import { and, automations, db, eq } from "@synap/database";
import { parseKeyedIdLines } from "@synap-core/types/automations";
import { matchPattern } from "./automation-trigger-matcher.js";
import { resolveTemplate } from "./template-resolve.js";
import { heldOnUnverifiedRun } from "./node-effects.js";
import type { StepContext } from "./automation-executor-types.js";

interface FlowNode {
  type?: string;
  data?: { outputType?: unknown; config?: Record<string, unknown> };
}

/** The names of the person's automations that would move records on it. */
export async function automationsMovingOnFact(input: {
  userId: string;
  eventType: string;
  data: Record<string, unknown>;
}): Promise<string[]> {
  const rows = await db
    .select({
      name: automations.name,
      triggerConfig: automations.triggerConfig,
      flowDefinition: automations.flowDefinition,
      state: automations.state,
    })
    .from(automations)
    .where(
      and(
        eq(automations.createdBy, input.userId),
        eq(automations.status, "active"),
        eq(automations.triggerType, "event")
      )
    );
  const names: string[] = [];
  for (const row of rows) {
    const pattern = (row.triggerConfig as { eventPattern?: string } | null)
      ?.eventPattern;
    if (!matchPattern(input.eventType, pattern)) continue;
    const nodes =
      (row.flowDefinition as { nodes?: FlowNode[] } | null)?.nodes ?? [];
    const ctx = {
      trigger: { payload: { data: input.data }, subject: null },
      steps: {},
      automation: { state: row.state },
    } as unknown as StepContext;
    const namesIds = nodes.some((node) => {
      const config = node.data?.config;
      // Any other step an unverified run holds (`node-effects.ts`) is one the
      // fact would have set off: ask once for it too.
      if (node.data?.outputType !== "move_named")
        return heldOnUnverifiedRun(node.type, node.data?.outputType);
      if (!config) return false;
      const { text, lineKey } = config;
      if (typeof text !== "string" || typeof lineKey !== "string") return false;
      return parseKeyedIdLines(resolveTemplate(text, ctx), lineKey).length > 0;
    });
    if (namesIds) names.push(row.name);
  }
  return names;
}

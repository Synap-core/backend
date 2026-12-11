/**
 * What a plan's `create_playbook` (and `create_automation`) part shows its
 * reviewer beyond its name.
 *
 * The op carries the whole playbook definition (`planPlaybookDefinition`),
 * and approving it makes the playbook active: each activator then compiles
 * into a live rule (`playbook-activators.ts`), a runner and tools decide who
 * runs it with what. A card that drew only the name and the kind let a person
 * approve "Morning digest" without seeing that it starts every weekday at 7,
 * handed to an agent. So the card carries what starts it, who runs it and
 * with what, and says when it runs on no subject.
 */

import { playbookActivatorSentence } from "@synap-core/types/automations";
import type {
  CompositeProposalOperation,
  ReviewPlaybookActivator,
} from "@synap-core/types/proposals";
import { playbookActivatorSchema } from "../../schemas/playbook-process.js";

type PlaybookOp = Extract<
  CompositeProposalOperation,
  { op: "create_playbook" }
>;

/** The declared activators: the op's own, then its `subjectProfile`'s. */
function declaredActivators(op: PlaybookOp): unknown[] {
  const top = (op as { activators?: unknown }).activators;
  const folded = op.subjectProfile?.activators;
  return [
    ...(Array.isArray(top) ? top : []),
    ...(Array.isArray(folded) ? folded : []),
  ];
}

function reviewActivator(
  raw: unknown,
  op: PlaybookOp,
  profileSlug: string
): ReviewPlaybookActivator {
  const parsed = playbookActivatorSchema.safeParse(raw);
  if (!parsed.success) {
    const on = (raw as { on?: unknown } | null)?.on;
    return {
      on: typeof on === "string" ? on : "unknown",
      problem: parsed.error.issues[0]?.message ?? "not a valid activator",
    };
  }
  const a = parsed.data;
  return {
    on: a.on,
    mode: a.mode,
    ...(a.cron ? { cron: a.cron } : {}),
    ...(a.timezone ? { timezone: a.timezone } : {}),
    ...(a.status !== undefined ? { status: a.status } : {}),
    ...(a.size ? { size: a.size } : {}),
    ...(a.handToAgentId ? { handToAgentId: a.handToAgentId } : {}),
    ...(a.playbook ? { playbook: a.playbook } : {}),
    // A clock compiles to the same rule whatever the subject; the event
    // starts need the kind's lifecycle (a read), so they show their facts.
    ...(a.on === "schedule" && a.cron
      ? {
          sentence: playbookActivatorSentence({
            playbookId: op.ref,
            profileSlug,
            mode: a.mode,
            ...(a.handToAgentId ? { handToAgentId: a.handToAgentId } : {}),
            on: "schedule",
            cron: a.cron,
            ...(a.timezone ? { timezone: a.timezone } : {}),
          }),
        }
      : {}),
  };
}

/** The part's fields beyond name, goal, kind and status; each omitted when absent. */
export function reviewPlaybookExtras(
  op: PlaybookOp,
  profileSlug: string
): {
  noSubject?: true;
  activators?: ReviewPlaybookActivator[];
  runner?: unknown;
  tools?: string[];
  stageCount?: number;
} {
  const activators = declaredActivators(op).map((a) =>
    reviewActivator(a, op, profileSlug)
  );
  const def = op as {
    runner?: unknown;
    tools?: unknown;
    stages?: unknown;
  };
  const tools = Array.isArray(def.tools)
    ? def.tools.filter((t): t is string => typeof t === "string")
    : [];
  const stageCount = Array.isArray(def.stages) ? def.stages.length : 0;
  return {
    ...(profileSlug ? {} : { noSubject: true as const }),
    ...(activators.length > 0 ? { activators } : {}),
    ...(def.runner !== undefined && def.runner !== null
      ? { runner: def.runner }
      : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(stageCount > 0 ? { stageCount } : {}),
  };
}

/**
 * An automation part's "Gets data / Stores in Synap / Reacts & sends"
 * contract, as its op declares it: the reviewer reads what it will touch.
 */
export function reviewDataContract(
  metadata: Record<string, unknown> | undefined
): { dataContract?: Record<string, unknown> } {
  const contract = metadata?.dataContract;
  return contract && typeof contract === "object" && !Array.isArray(contract)
    ? { dataContract: contract as Record<string, unknown> }
    : {};
}

/**
 * What starts a template's playbook, when a template update changes it and a
 * person changed it, or paused or deleted the automation behind it. Theirs wins: the
 * update keeps it and offers the template's with an unticked box.
 *
 * Kept as ONE field of the playbook (`subjectProfile`), not rule by rule: a
 * schedule's identity is its hour, so the template's new hour is another rule,
 * and writing it would stop theirs and start the template's beside it. A
 * playbook that keeps its declaration compiles nothing new, on any later pass.
 */
import { createHash } from "node:crypto";
import { db, eq, templateItemKey, workspaces } from "@synap/database";

import {
  activatorKey,
  readPlaybookProcess,
} from "../../schemas/playbook-process.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import {
  ruleRunsAsCompiled,
  templateRuleHash,
} from "../rules/template-rules.js";
import {
  ACTIVATOR_MEMORY_KEY,
  activatorSeedTemplate,
  rulesOfSeedTemplate,
} from "./playbook-activators.js";
import {
  planPlaybookReconcile,
  readMarketSource,
  type PlaybookReconcilePlan,
} from "./playbook-market-source.js";

/** What starts it, as one value: two that match compile to the same rules. */
function startsPrint(subjectProfile: unknown): string {
  const p = readPlaybookProcess(subjectProfile);
  return createHash("sha256")
    .update(stableStringify([p.profileSlug, p.statusProperty, p.activators]))
    .digest("hex")
    .slice(0, 16);
}

/** Did a person change, pause or delete what starts this playbook? */
async function startsAreTheirs(row: Record<string, unknown>): Promise<boolean> {
  const process = readPlaybookProcess(row.subjectProfile);
  if (process.activatorsInvalid || process.activators.length === 0)
    return false;
  const memory = (
    (row.metadata as Record<string, unknown> | null)?.[ACTIVATOR_MEMORY_KEY] as
      | { rules?: Record<string, { ruleId?: string; retired?: true }> }
      | undefined
  )?.rules;
  const rules = await rulesOfSeedTemplate(
    activatorSeedTemplate(row.id as string)
  );
  for (const a of process.activators) {
    if (a.on === "manual") continue;
    const key = activatorKey(a);
    const known = memory?.[key];
    const rule =
      rules.find((r) => r.id === known?.ruleId) ??
      rules.find((r) => r.meta.seed?.key === key);
    if (!rule) {
      // It had a rule, and it is gone: they deleted it.
      if (known) return true;
      continue;
    }
    if (rule.meta.draft) {
      // Paused by them, not by a pass, and not born paused.
      if (!known?.retired && !a.startsPaused) return true;
      continue;
    }
    if (templateRuleHash(rule.meta) !== rule.meta.seed?.hash) return true;
    if (!(await ruleRunsAsCompiled(rule.id, rule.meta))) return true;
  }
  return false;
}

export type InstalledPlaybookPlan = PlaybookReconcilePlan & {
  /** Theirs is kept: the box that takes the template's, under its key. */
  asks?: { key: string; label: string; answer: string };
  /** The person took the template's: theirs is replaced. */
  takesTriggers?: true;
};

/** The ONE plan of an installed playbook: the preview, the boxes, the writes. */
export async function planInstalledPlaybook(
  args: Omit<
    Parameters<typeof planPlaybookReconcile>[0],
    "keepTriggers" | "takeTriggers"
  >
): Promise<InstalledPlaybookPlan> {
  const plan = planPlaybookReconcile(args);
  // Edited in the playbook itself: the merge keeps it, and the template's is
  // offered when it changed too.
  const edited = plan.ownerOwned.includes("subjectProfile");
  const taken = edited
    ? planPlaybookReconcile({ ...args, takeTriggers: true })
    : plan;
  if (!("subjectProfile" in taken.patch)) return plan;
  const answer = startsPrint(taken.patch.subjectProfile);
  if (answer === startsPrint(args.row.subjectProfile)) return plan;
  if (edited) {
    const before = readMarketSource(
      args.row.metadata as Record<string, unknown> | null
    )?.baseline.subjectProfile;
    if (answer === startsPrint(before)) return plan;
  } else if (!(await startsAreTheirs(args.row))) return plan;

  const name = (args.templateElement as { name?: string }).name ?? "";
  const key = templateItemKey.trigger(name);
  const workspaceId = args.row.workspaceId as string | null;
  const [ws] = workspaceId
    ? await db
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1)
    : [];
  const given = ws?.settings?.templateGiven?.[args.packageSlug]?.given;
  if (given?.[key] === answer) return { ...taken, takesTriggers: true };
  return {
    ...planPlaybookReconcile({ ...args, keepTriggers: true }),
    asks: {
      key,
      label: `What starts playbook "${String(args.row.name ?? name)}" becomes the template's`,
      answer,
    },
  };
}

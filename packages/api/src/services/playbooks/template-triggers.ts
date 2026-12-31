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
import {
  db,
  eq,
  personTimeZone,
  playbookInLanguage,
  readTemplateLabelsHere,
  templateItemKey,
  workspaces,
} from "@synap/database";
import { workerWhen } from "@synap-core/types/workers/words";

import {
  activatorKey,
  readPlaybookProcess,
} from "../../schemas/playbook-process.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import { readMarketSource } from "../capabilities/market-source.js";
import {
  ruleIsOff,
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

/** Did a person pause, change or delete what starts this playbook? */
async function whatTheyDid(
  row: Record<string, unknown>
): Promise<"paused" | "changed" | null> {
  const process = readPlaybookProcess(row.subjectProfile);
  if (process.activatorsInvalid || process.activators.length === 0) return null;
  let did: "changed" | null = null;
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
      if (known) did = "changed";
      continue;
    }
    if (rule.meta.draft) {
      // Paused by them, not by a pass, and not born paused.
      if (!known?.retired && !a.startsPaused) return "paused";
      continue;
    }
    if (await ruleIsOff(rule.id, rule.meta)) return "paused";
    if (
      templateRuleHash(rule.meta) !== rule.meta.seed?.hash ||
      !(await ruleRunsAsCompiled(rule.id, rule.meta))
    )
      did = "changed";
  }
  return did;
}

/** The box's words. A paused one says when the template starts it now. */
async function boxLabel(
  row: Record<string, unknown>,
  name: string,
  next: unknown,
  paused: boolean
): Promise<string> {
  const before = new Set(
    readPlaybookProcess(row.subjectProfile).activators.map(activatorKey)
  );
  const { profileSlug, activators } = readPlaybookProcess(next);
  const a = activators.find(
    (x) => x.on !== "manual" && !before.has(activatorKey(x))
  );
  const when =
    paused && a
      ? workerWhen({
          state: "paused",
          profileSlug,
          activator: {
            ...a,
            ...(a.on === "schedule"
              ? {
                  timezone:
                    a.timezone ??
                    (await personTimeZone(db, row.createdBy as string)),
                }
              : {}),
          },
        })
      : null;
  return when
    ? `The template now starts playbook "${name}" ${when[0]!.toLowerCase()}${when.slice(1)}. Yours is paused, and stays paused`
    : `What starts playbook "${name}" becomes the template's`;
}

export type InstalledPlaybookPlan = PlaybookReconcilePlan & {
  /** Theirs is kept: the box that takes the template's, under its key. */
  asks?: { key: string; label: string; answer: string; note?: string };
  /** The person took the template's: theirs is replaced. */
  takesTriggers?: true;
};

/** The ONE plan of an installed playbook: the preview, the boxes, the writes. */
export async function planInstalledPlaybook(
  declared: Omit<
    Parameters<typeof planPlaybookReconcile>[0],
    "keepTriggers" | "takeTriggers"
  >
): Promise<InstalledPlaybookPlan> {
  // Its criteria in the pod's content language, by the labels the space
  // recorded (`template-definition-labels.ts`): the statements the apply made
  // and stamped, so a start-up pass, a preview and an update weigh the same.
  const args = {
    ...declared,
    templateElement: playbookInLanguage(
      declared.templateElement,
      await readTemplateLabelsHere(db, {
        workspaceId: (declared.row.workspaceId as string | null) ?? null,
        packageSlug: declared.packageSlug,
      })
    ),
  };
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
  }
  const did = await whatTheyDid(args.row);
  if (!edited && !did) return plan;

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
      label: await boxLabel(
        args.row,
        String(args.row.name ?? name),
        taken.patch.subjectProfile,
        did === "paused"
      ),
      ...(did === "paused"
        ? { note: "Ticked, it takes the template's time and does not start" }
        : {}),
      answer,
    },
  };
}

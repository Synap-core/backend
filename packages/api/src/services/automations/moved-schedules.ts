/**
 * A template that moves a schedule from an automation INTO its playbook: the
 * new version no longer lists the automation, and the playbook now starts by
 * itself. Left as it was, the old one goes on too and the work is done twice.
 *
 * The update switches it off (paused, never deleted) when nobody changed it,
 * and says so before the yes. One a person changed is asked about. Once
 * switched off it is on the record: a person who turns it back on keeps it.
 */
import {
  and,
  automations,
  db,
  eq,
  drizzleSql,
  templateItemKey,
  workspaces,
} from "@synap/database";
import { isScheduleActivatorKey } from "@synap-core/types/workers";

import { readPlaybookProcess } from "../../schemas/playbook-process.js";
import { findTemplatePlaybookRow } from "../playbooks/template-playbook-names.js";
import type { DeclaredAutomation } from "./template-automation-row.js";
import {
  AS_INSTALLED_KEY,
  INSTALLED_BY_PACKAGE_KEY,
  automationFingerprint,
} from "./server-metadata.js";

export interface MovedSchedule {
  /** Its key on the space's record. */
  key: string;
  automationId: string;
  playbookId: string;
  edited: false | "edited" | "maybe-edited";
  /** For the person, before the yes and in the result. */
  label: string;
}

export async function readMovedSchedules(at: {
  workspaceId: string;
  packageSlug: string;
  automations: readonly DeclaredAutomation[] | undefined;
  playbooks: readonly unknown[] | undefined;
}): Promise<MovedSchedule[]> {
  if (!at.playbooks?.length) return [];
  const rows = (
    await db
      .select()
      .from(automations)
      .where(
        and(
          eq(automations.workspaceId, at.workspaceId),
          eq(automations.status, "active"),
          eq(automations.triggerType, "cron"),
          drizzleSql`${automations.metadata}->>${INSTALLED_BY_PACKAGE_KEY} = ${at.packageSlug}`
        )
      )
  ).filter(
    (row) =>
      !(at.automations ?? []).some(
        (a) =>
          a.name === row.name ||
          (!!a.key &&
            (row.metadata as { templateKey?: unknown } | null)?.templateKey ===
              a.key)
      )
  );
  if (rows.length === 0) return [];
  const [ws] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, at.workspaceId))
    .limit(1);
  const given = ws?.settings?.templateGiven?.[at.packageSlug]?.given ?? {};
  const { planInstalledPlaybook } =
    await import("../playbooks/template-triggers.js");
  const out: MovedSchedule[] = [];
  for (const element of at.playbooks) {
    const playbook = await findTemplatePlaybookRow({ ...at, element });
    if (!playbook) continue;
    const old = rows.filter((row) => runs(row.flowDefinition, playbook));
    if (old.length === 0) continue;
    // What starts it once the update is in: the person's, where they kept it.
    const plan = await planInstalledPlaybook({
      row: playbook as unknown as Record<string, unknown>,
      templateElement: element,
      packageSlug: at.packageSlug,
      packageVersion: null,
    });
    const { activators } = readPlaybookProcess(
      plan.patch.subjectProfile ?? playbook.subjectProfile
    );
    if (!activators.some((a) => a.on === "schedule" && !a.startsPaused))
      continue;
    // Nothing new starts it: its schedule may be one the person paused.
    if (
      !("subjectProfile" in plan.patch) &&
      !(await startsOnItsSchedule(playbook.id))
    )
      continue;
    for (const row of old) {
      const key = templateItemKey.movedSchedule(row.name);
      if (key in given) continue;
      const mark = (row.metadata as Record<string, unknown> | null)?.[
        AS_INSTALLED_KEY
      ];
      out.push({
        key,
        automationId: row.id,
        playbookId: playbook.id,
        edited: !mark
          ? "maybe-edited"
          : mark === automationFingerprint(row)
            ? false
            : "edited",
        label: `Automation "${row.name}" is switched off: playbook "${playbook.name}" now starts on its own schedule`,
      });
    }
  }
  return out;
}

const runs = (
  flowDefinition: unknown,
  playbook: { id: string; name: string }
): boolean => {
  const nodes = (flowDefinition as { nodes?: unknown } | null)?.nodes;
  return (
    Array.isArray(nodes) &&
    nodes.some((n) => {
      const data = (n as { data?: Record<string, unknown> } | null)?.data;
      return data?.playbookId
        ? data.playbookId === playbook.id
        : data?.playbookName === playbook.name;
    })
  );
};

/** Does the playbook start by its own schedule now, on a rule that is on? */
export async function startsOnItsSchedule(
  playbookId: string
): Promise<boolean> {
  const { activatorSeedTemplate, rulesOfSeedTemplate } =
    await import("../playbooks/playbook-activators.js");
  return (await rulesOfSeedTemplate(activatorSeedTemplate(playbookId))).some(
    (r) => !r.meta.draft && isScheduleActivatorKey(r.meta.seed?.key)
  );
}

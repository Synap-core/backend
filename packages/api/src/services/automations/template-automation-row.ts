/**
 * The automation row a template's automation lands on in a space: by its name,
 * or by the `metadata.templateKey` its key was stamped as. ONE lookup, read by
 * the template apply's layer 2 (`package-apply-post-workspace.ts`), which
 * overwrites the row it finds, and by a space update's preview
 * (`package-updates/space-update-preview.ts`), which names the rows that
 * apply would overwrite. A second lookup could name a different row than the
 * one approving overwrites.
 */

import type { TemplateItemLeft } from "@synap/database";

export interface TemplateAutomationRow {
  id: string;
  name: string;
  description: string | null;
  status: string;
  triggerType: string;
  triggerConfig: unknown;
  flowDefinition: unknown;
  metadata: Record<string, unknown> | null;
}

export async function findTemplateAutomationRow(
  workspaceId: string | null,
  automation: { name: string; key?: string }
): Promise<TemplateAutomationRow | null> {
  const {
    db,
    and,
    or,
    eq,
    isNull,
    drizzleSql,
    automations: automationsTable,
  } = await import("@synap/database");
  const [row] = await db
    .select({
      id: automationsTable.id,
      name: automationsTable.name,
      description: automationsTable.description,
      status: automationsTable.status,
      triggerType: automationsTable.triggerType,
      triggerConfig: automationsTable.triggerConfig,
      flowDefinition: automationsTable.flowDefinition,
      metadata: automationsTable.metadata,
    })
    .from(automationsTable)
    .where(
      and(
        automation.key
          ? or(
              eq(automationsTable.name, automation.name),
              drizzleSql`${automationsTable.metadata}->>'templateKey' = ${automation.key}`
            )
          : eq(automationsTable.name, automation.name),
        workspaceId
          ? eq(automationsTable.workspaceId, workspaceId)
          : isNull(automationsTable.workspaceId)
      )
    )
    // The app's delete archives: one still there comes before one put away.
    .orderBy(drizzleSql`${automationsTable.status} = 'archived'`)
    .limit(1);
  return (row as unknown as TemplateAutomationRow | undefined) ?? null;
}

/** One automation as a template declares it. */
export interface DeclaredAutomation {
  key?: string;
  name: string;
  description?: string;
  triggerType?: string;
  triggerConfig?: unknown;
  flowDefinition?: unknown;
}

/**
 * What an update does with one automation of the template (founder, 23 Dec
 * 2026: a person's edit is kept unless they tick it away):
 *   create  — new;
 *   replace — ours, and nobody changed it since we wrote it (or no package
 *             identity says whose it is: the caller's own definition);
 *   same    — already what the template says;
 *   theirs  — a person's own, or another package's, of the same name: left
 *             alone entirely;
 *   runs-theirs — it runs a playbook that is not the template's: left out, and
 *             said, at an install and at an update (a start writes none);
 *   a reason to leave it (`TemplateItemLeft`) — kept, and offered with a box.
 */
export type AutomationVerdict =
  "create" | "replace" | "same" | "theirs" | "runs-theirs" | TemplateItemLeft;

/** Why such an automation was left out, for the person. */
export const RUNS_THEIRS =
  "It runs a playbook you made yourself, so it was left out";

interface AutomationToJudge {
  workspaceId: string | null;
  packageSlug: string | undefined;
  automation: DeclaredAutomation;
  /** The playbooks the same template declares. */
  playbooks: readonly unknown[] | undefined;
  /**
   * Read for a page, before the update runs. The update writes the space's
   * record first, and a missing automation is then unsure: with no record yet,
   * the page says so too. The apply itself finds none only at an install.
   */
  beforeUpdate?: boolean;
}
type Judged = {
  row: TemplateAutomationRow | null;
  verdict: AutomationVerdict;
};

/** The ONE rule the apply runs and the preview and tick boxes read. */
export async function judgeTemplateAutomation(
  input: AutomationToJudge
): Promise<Judged> {
  const judged = await judgeRow(input);
  const { workspaceId, packageSlug } = input;
  if (!workspaceId || !packageSlug) return judged;
  if (judged.verdict === "same" || judged.verdict === "theirs") return judged;
  const { runsPersonsPlaybook } =
    await import("../playbooks/template-playbook-names.js");
  const theirs = await runsPersonsPlaybook(input.automation.flowDefinition, {
    workspaceId,
    packageSlug,
    playbooks: input.playbooks,
  });
  return theirs ? { ...judged, verdict: "runs-theirs" } : judged;
}

/** Did this package write the row? */
async function installedFrom(
  metadata: Record<string, unknown> | null,
  packageSlug: string,
  key: string | undefined
): Promise<boolean> {
  const { INSTALLED_BY_PACKAGE_KEY } = await import("./server-metadata.js");
  const installer = metadata?.[INSTALLED_BY_PACKAGE_KEY];
  return installer
    ? installer === packageSlug
    : !!key && metadata?.templateKey === key;
}

async function judgeRow(input: AutomationToJudge): Promise<Judged> {
  const { workspaceId, packageSlug, automation: a } = input;
  const found = await findTemplateAutomationRow(workspaceId, a);
  if (!packageSlug || !workspaceId)
    return { row: found, verdict: found ? "replace" : "create" };
  // Archived is what the app's delete does: the person took it away.
  const row = found?.status === "archived" ? null : found;
  if (!row) {
    const {
      db,
      eq,
      workspaces,
      templateItemKey,
      AUTOMATIONS_LISTED,
      AUTOMATIONS_TO_COME,
    } = await import("@synap/database");
    const [ws] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    const record = ws?.settings?.templateGiven?.[packageSlug];
    const key = templateItemKey.automation(a);
    // A first install brings every automation, even beside one put away before
    // it. It writes the record before them, and the record says so.
    const firstInstall = record
      ? record.given[AUTOMATIONS_LISTED] === AUTOMATIONS_TO_COME
      : !input.beforeUpdate;
    // Theirs to archive: the row itself says it, whatever the record knows.
    const putAway =
      !!found && (await installedFrom(found.metadata, packageSlug, a.key));
    const verdict =
      record && key in record.given
        ? "removed"
        : firstInstall
          ? "create"
          : putAway
            ? "removed"
            : record &&
                AUTOMATIONS_LISTED in record.given &&
                !record.unsure.includes(key)
              ? "create"
              : "unsure";
    return { row, verdict };
  }
  const { AS_INSTALLED_KEY, automationFingerprint } =
    await import("./server-metadata.js");
  const { stableStringify } = await import("../../utils/stable-stringify.js");
  const meta = row.metadata ?? {};
  if (!(await installedFrom(meta, packageSlug, a.key)))
    return { row, verdict: "theirs" };
  // What the apply writes: an absent part is left as it is.
  const differs = [
    [a.name, row.name],
    [a.description, row.description],
    [a.triggerType, row.triggerType],
    [a.triggerConfig, row.triggerConfig],
    [a.flowDefinition ?? { nodes: [], edges: [] }, row.flowDefinition],
  ].some(
    ([next, now]) =>
      next !== undefined && stableStringify(next) !== stableStringify(now)
  );
  if (!differs) return { row, verdict: "same" };
  const mark = meta[AS_INSTALLED_KEY];
  return {
    row,
    verdict: !mark
      ? "maybe-edited"
      : mark === automationFingerprint(row)
        ? "replace"
        : "edited",
  };
}

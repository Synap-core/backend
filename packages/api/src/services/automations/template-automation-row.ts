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
 *   a reason to leave it (`TemplateItemLeft`) — kept, and offered with a box.
 */
export type AutomationVerdict =
  "create" | "replace" | "same" | "theirs" | TemplateItemLeft;

/** The ONE rule the apply runs and the preview and tick boxes read. */
export async function judgeTemplateAutomation(input: {
  workspaceId: string | null;
  packageSlug: string | undefined;
  automation: DeclaredAutomation;
}): Promise<{ row: TemplateAutomationRow | null; verdict: AutomationVerdict }> {
  const { workspaceId, packageSlug, automation: a } = input;
  const row = await findTemplateAutomationRow(workspaceId, a);
  if (!packageSlug || !workspaceId)
    return { row, verdict: row ? "replace" : "create" };
  if (!row) {
    const { db, eq, workspaces, templateItemKey, AUTOMATIONS_LISTED } =
      await import("@synap/database");
    const [ws] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    const given = ws?.settings?.templateGiven?.[packageSlug]?.given;
    const verdict = !given
      ? "create"
      : templateItemKey.automation(a) in given
        ? "removed"
        : AUTOMATIONS_LISTED in given
          ? "create"
          : "unsure";
    return { row, verdict };
  }
  const { AS_INSTALLED_KEY, INSTALLED_BY_PACKAGE_KEY, automationFingerprint } =
    await import("./server-metadata.js");
  const { stableStringify } = await import("../../utils/stable-stringify.js");
  const meta = row.metadata ?? {};
  const installer = meta[INSTALLED_BY_PACKAGE_KEY];
  const ours = installer
    ? installer === packageSlug
    : !!a.key && meta.templateKey === a.key;
  if (!ours) return { row, verdict: "theirs" };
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

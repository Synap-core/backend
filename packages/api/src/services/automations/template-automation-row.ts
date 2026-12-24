/**
 * The automation row a template's automation lands on in a space: by its name,
 * or by the `metadata.templateKey` its key was stamped as. ONE lookup, read by
 * the template apply's layer 2 (`package-apply-post-workspace.ts`), which
 * overwrites the row it finds, and by a space update's preview
 * (`package-updates/space-update-preview.ts`), which names the rows that
 * apply would overwrite. A second lookup could name a different row than the
 * one approving overwrites.
 */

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

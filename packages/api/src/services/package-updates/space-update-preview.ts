/**
 * What approving a space's template update changes on THAT space, read before
 * it is filed, so the person approving it reads more than the whole package's
 * contents (`data.contents`): the kinds, fields, views and links it adds, the
 * template automations it overwrites (and whether they differ from the
 * template now), the space capabilities it removes, the playbooks it merges
 * and the edits it keeps. Stored on the proposal as `data.updatePreview` and
 * drawn as the card's change rows (`space-update-preview-rows.ts`, read by
 * `routers/proposals/changes.ts`).
 *
 * Every part reads the rule its applier runs, never a second guess:
 *   - kinds / fields / views / links: the layer-1 reconcile itself, in
 *     `dryRun` (`reconcileWorkspaceFromDefinition`), on the definition the
 *     approval re-syncs (`resolveWorkspaceTemplate(slug).workspaceDefinition`,
 *     as `template-apply/layer-one.ts` does);
 *   - space capabilities: `nextWorkspaceCapabilities`, the rule that
 *     reconcile writes (a template update replaces the list);
 *   - automations: the row layer 2 overwrites (`findTemplateAutomationRow`):
 *     its description, trigger, flow and status become the template's;
 *   - playbooks: the three-way merge layer 2 runs (`planPlaybookReconcile`).
 * Existing records: none. A space update that changes existing records is
 * refused for an agent before anything is filed (`fileSpaceUpdate`,
 * NEEDS_PERSON); the template's documents it adds are listed.
 *
 * A part that could not be read is said so (`unread`), never shown as "no
 * change": an unread preview and an empty one are different facts.
 */

import {
  db,
  and,
  eq,
  ne,
  drizzleSql,
  playbooks as playbooksTable,
  workspaces,
  nextWorkspaceCapabilities,
  reconcileWorkspaceFromDefinition,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
} from "@synap/database";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";

import { deepEqual } from "../capabilities/market-source.js";
import { resolveWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { findTemplateAutomationRow } from "../automations/template-automation-row.js";
import { planPlaybookReconcile } from "../playbooks/playbook-market-source.js";
import type {
  ReplacedAutomation,
  SpaceUpdateChanges,
  SpaceUpdatePreview,
} from "./space-update-preview-rows.js";

export type { SpaceUpdatePreview } from "./space-update-preview-rows.js";

/** The parts of an automation layer 2 writes, as a person names them. */
const AUTOMATION_PARTS = [
  ["description", "description"],
  ["triggerType", "trigger"],
  ["triggerConfig", "trigger settings"],
  ["flowDefinition", "flow"],
  ["status", "status"],
] as const;

type TemplateAutomation = {
  key?: string;
  name: string;
  description?: string;
  triggerType?: string;
  triggerConfig?: unknown;
  flowDefinition?: unknown;
  status?: string;
};

async function automationChanges(
  workspaceId: string,
  declared: TemplateAutomation[]
): Promise<
  Pick<SpaceUpdateChanges, "automationsAdded" | "automationsReplaced">
> {
  const added: string[] = [];
  const replaced: ReplacedAutomation[] = [];
  for (const a of declared) {
    const row = await findTemplateAutomationRow(workspaceId, a);
    if (!row) {
      added.push(a.name);
      continue;
    }
    // What layer 2 writes (`caller.update`): an absent description or status
    // is left as it is; the flow is always written.
    const desired: Record<string, unknown> = {
      description: a.description,
      triggerType: a.triggerType,
      triggerConfig: a.triggerConfig,
      flowDefinition: a.flowDefinition ?? { nodes: [], edges: [] },
      status: a.status,
    };
    const differs = AUTOMATION_PARTS.filter(
      ([field]) =>
        desired[field] !== undefined &&
        !deepEqual(
          desired[field],
          (row as unknown as Record<string, unknown>)[field]
        )
    ).map(([, label]) => label);
    replaced.push({
      name: row.name,
      differs,
      status: row.status,
      templateStatus: a.status ?? null,
    });
  }
  return { automationsAdded: added, automationsReplaced: replaced };
}

async function playbookChanges(
  workspaceId: string,
  declared: Array<{ name: string } & Record<string, unknown>>,
  packageSlug: string,
  packageVersion: string
): Promise<
  Pick<
    SpaceUpdateChanges,
    "playbooksAdded" | "playbooksUpdated" | "playbooksKept"
  >
> {
  const out: Pick<
    SpaceUpdateChanges,
    "playbooksAdded" | "playbooksUpdated" | "playbooksKept"
  > = { playbooksAdded: [], playbooksUpdated: [], playbooksKept: [] };
  for (const p of declared) {
    // The row layer 2 reuses: same name (case-folded), not archived.
    const [row] = await db
      .select()
      .from(playbooksTable)
      .where(
        and(
          drizzleSql`lower(${playbooksTable.name}) = lower(${p.name})`,
          eq(playbooksTable.workspaceId, workspaceId),
          ne(playbooksTable.status, "archived")
        )
      )
      .limit(1);
    if (!row) {
      // An owner-archived one is not brought back (`findOwnerArchivedPlaybook`).
      const [archived] = await db
        .select({ id: playbooksTable.id })
        .from(playbooksTable)
        .where(
          and(
            drizzleSql`lower(${playbooksTable.name}) = lower(${p.name})`,
            eq(playbooksTable.workspaceId, workspaceId),
            eq(playbooksTable.status, "archived")
          )
        )
        .limit(1);
      if (!archived) out.playbooksAdded.push(p.name);
      continue;
    }
    const plan = planPlaybookReconcile({
      row: row as unknown as Record<string, unknown>,
      templateElement: p,
      packageSlug,
      packageVersion,
      installedAt: new Date().toISOString(),
    });
    if (plan.kind === "foreign") continue;
    if (plan.applied.length > 0)
      out.playbooksUpdated.push({ name: p.name, fields: plan.applied });
    if (plan.ownerOwned.length > 0)
      out.playbooksKept.push({ name: p.name, fields: plan.ownerOwned });
  }
  return out;
}

/**
 * Read what approving `slug`'s update changes on `workspaceId`. Never throws:
 * a part that fails makes the whole preview `unread`, with why.
 */
export async function previewSpaceTemplateUpdate(input: {
  userId: string;
  workspaceId: string;
  slug: string;
  installedVersion: string | null;
  targetVersion: string;
  /** The filed body: what layer 2 applies when the catalog resolves nothing. */
  body: Record<string, unknown>;
}): Promise<SpaceUpdatePreview> {
  const head = {
    installedVersion: input.installedVersion,
    targetVersion: input.targetVersion,
  };
  try {
    const resolved = await resolveWorkspaceTemplate(input.slug);
    const layerOne = (resolved?.workspaceDefinition ??
      input.body) as unknown as WorkspaceDefinitionInput;
    const layerTwo = (resolved?.packageDefinition ?? input.body) as unknown as {
      automations?: TemplateAutomation[];
      playbooks?: Array<{ name: string } & Record<string, unknown>>;
    };
    const report = await reconcileWorkspaceFromDefinition({
      validateFlow: unfilteredAiFanoutError,
      workspaceId: input.workspaceId,
      userId: input.userId,
      definition: layerOne,
      dryRun: true,
    });
    const [ws] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .limit(1);
    const capabilities = nextWorkspaceCapabilities(
      (ws?.settings as WorkspaceSettings | null)?.workspaceCapabilities,
      layerOne.workspaceCapabilities,
      false
    );
    const changes: SpaceUpdateChanges = {
      kindsAdded: report.profiles.added,
      fieldsAdded: report.properties.added.map((p) => `${p.profile}.${p.slug}`),
      fieldsLeft: report.properties.conflicts.map(
        (p) => `${p.profile}.${p.slug}`
      ),
      viewsAdded: report.views.added,
      linksAdded: report.entityLinks.added,
      documentsAdded: report.documents.added,
      ...(await automationChanges(
        input.workspaceId,
        layerTwo.automations ?? []
      )),
      capabilitiesRemoved: capabilities?.removed ?? [],
      ...(await playbookChanges(
        input.workspaceId,
        layerTwo.playbooks ?? [],
        input.slug,
        input.targetVersion
      )),
    };
    return { ...head, changes };
  } catch (err) {
    return {
      ...head,
      unread: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    };
  }
}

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
 *   - playbooks: the three-way merge layer 2 runs (`planPlaybookReconcile`);
 *   - names: the one naming rule (`template-item-name.ts`), in the reconcile
 *     for the space, its kinds and views, and for its playbooks.
 * Existing records: none. A space update that changes existing records is
 * refused for an agent before anything is filed (`fileSpaceUpdate`,
 * NEEDS_PERSON); the template's documents it adds are listed.
 *
 * A part that could not be read is said so (`unread`), never shown as "no
 * change": an unread preview and an empty one are different facts.
 */

import {
  db,
  eq,
  workspaces,
  nextWorkspaceCapabilities,
  reconcileWorkspaceFromDefinition,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
} from "@synap/database";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";

import { deepEqual } from "../capabilities/market-source.js";
import { overlayDefinitionForIdentifiedBase } from "../compose-overlay.js";
import { resolveWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { findTemplateAutomationRow } from "../automations/template-automation-row.js";
import { planPlaybookReconcile } from "../playbooks/playbook-market-source.js";
import {
  convergeTemplatePlaybookNames,
  findArchivedTemplatePlaybookRow,
  findTemplatePlaybookRow,
} from "../playbooks/template-playbook-names.js";
import type { Context } from "../../types/context.js";
import {
  planItemMoves,
  planRemovedItems,
} from "../template-apply/template-items.js";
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
] as const;

type TemplateAutomation = {
  key?: string;
  name: string;
  description?: string;
  triggerType?: string;
  triggerConfig?: unknown;
  flowDefinition?: unknown;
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
    // What layer 2 writes (`caller.update`): an absent description is left as
    // it is; the flow is always written; the row's status is never written.
    const desired: Record<string, unknown> = {
      description: a.description,
      triggerType: a.triggerType,
      triggerConfig: a.triggerConfig,
      flowDefinition: a.flowDefinition ?? { nodes: [], edges: [] },
    };
    const differs = AUTOMATION_PARTS.filter(
      ([field]) =>
        desired[field] !== undefined &&
        !deepEqual(
          desired[field],
          (row as unknown as Record<string, unknown>)[field]
        )
    ).map(([, label]) => label);
    replaced.push({ name: row.name, differs, status: row.status });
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
    // The row layer 2 reuses, by its own lookup.
    const ref = { workspaceId, packageSlug, element: p };
    const row = await findTemplatePlaybookRow(ref);
    if (!row) {
      // An owner-archived one is not brought back.
      if (!(await findArchivedTemplatePlaybookRow(ref)))
        out.playbooksAdded.push(p.name);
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
  /**
   * An extension on a space that keeps its own template: the definition the
   * compose applies (its shell removed), capabilities added, never replaced.
   */
  overlay?: boolean;
}): Promise<SpaceUpdatePreview> {
  const head = {
    installedVersion: input.installedVersion,
    targetVersion: input.targetVersion,
  };
  try {
    const resolved = await resolveWorkspaceTemplate(input.slug);
    const declared = (resolved?.workspaceDefinition ??
      input.body) as unknown as WorkspaceDefinitionInput;
    const layerOne = input.overlay
      ? overlayDefinitionForIdentifiedBase(declared)
      : declared;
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
      !!input.overlay
    );
    const playbookNames = await convergeTemplatePlaybookNames({
      // Read only: no write reaches the context.
      ctx: { db, userId: input.userId } as unknown as Context,
      workspaceId: input.workspaceId,
      packageSlug: input.slug,
      playbooks: layerTwo.playbooks ?? [],
      apply: false,
      readOnly: true,
    });
    const moves = await planItemMoves({
      workspaceId: input.workspaceId,
      packageSlug: input.slug,
      playbooks: layerTwo.playbooks,
      views: layerOne.views,
    });
    const removed = await planRemovedItems({
      workspaceId: input.workspaceId,
      packageSlug: input.slug,
      template: layerTwo,
    });
    const taken = (what: "playbook" | "view") =>
      new Set(moves.filter((m) => m.what === what).map((m) => m.name));
    const playbooks = await playbookChanges(
      input.workspaceId,
      layerTwo.playbooks ?? [],
      input.slug,
      input.targetVersion
    );
    const changes: SpaceUpdateChanges = {
      kindsAdded: report.profiles.added,
      fieldsAdded: report.properties.added.map((p) => `${p.profile}.${p.slug}`),
      fieldsLeft: report.properties.conflicts.map(
        (p) => `${p.profile}.${p.slug}`
      ),
      viewsAdded: report.views.added.filter((v) => !taken("view").has(v)),
      linksAdded: report.entityLinks.added,
      documentsAdded: report.documents.added,
      ...(await automationChanges(
        input.workspaceId,
        layerTwo.automations ?? []
      )),
      capabilitiesRemoved: capabilities?.removed ?? [],
      names: [...(report.names ?? []), ...playbookNames],
      choicesChanged: report.properties.enumsUpdated.map(
        (p) => `${p.profile}.${p.slug}`
      ),
      pathsAdded: (report.properties.lifecycles?.declared ?? []).map((l) => ({
        kind: l.profile,
        field: l.property,
      })),
      ...playbooks,
      playbooksAdded: playbooks.playbooksAdded.filter(
        (p) => !taken("playbook").has(p)
      ),
      itemsMoved: moves.map((m) => ({
        what: m.what,
        name: m.name,
        from: m.fromSpaceName,
      })),
      itemsRemoved: removed.map(({ what, name, state }) => ({
        what,
        name,
        state,
      })),
    };
    return { ...head, changes };
  } catch (err) {
    return {
      ...head,
      unread: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    };
  }
}

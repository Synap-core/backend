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
 *   - automations: the row layer 2 overwrites (`judgeTemplateAutomation`):
 *     its description, trigger, flow and status become the template's;
 *   - playbooks: the three-way merge layer 2 runs (`planInstalledPlaybook`);
 *   - names: the one naming rule (`template-item-name.ts`),
 *     read once for the tick boxes, these lines and the apply
 *     (`template-apply/template-items.ts`).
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
  templateLinkKey,
  templateLinkWords,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
  leaveOutDeletedTypes,
  withoutAutomationsOn,
} from "@synap/database";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";

import { deepEqual } from "../capabilities/market-source.js";
import {
  judgeTemplateAutomation,
  type DeclaredAutomation,
} from "../automations/template-automation-row.js";
import { readMovedSchedules } from "../automations/moved-schedules.js";
import { planInstalledPlaybook } from "../playbooks/template-triggers.js";
import {
  findArchivedTemplatePlaybookRow,
  findTemplatePlaybookRow,
  withLivePlaybookNames,
  withSureFormerNames,
} from "../playbooks/template-playbook-names.js";
import { withoutItemsElsewhere } from "../template-apply/template-item-moves.js";
import {
  forAnyReader,
  readTemplateItems,
  templateLayersFor,
} from "../template-apply/template-items.js";
import {
  BASE_DEFAULTS_SLUG,
  readBaseDefaultsChanges,
} from "../template-apply/base-defaults.js";
import { resolveWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { layerTwoLines } from "./layer-two-lines.js";
import {
  heldForAdminLines,
  templateWords,
} from "./space-update-preview-rows.js";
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

async function automationChanges(
  workspaceId: string,
  packageSlug: string,
  declared: DeclaredAutomation[],
  playbooks: readonly unknown[]
): Promise<
  Pick<
    SpaceUpdateChanges,
    | "automationsAdded"
    | "automationsReplaced"
    | "automationsTheirs"
    | "automationsRunTheirs"
  >
> {
  const added: string[] = [];
  const replaced: ReplacedAutomation[] = [];
  const theirs: string[] = [];
  const runTheirs: string[] = [];
  for (const a of declared) {
    const { row, verdict } = await judgeTemplateAutomation({
      workspaceId,
      packageSlug,
      automation: a,
      playbooks,
      beforeUpdate: true,
    });
    if (verdict === "create") added.push(a.name);
    if (verdict === "theirs") theirs.push(a.name);
    if (verdict === "runs-theirs") runTheirs.push(a.name);
    // Any other verdict changes nothing; the ones to choose are tick boxes.
    if (verdict !== "replace" || !row) continue;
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
  return {
    automationsAdded: added,
    automationsReplaced: replaced,
    automationsTheirs: theirs,
    automationsRunTheirs: runTheirs,
  };
}

async function playbookChanges(
  workspaceId: string,
  declared: Array<{ name: string } & Record<string, unknown>>,
  packageSlug: string,
  packageVersion: string
): Promise<
  Pick<
    SpaceUpdateChanges,
    "playbooksAdded" | "playbooksUpdated" | "playbooksKept" | "playbooksYours"
  >
> {
  const yours: string[] = [];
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
    const plan = await planInstalledPlaybook({
      row: row as unknown as Record<string, unknown>,
      templateElement: p,
      packageSlug,
      packageVersion,
    });
    if (plan.kind === "foreign" || plan.kind === "yours") {
      yours.push(p.name);
      continue;
    }
    if (plan.applied.length > 0)
      out.playbooksUpdated.push({
        name: p.name,
        fields: plan.applied,
        ...(plan.toolsAdded.length > 0 ? { toolsAdded: plan.toolsAdded } : {}),
      });
    if (plan.ownerOwned.length > 0)
      out.playbooksKept.push({ name: p.name, fields: plan.ownerOwned });
  }
  return { ...out, playbooksYours: yours };
}

/** Synap's defaults, by the same read the accept runs. */
async function baseDefaultsChanges(input: {
  userId: string;
  workspaceId: string;
}): Promise<SpaceUpdateChanges> {
  const base = await resolveWorkspaceTemplate(BASE_DEFAULTS_SLUG);
  if (!base) throw new Error("Synap's defaults could not be read");
  const c = await readBaseDefaultsChanges({ ...input, base });
  return {
    kindsAdded: [],
    fieldsAdded: [],
    fieldsLeft: [],
    viewsAdded: [],
    linksAdded: c.relationDefsAdded,
    documentsAdded: [],
    automationsAdded: c.automationsAdded,
    // Only one nobody changed is updated.
    automationsUpdated: c.automationsUpdated,
    automationsReplaced: [],
    commandsAdded: c.commandsAdded,
    capabilitiesRemoved: [],
    playbooksAdded: [],
    playbooksUpdated: [],
    playbooksKept: [],
  };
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
  /** Read for the space's owner, who writes in this space alone. */
  withinSpace?: boolean;
  /** It is kept, and others read it: no words of another space. */
  anyReader?: true;
}): Promise<SpaceUpdatePreview> {
  const head = {
    installedVersion: input.installedVersion,
    targetVersion: input.targetVersion,
  };
  try {
    if (input.slug === BASE_DEFAULTS_SLUG)
      return { ...head, changes: await baseDefaultsChanges(input) };
    const layers = await templateLayersFor(input);
    const layerOne = layers.layerOne as unknown as WorkspaceDefinitionInput;
    const layerTwo = layers.layerTwo as unknown as {
      automations?: DeclaredAutomation[];
      playbooks?: Array<{ name: string } & Record<string, unknown>>;
    };
    const read = await readTemplateItems({
      workspaceId: input.workspaceId,
      packageSlug: input.slug,
      definition: layerOne,
      playbooks: layerTwo.playbooks,
      capabilities: layers.layerTwo.capabilities,
      automations: layerTwo.automations,
      rules: layers.layerTwo.rules,
      removedItems: layers.layerTwo.removedItems,
      userId: input.userId,
    });
    const items = input.anyReader ? forAnyReader(read) : read;
    // As the apply: an item that waits in another template is not made here.
    // Nor is one that follows a type deleted on this pod.
    const { types } = await leaveOutDeletedTypes(db, {
      definition: layerOne,
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    const elsewhere = withoutItemsElsewhere(layerTwo, items.moves);
    const applied = {
      ...elsewhere,
      ...(elsewhere.automations
        ? {
            automations: withoutAutomationsOn(elsewhere.automations, types)
              .kept,
          }
        : {}),
    };
    const report = await reconcileWorkspaceFromDefinition({
      validateFlow: unfilteredAiFanoutError,
      workspaceId: input.workspaceId,
      userId: input.userId,
      definition: withoutItemsElsewhere(layerOne, items.moves),
      movedViewsChecked: true,
      installedByPackage: input.slug,
      accepted: "update",
      dryRun: true,
      ...(input.withinSpace ? { withinSpace: true } : {}),
    });
    const [ws] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, input.workspaceId))
      .limit(1);
    const capabilities = nextWorkspaceCapabilities(
      (ws?.settings as WorkspaceSettings | null)?.workspaceCapabilities,
      layerOne.workspaceCapabilities,
      layers.overlay
    );
    const playbooks = await withSureFormerNames(applied.playbooks ?? []);
    // By the names the space gives the playbooks, as the apply reads them.
    const live = await withLivePlaybookNames(applied, {
      workspaceId: input.workspaceId,
      packageSlug: input.slug,
      playbooks,
    });
    const name = templateWords(layerOne);
    const changes: SpaceUpdateChanges = {
      kindsAdded: report.profiles.added.map(name.kind),
      fieldsAdded: report.properties.added.map(name.field),
      fieldsLeft: report.properties.conflicts.map(name.field),
      viewsAdded: report.views.added,
      linksAdded: (layerOne.entityLinks ?? [])
        .filter((l) => report.entityLinks.added.includes(templateLinkKey(l)))
        .map((l) => templateLinkWords(layerOne, l)),
      documentsAdded: report.documents.added,
      ...(await automationChanges(
        input.workspaceId,
        input.slug,
        live.automations ?? [],
        playbooks
      )),
      capabilitiesRemoved: capabilities?.removed ?? [],
      names: items.names,
      leftForThem: [...items.left, ...items.reach].map((l) => l.label),
      itemsMoved: items.moves.map((m) => ({
        what: m.what,
        name: m.from,
        from: m.fromSpaceName,
        ...(m.refused ? { refused: m.refused } : {}),
      })),
      secondCopies: items.doubles.map((d) => ({
        name: d.name,
        from: d.spaceName,
      })),
      itemsRemoved: items.removed.map(({ what, name, state }) => ({
        what,
        name,
        state,
      })),
      choicesChanged: report.properties.enumsUpdated.map(name.field),
      pathsAdded: (report.properties.lifecycles?.declared ?? []).map((l) => ({
        kind: name.kind(l.profile),
        field: name.property(l.profile, l.property),
      })),
      alsoChanged: [
        ...report.alsoChanged,
        ...(
          await readMovedSchedules({
            workspaceId: input.workspaceId,
            packageSlug: input.slug,
            automations: live.automations,
            playbooks,
          })
        )
          .filter((m) => !m.edited)
          .map((m) => m.label),
      ],
      notAdded: report.notAdded,
      layerTwo: await layerTwoLines(live, input),
      ...(await playbookChanges(
        input.workspaceId,
        playbooks,
        input.slug,
        input.targetVersion
      )),
    };
    return {
      ...head,
      changes,
      ...(input.withinSpace
        ? { forAdmin: heldForAdminLines(report.heldForAdmin, layerOne) }
        : {}),
    };
  } catch (err) {
    return {
      ...head,
      unread: (err instanceof Error ? err.message : String(err)).slice(0, 300),
    };
  }
}

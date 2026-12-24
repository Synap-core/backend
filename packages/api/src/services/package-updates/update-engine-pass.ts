/**
 * The ONE engine pass behind "what would approving this update change on this
 * space": the update page's preview and the lookup behind "an update of this
 * space adds this state" both read it, so what they ask the engine can never
 * differ (the definition, the items that wait in another template, the types
 * left out, the `accepted` choice, the dry run). A change to what the engine is
 * asked goes here and reaches both.
 */
import {
  db,
  leaveOutDeletedTypes,
  reconcileWorkspaceFromDefinition,
  withoutAutomationsOn,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import { withoutItemsElsewhere } from "../template-apply/template-item-moves.js";
import {
  forAnyReader,
  readTemplateItems,
  templateLayersFor,
} from "../template-apply/template-items.js";

export interface TemplateAutomationLike {
  [key: string]: unknown;
}

export async function readUpdateEnginePass(
  input: Parameters<typeof templateLayersFor>[0] & {
    userId: string;
    workspaceId: string;
    slug: string;
    /** Read for the space's owner, who writes in this space alone. */
    withinSpace?: boolean;
    /** It is kept, and others read it: no words of another space. */
    anyReader?: true;
  }
) {
  const layers = await templateLayersFor(input);
  const layerOne = layers.layerOne as unknown as WorkspaceDefinitionInput;
  const layerTwo = layers.layerTwo as unknown as {
    automations?: TemplateAutomationLike[];
    playbooks?: Array<{ name: string } & Record<string, unknown>>;
  };
  const read = await readTemplateItems({
    workspaceId: input.workspaceId,
    packageSlug: input.slug,
    definition: layerOne,
    playbooks: layerTwo.playbooks,
    capabilities: layers.layerTwo.capabilities,
    automations: layerTwo.automations as never,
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
          automations: withoutAutomationsOn(
            elsewhere.automations as never,
            types
          ).kept,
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
  return { layers, layerOne, layerTwo, items, applied, report };
}

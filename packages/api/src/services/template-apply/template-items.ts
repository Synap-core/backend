/**
 * What a template update leaves for the person to decide: a new name for an
 * item the space holds, an item they removed (or that may be), a type or a
 * skill more would be able to use. One read, one apply:
 *
 *   readSpaceTemplateItems  what waits on one space. The page's tick boxes, the
 *                           preview lines and the apply all come from it.
 *   assertItemChoices       every ticked id is still offered (or already done,
 *                           so a retry passes), checked before the first write.
 *   applyItemChoices        writes the ticked ones, before the template's own
 *                           apply runs. Nothing else on the pod writes them.
 *   itemsWaiting            what an apply nobody made choices for leaves: the
 *                           apply then stays unfinished, and the update offered.
 */

import { TRPCError } from "@trpc/server";
import {
  answerTemplateItems,
  applyTemplateNames,
  db,
  eq,
  isUniqueViolation,
  readTemplateNames,
  readTemplateState,
  reconcileWorkspaceFromDefinition,
  templateItemChoiceId,
  templateItemKey,
  type TemplateItemLeft,
  type WorkspaceDefinitionInput,
  rememberDeclinedItems,
  TemplateNameMovedError,
  WorkspaceIdentityConflictError,
  workspaces,
  type TemplateNameChange,
  type TemplateNamesSource,
} from "@synap/database";
import { stampAsInstalled } from "../automations/server-metadata.js";
import {
  judgeTemplateAutomation,
  type DeclaredAutomation,
} from "../automations/template-automation-row.js";
import { readMovedSchedules } from "../automations/moved-schedules.js";
import { dispatchOwed, oweEvent } from "@synap/events";
import { unfilteredAiFanoutError } from "@synap-core/types/automations";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

import {
  answerMissingAutomations,
  isSettledReach,
  readTemplateSkillReach,
  skillReachChoice,
  widenSkills,
  type SkillReach,
} from "../package-updates/skill-reach.js";

export interface TemplateItems {
  names: TemplateNameChange[];
  /** Items an accepted update does not bring by itself, with why. */
  left: LeftItem[];
  /** Skills the template lets more people or agents use, and their answer. */
  reach: Array<SkillReach & { declined: boolean }>;
  /** Ids of items that are already as the template says. */
  settled: string[];
  /** Items whose former names were not all read: their rename is not offered. */
  unread: string | null;
}

export interface LeftItem {
  /** Its tick box (`templateItemChoiceId`) and its key on the record. */
  id: string;
  key: string;
  why: TemplateItemLeft;
  label: string;
  /** An automation the space holds: a yes lets the template replace it. */
  rowId?: string;
  /** One thing a state says: what it says here. */
  now?: string;
  /** What a yes writes on the record under its key. */
  answer?: string;
  /** They were asked before and left it. */
  declined: boolean;
}

export interface SpaceTemplateItems {
  workspaceId: string;
  packageSlug: string;
  items: TemplateItems;
}

/** What the accepted re-sync would leave, by its own dry run. */
async function readLeftItems(
  workspaceId: string,
  packageSlug: string | undefined,
  definition: TemplateNamesSource,
  body: Pick<
    Parameters<typeof readTemplateItems>[0],
    "playbooks" | "automations" | "rules"
  >
): Promise<
  Pick<TemplateItems, "left" | "settled"> & { declined: Set<string> }
> {
  const none = { left: [], settled: [], declined: new Set<string>() };
  if (!packageSlug) return none;
  const [ws] = await db
    .select({ ownerId: workspaces.ownerId, settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!ws) return none;
  const report = await reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: ws.ownerId,
    definition: definition as WorkspaceDefinitionInput,
    installedByPackage: packageSlug,
    accepted: "update",
    dryRun: true,
    validateFlow: unfilteredAiFanoutError,
  });
  // A stub's report may carry none; the real one always does.
  const items = report.items ?? { held: {}, added: {}, left: {}, views: [] };
  const declined = new Set(readTemplateState(ws.settings)?.declinedItems);
  const idOf = (key: string) => templateItemChoiceId(workspaceId, key);
  const here: Record<string, string> = { ...items.held, ...items.added };
  const rowOf = new Map<string, string>();
  for (const automation of body.automations ?? []) {
    const key = templateItemKey.automation(automation);
    const { row, verdict } = await judgeTemplateAutomation({
      workspaceId,
      packageSlug,
      automation,
      playbooks: body.playbooks,
    });
    if (verdict === "theirs" || verdict === "runs-theirs") continue;
    if (["create", "replace", "same"].includes(verdict)) here[key] = "";
    else {
      items.left[key] = {
        why: verdict as TemplateItemLeft,
        label: `Automation "${automation.name}"`,
      };
      if (row) rowOf.set(key, row.id);
    }
  }
  for (const m of await readMovedSchedules({
    workspaceId,
    packageSlug,
    ...body,
  }))
    if (m.edited) {
      items.left[m.key] = { why: m.edited, label: m.label };
      rowOf.set(m.key, m.automationId);
    } else here[m.key] = "";
  for (const { key, asks } of await readAutomationEdits(
    { workspaceId, packageSlug, userId: ws.ownerId },
    body
  ))
    if (asks) items.left[key] = { why: "edited", ...asks };
    else here[key] = "";
  return {
    left: Object.entries(items.left).map(
      ([key, { why, label, now, answer }]) => ({
        id: idOf(key),
        key,
        why,
        label,
        declined: declined.has(idOf(key)),
        ...(rowOf.has(key) ? { rowId: rowOf.get(key) } : {}),
        ...(now ? { now } : {}),
        ...(answer ? { answer } : {}),
      })
    ),
    // A state that is there has its label too, once a yes took it.
    settled: Object.keys(here).flatMap((key) =>
      key.startsWith("state:")
        ? [idOf(key), idOf(key.replace("state:", "label:"))]
        : [idOf(key)]
    ),
    declined,
  };
}

/**
 * The template's rules and playbooks whose automation a person changed or
 * deleted, and the template now says otherwise (`asks`); without, there is
 * nothing to ask. Each read by the rule its applier runs.
 */
async function readAutomationEdits(
  at: { workspaceId: string; packageSlug: string; userId: string },
  body: Pick<Parameters<typeof readTemplateItems>[0], "playbooks" | "rules">
): Promise<Array<{ key: string; asks?: { label: string; answer: string } }>> {
  const out: Awaited<ReturnType<typeof readAutomationEdits>> = [];
  if (body.rules?.length) {
    const { applyTemplateRules } = await import("../rules/template-rules.js");
    for (const { key, asks } of await applyTemplateRules({
      workspaceId: at.workspaceId,
      userId: at.userId,
      templateSlug: at.packageSlug,
      rules: body.rules,
      dryRun: true,
    }))
      out.push({
        key: templateItemKey.rule(key),
        ...(asks
          ? {
              asks: {
                label:
                  asks.was === asks.says
                    ? `Rule "${asks.says}"`
                    : `Rule "${asks.was}" becomes "${asks.says}"`,
                answer: asks.answer,
              },
            }
          : {}),
      });
  }
  if (body.playbooks?.length) {
    const { findTemplatePlaybookRow, withSureFormerNames } =
      await import("../playbooks/template-playbook-names.js");
    const { planInstalledPlaybook } =
      await import("../playbooks/template-triggers.js");
    for (const element of await withSureFormerNames([...body.playbooks])) {
      const row = await findTemplatePlaybookRow({ ...at, element });
      if (!row) continue;
      const { asks } = await planInstalledPlaybook({
        row: row as unknown as Record<string, unknown>,
        templateElement: element,
        packageSlug: at.packageSlug,
        packageVersion: null,
      });
      out.push({
        key: templateItemKey.trigger((element as { name: string }).name),
        ...(asks ? { asks } : {}),
      });
    }
  }
  return out;
}

export async function readTemplateItems(input: {
  workspaceId: string;
  packageSlug: string | undefined;
  /** Layer 1's definition: the space's name, its kinds and views. */
  definition: TemplateNamesSource;
  /** Layer 2's playbooks, capabilities, automations and rules. */
  playbooks: readonly unknown[] | undefined;
  capabilities: readonly unknown[] | undefined;
  automations: readonly DeclaredAutomation[] | undefined;
  rules: readonly unknown[] | undefined;
}): Promise<TemplateItems> {
  const { declined, ...left } = await readLeftItems(
    input.workspaceId,
    input.packageSlug,
    input.definition,
    input
  );
  const reach = (
    await readTemplateSkillReach(input.workspaceId, input.capabilities)
  ).map((r) => ({ ...r, declined: declined.has(r.id) }));
  const template = { ...input.definition, playbooks: input.playbooks };
  // The template changed no name: nothing to ask, nothing to read.
  const renames = (v: unknown) =>
    !!(v as { formerNames?: unknown })?.formerNames;
  if (
    !template.formerWorkspaceNames &&
    ![template.profiles, template.views, template.playbooks].some((l) =>
      l?.some(renames)
    )
  )
    return { names: [], ...left, reach, unread: null };
  const { changes, settled, unread } = await readTemplateNames(db, {
    workspaceId: input.workspaceId,
    packageSlug: input.packageSlug,
    template,
  });
  return {
    names: changes,
    left: left.left,
    reach,
    settled: [...settled, ...left.settled],
    unread,
  };
}

/**
 * The two layers an update of `slug` applies on one space, as the apply reads
 * them: the catalog's definition (its shell removed when the space keeps its
 * own template), else `body`.
 */
export async function templateLayersFor(input: {
  slug: string;
  workspaceId: string;
  body?: Record<string, unknown>;
}): Promise<{
  overlay: boolean;
  layerOne: TemplateNamesSource & Record<string, unknown>;
  layerTwo: {
    playbooks?: unknown[];
    capabilities?: unknown[];
    automations?: DeclaredAutomation[];
    rules?: unknown[];
  } & Record<string, unknown>;
}> {
  const { resolveWorkspaceTemplate } =
    await import("../capabilities/resolve-workspace-template.js");
  const { overlayDefinitionForIdentifiedBase } =
    await import("../compose-overlay.js");
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);
  const own = ws ? (readTemplateState(ws.settings, ws)?.slug ?? null) : null;
  const overlay = own !== null && own !== input.slug;
  const resolved = await resolveWorkspaceTemplate(input.slug);
  const declared = resolved?.workspaceDefinition ?? input.body ?? {};
  return {
    overlay,
    layerOne: (overlay
      ? overlayDefinitionForIdentifiedBase(declared as never)
      : declared) as never,
    layerTwo: (resolved?.packageDefinition ?? input.body ?? {}) as never,
  };
}

/** What waits on one space for the update of `slug`. */
export async function readSpaceTemplateItems(
  slug: string,
  workspaceId: string
): Promise<SpaceTemplateItems> {
  const { layerOne, layerTwo } = await templateLayersFor({ slug, workspaceId });
  return {
    workspaceId,
    packageSlug: slug,
    items: await readTemplateItems({
      workspaceId,
      packageSlug: slug,
      definition: layerOne,
      playbooks: layerTwo.playbooks,
      capabilities: layerTwo.capabilities,
      automations: layerTwo.automations,
      rules: layerTwo.rules,
    }),
  };
}

const NOUN: Record<TemplateNameChange["what"], string> = {
  space: "Space",
  kind: "Kind",
  view: "View",
  playbook: "Playbook",
};

/** The choices the page draws, one per change the person may take. */
export function itemChoices(items: TemplateItems): PackageUpdateItemChoice[] {
  const names = items.names
    .filter((n) => n.outcome === "offered")
    .map((n) => ({
      id: n.id,
      label: `${NOUN[n.what]} "${n.from}" becomes "${n.to}"`,
      suggested: n.suggested,
      ...(n.otherSpaces
        ? {
            note: `${n.otherSpaces} other ${n.otherSpaces === 1 ? "space uses" : "spaces use"} this kind and will see the new name`,
          }
        : n.suggested
          ? n.menuFollows
            ? { note: "The menu and the opening board follow" }
            : {}
          : {
              note: n.declined
                ? "You kept the current name before"
                : "This may be a name you chose: tick it only if you want the new one",
            }),
    }));
  // Never ticked for them: each undoes a removal, or widens who reaches a type.
  const left = items.left.map((l) => ({
    id: l.id,
    label: l.label,
    suggested: false,
    note: LEFT_NOTE[l.why],
  }));
  return [...names, ...left, ...items.reach.map(skillReachChoice)];
}

const LEFT_NOTE: Record<TemplateItemLeft, string> = {
  removed: "You removed it: tick it to bring it back",
  unsure: "New, or removed by you: tick it if you want it",
  access:
    "It is already on your pod, in another space: tick it to let the people of this space use it too",
  waits: "New in the template",
  edited: "You changed it: tick it to replace yours with the template's",
  "maybe-edited":
    "It may hold your changes: tick it to replace it with the template's",
};

const isMovedSchedule = (l: LeftItem): boolean =>
  l.key.startsWith(templateItemKey.movedSchedule(""));

/** The old schedules a person's update leaves on, beside the playbook's own. */
export function schedulesLeftOn(
  items: TemplateItems,
  ticked: ReadonlySet<string>
): string[] {
  return items.left
    .filter((l) => isMovedSchedule(l) && !ticked.has(l.id))
    .map(
      (l) =>
        `Automation "${l.key.slice(templateItemKey.movedSchedule("").length)}" was changed here and stays on, beside its playbook's own schedule: both run.`
    );
}

/** What an apply without choices leaves for the person, one line each. */
export function itemsWaiting(items: TemplateItems): string[] {
  const settled = new Set(
    [
      ...items.left.filter(
        (l) =>
          l.why === "removed" ||
          // Theirs is kept, and there is nothing more to know. Not so for an
          // old schedule: kept, it runs beside the playbook's.
          (l.why === "edited" && !isMovedSchedule(l)) ||
          l.declined
      ),
      ...items.reach.filter((r) => r.declined || isSettledReach(r)),
    ].map((l) => l.id)
  );
  return itemChoices(items)
    .filter((c) => !settled.has(c.id))
    .map((c) => `Waits for your choice: ${c.label}`);
}

export const choicesMoved = (n: number): TRPCError =>
  new TRPCError({
    code: "PRECONDITION_FAILED",
    message: `${n} of the changes you ticked can no longer be made: something changed since this update was shown. Review it again. Nothing was written.`,
  });

/** Refuse, before anything is written, a ticked item that is not offered now. */
export function assertItemChoices(
  ids: readonly string[],
  spaces: readonly SpaceTemplateItems[]
): void {
  const known = new Set(
    spaces.flatMap(({ items }) => [
      ...itemChoices(items).map((c) => c.id),
      // Done already (a retry, or another person's update): nothing to write.
      ...items.settled,
    ])
  );
  const refused = ids.filter((id) => !known.has(id));
  if (refused.length > 0) throw choicesMoved(refused.length);
}

/** The ticked renames, all or none, with the facts they owe. */
async function renameTicked(
  userId: string,
  names: readonly TemplateNameChange[],
  spaceOf: ReadonlyMap<string, string>
): Promise<void> {
  if (names.length === 0) return;
  const { owed } = await applyTemplateNames(db, names, {
    userId,
    // The facts the space's and the view's own update doors owe. A kind's and
    // a playbook's update have none in the fact catalog.
    owe: async (tx, wrote) => {
      const facts = [];
      for (const n of wrote) {
        if (n.what !== "space" && n.what !== "view") continue;
        facts.push(
          await oweEvent(tx, {
            subjectType: n.what === "space" ? "workspace" : "view",
            action: "update",
            subjectId: n.rowId,
            userId,
            workspaceId: spaceOf.get(n.id) ?? null,
            data: { id: n.rowId, name: n.to },
            delivery: "full",
          })
        );
      }
      return facts;
    },
  }).catch((err: unknown) => {
    // A name taken in between reads like a moved row: review again.
    const message =
      err instanceof TemplateNameMovedError
        ? err.message
        : err instanceof WorkspaceIdentityConflictError ||
            isUniqueViolation(err)
          ? "One of the new names was just taken. Review the update again. Nothing was renamed."
          : null;
    if (message === null) throw err;
    throw new TRPCError({ code: "CONFLICT", message, cause: err });
  });
  await dispatchOwed(owed ?? []);
}

/**
 * Write the ticked changes: every rename lands, or none does. A left item is
 * answered on the space's record, which the template's own apply then reads.
 */
export async function applyItemChoices(input: {
  userId: string;
  ids: readonly string[];
  spaces: readonly SpaceTemplateItems[];
}): Promise<void> {
  assertItemChoices(input.ids, input.spaces);
  const ticked = new Set(input.ids);
  const spaceOf = new Map<string, string>();
  const names = input.spaces.flatMap(({ workspaceId, items }) =>
    items.names.filter((n) => {
      if (n.outcome !== "offered" || !ticked.has(n.id)) return false;
      spaceOf.set(n.id, workspaceId);
      return true;
    })
  );
  await renameTicked(input.userId, names, spaceOf);
  for (const { workspaceId, packageSlug, items } of input.spaces) {
    // Replaced by the template's own apply, which reads the mark.
    for (const l of items.left)
      if (l.rowId && ticked.has(l.id)) await stampAsInstalled(l.rowId);
    if (items.left.length > 0)
      await answerTemplateItems(db, {
        workspaceId,
        packageSlug,
        left: Object.fromEntries(items.left.map((l) => [l.key, l])),
        ticked: (key) => ticked.has(templateItemChoiceId(workspaceId, key)),
      });
    await answerMissingAutomations(items.reach, ticked);
    await widenSkills(items.reach, ticked);
    await rememberDeclinedItems(db, workspaceId, {
      offered: [
        ...items.names.filter((n) => n.outcome === "offered"),
        ...items.left,
        ...items.reach,
      ].map((n) => n.id),
      ticked,
    });
  }
}

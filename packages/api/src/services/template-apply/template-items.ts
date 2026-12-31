/**
 * What a template update leaves for the person to decide: a new name for an
 * item the space holds, an item they removed (or that may be), a type or a
 * skill more would be able to use, an item it takes over from another template, one it no
 * longer ships (`template-item-moves.ts`). One read, one apply:
 *
 *   readSpaceTemplateItems  what waits on one space. The page's tick boxes, the
 *                           preview lines and the apply all come from it.
 *   assertItemChoices       every ticked id is still offered (or already done,
 *                           so a retry passes), checked before the first write.
 *   applyItemChoices        writes the ticked names and moves, before the
 *                           template's own apply runs. Nothing else on the pod
 *                           writes them. archiveItemChoices runs after it.
 *   itemsWaiting            what an apply nobody made choices for leaves: the
 *                           apply then stays unfinished, and the update offered.
 */

import "./write-template-document-body.js";
import { TRPCError } from "@trpc/server";
import {
  ANOTHER_SPACE,
  ASKER_CANNOT_MOVE,
  THIS_SPACE,
} from "./other-space-words.js";
import {
  answerTemplateItems,
  applyTemplateNames,
  db,
  eq,
  inArray,
  isUniqueViolation,
  leaveOutDeletedTypes,
  leftSays,
  overriddenKeys,
  ownKind,
  readLabels,
  profiles,
  readTemplateNames,
  recordTemplateLabels,
  readTemplateState,
  reconcileWorkspaceFromDefinition,
  saidNoTo,
  saysPrint,
  templateItemChoiceId,
  templateItemKey,
  templateTextPrint,
  undatedNos,
  type TemplateItemLeft,
  type WorkspaceDefinitionInput,
  withoutAutomationsOn,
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
import { stableStringify } from "../../utils/stable-stringify.js";
import type { Context } from "../../types/context.js";
import type { PackageUpdateItemChoice } from "@synap-core/types/package-updates";

import { packageUpdateRefusal } from "../package-updates/refusals.js";
import { fieldList } from "../package-updates/space-update-preview-rows.js";
import {
  answerMissingAutomations,
  askedOf,
  opensEverywhere,
  readTemplateSkillReach,
  skillReachChoice,
  widenSkills,
  type SkillReach,
} from "../package-updates/skill-reach.js";
import {
  adminAsks,
  reachesOthers,
  saidNo,
  takenByYes,
  withReaders,
  type AdminAsk,
} from "../package-updates/admin-asks.js";
import {
  planItemMoves,
  refusalOf,
  withoutItsSpace,
  planRemovedItems,
  takeOverItem,
  withoutItemsElsewhere,
  type RemovedTemplateItem,
  type TemplateItemDouble,
  type TemplateItemMove,
} from "./template-item-moves.js";

export interface TemplateItems {
  names: TemplateNameChange[];
  /** Items an accepted update does not bring by itself, with why. */
  left: LeftItem[];
  /** Skills the template lets more people or agents use, and their answer. */
  reach: Array<SkillReach & { declined?: boolean }>;
  moves: TemplateItemMove[];
  removed: RemovedTemplateItem[];
  /** Views that cannot be moved: a second copy is made here. */
  doubles: TemplateItemDouble[];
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
  /** See `TemplateItemsSeen.left`. */
  says?: string;
  plain?: string;
  was?: "removed" | "unsure";
  /** A yes changes what other spaces read too, or may. */
  shared?: true;
  /** What a tick does, when the reason alone would say it wrong. */
  note?: string;
  /** They were asked before and left it. */
  declined?: boolean;
}

export interface SpaceTemplateItems {
  workspaceId: string;
  packageSlug: string;
  items: TemplateItems;
}

/**
 * What the accepted re-sync would leave, by its own dry run. It gets the
 * template as the apply does: without the items that wait in another one.
 */
async function readLeftItems(
  workspaceId: string,
  packageSlug: string | undefined,
  definition: TemplateNamesSource,
  body: Pick<
    Parameters<typeof readTemplateItems>[0],
    "playbooks" | "automations" | "rules" | "userId"
  >
): Promise<Pick<TemplateItems, "left" | "settled">> {
  const none = { left: [], settled: [] };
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
    ...(body.userId ? { reader: body.userId } : {}),
    definition: definition as WorkspaceDefinitionInput,
    installedByPackage: packageSlug,
    accepted: "update",
    dryRun: true,
    movedViewsChecked: true,
    validateFlow: unfilteredAiFanoutError,
  });
  // A stub's report may carry none; the real one always does.
  const items = report.items ?? { held: {}, added: {}, left: {}, views: [] };
  const idOf = (key: string) => templateItemChoiceId(workspaceId, key);
  const here: Record<string, string> = { ...items.held, ...items.added };
  const rowOf = new Map<string, string>();
  // One on a deleted type is asked about once the type is back.
  const { types } = await leaveOutDeletedTypes(db, {
    definition: definition as WorkspaceDefinitionInput,
    workspaceId,
    userId: body.userId ?? ws.ownerId,
  });
  const { kept } = withoutAutomationsOn(body.automations ?? [], types);
  for (const automation of kept) {
    const key = templateItemKey.automation(automation);
    const { row, verdict } = await judgeTemplateAutomation({
      workspaceId,
      packageSlug,
      automation,
      playbooks: body.playbooks,
      beforeUpdate: true,
    });
    // One they archived or deleted stays away, with no question.
    if (["theirs", "runs-theirs", "removed"].includes(verdict)) continue;
    if (["create", "replace", "same"].includes(verdict)) here[key] = "";
    else {
      items.left[key] = {
        why: verdict as TemplateItemLeft,
        label: `Automation "${automation.name}"`,
        says: templateTextPrint(stableStringify(automation)),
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
  const noteOfKey = new Map<string, string>();
  for (const { key, asks } of await readAutomationEdits(
    { workspaceId, packageSlug, userId: ws.ownerId },
    body
  ))
    if (asks) {
      const { note, ...ask } = asks;
      items.left[key] = { why: "edited", ...ask };
      if (note) noteOfKey.set(key, note);
    } else here[key] = "";
  return {
    left: Object.entries(items.left).map(
      ([key, { why, label, now, answer, shared, says, plain, was }]) => ({
        id: idOf(key),
        key,
        why,
        label,
        ...(rowOf.has(key) ? { rowId: rowOf.get(key) } : {}),
        ...(now ? { now } : {}),
        ...(answer ? { answer } : {}),
        ...(shared ? { shared } : {}),
        ...(says ? { says } : {}),
        ...(plain ? { plain } : {}),
        ...(was ? { was } : {}),
        ...(noteOfKey.has(key) ? { note: noteOfKey.get(key)! } : {}),
      })
    ),
    // A state that is there has its label too, once a yes took it.
    settled: Object.keys(here).flatMap((key) =>
      key.startsWith("state:")
        ? [idOf(key), idOf(key.replace("state:", "label:"))]
        : [idOf(key)]
    ),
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
): Promise<
  Array<{
    key: string;
    asks?: { label: string; answer: string; note?: string };
  }>
> {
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
  /** The template's `removedItems`. */
  removedItems?: unknown;
  /** Who would take the changes: a move they may not make is said as such. */
  userId?: string;
}): Promise<TemplateItems> {
  const template = { ...input.definition, playbooks: input.playbooks };
  const { workspaceId, packageSlug } = input;
  // The template changed no name and moved nothing: nothing to ask, nothing to read.
  const renames = (v: unknown) => {
    const e = v as { formerNames?: unknown; movedFrom?: unknown } | null;
    return !!(e?.formerNames || e?.movedFrom);
  };
  const [ws] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const state = readTemplateState(ws?.settings);
  const named =
    !!template.formerWorkspaceNames ||
    !!template.formerBentoNames ||
    // An overlay's override renames what holds the base's name.
    overriddenKeys(template.overrides).length > 0 ||
    // A label names an item in the pod's language, or gives its word back
    // when the language changes (`template-labels.ts`): of this template, the
    // space's own, or an extension of it.
    !!readLabels(template.labels) ||
    !!readLabels(state?.labels) ||
    !!state?.packs?.some((p) => !!p.labels) ||
    [template.profiles, template.views, template.playbooks].some((l) =>
      l?.some(renames)
    );
  const names = {
    changes: [] as TemplateNameChange[],
    settled: [] as string[],
    unread: null as string | null,
  };
  if (named) {
    Object.assign(
      names,
      await readTemplateNames(db, { workspaceId, packageSlug, template })
    );
  }
  const moved = await planItemMoves(
    {
      workspaceId,
      packageSlug,
      playbooks: input.playbooks,
      views: template.views,
    },
    input.userId
  );
  const gone =
    input.removedItems && packageSlug
      ? await planRemovedItems({
          workspaceId,
          packageSlug,
          removedItems: input.removedItems,
        })
      : { removed: [], settled: [] };
  const left = await readLeftItems(
    workspaceId,
    packageSlug,
    withoutItemsElsewhere(input.definition, moved.moves),
    {
      ...withoutItemsElsewhere(
        { playbooks: input.playbooks, automations: input.automations },
        moved.moves
      ),
      rules: input.rules,
      userId: input.userId,
    }
  );
  const reach = await askedOf(
    await readTemplateSkillReach(workspaceId, input.capabilities),
    input.userId
  );
  return withTheirNos(state?.declinedItems ?? [], {
    names: names.changes,
    left: left.left,
    reach,
    moves: moved.moves,
    removed: gone.removed,
    doubles: moved.doubles,
    settled: [
      ...names.settled,
      ...left.settled,
      ...moved.settled,
      ...gone.settled,
    ],
    unread: names.unread,
  });
}

/** What the template says of each change offered, by list: a no is said to it. */
const SAYS = {
  names: (n: TemplateNameChange) => saysPrint(n.to),
  left: (l: LeftItem) => leftSays(l),
  reach: (r: SkillReach) => saysPrint(r.label),
  moves: (m: TemplateItemMove) => saysPrint(m.to),
  own: (a: TemplateItemMove["own"][number]) => saysPrint(a.name),
  removed: (r: RemovedTemplateItem) => saysPrint(r.name),
};

/** Every change offered, with what the template says of it. */
const offeredOf = (
  items: TemplateItems
): Array<{ id: string; says: string }> => {
  const of = <T extends { id: string }>(list: T[], says: (i: T) => string) =>
    list.map((i) => ({ id: i.id, says: says(i) }));
  return [
    ...of(
      items.names.filter((n) => n.outcome === "offered"),
      SAYS.names
    ),
    ...of(items.left, SAYS.left),
    ...of(items.reach, SAYS.reach),
    ...of(
      items.moves.filter((m) => m.refused === null),
      SAYS.moves
    ),
    ...of(
      items.moves.flatMap((m) =>
        m.own.filter((a) => a.refused === null && !a.unseen)
      ),
      SAYS.own
    ),
    ...of(
      items.removed.filter((r) => r.state === "offer"),
      SAYS.removed
    ),
  ];
};

/** Marks each change they said no to, while the template says the same. */
function withTheirNos(
  nos: readonly string[],
  items: TemplateItems
): TemplateItems {
  const no = new Set(
    offeredOf(items)
      .filter(({ id, says }) => saidNoTo(nos, id, says))
      .map(({ id }) => id)
  );
  const mark = <T extends { id: string }>(list: T[]): T[] =>
    list.map((i) => ({ ...i, declined: no.has(i.id) }));
  return {
    ...items,
    names: mark(items.names),
    left: mark(items.left),
    reach: mark(items.reach),
    moves: mark(items.moves).map((m) => ({ ...m, own: mark(m.own) })),
    removed: mark(items.removed),
  };
}

/**
 * Give each no said before its value was kept the value of today, once, at a
 * start: from then on a change of the template opens the line again. A space
 * with a template that does not resolve now waits for the next start.
 */
export async function dateOldNos(space: {
  id: string;
  ownerId: string;
  settings: unknown;
}): Promise<number> {
  const undated = new Set(
    undatedNos(readTemplateState(space.settings)?.declinedItems ?? [])
  );
  if (undated.size === 0) return 0;
  const { templateSlugsOf } = await import("../template-health.js");
  const { resolveWorkspaceTemplate } =
    await import("../capabilities/resolve-workspace-template.js");
  const today = new Map<string, string>();
  for (const slug of templateSlugsOf(space.settings)) {
    if (!(await resolveWorkspaceTemplate(slug))) return 0;
    const { items } = await readSpaceTemplateItems(
      slug,
      space.id,
      space.ownerId
    );
    for (const { id, says } of offeredOf(items)) today.set(id, says);
  }
  await rememberDeclinedItems(db, space.id, {
    // Not offered today: nothing to have said no to. Offered later, it opens.
    offered: [...undated].map((id) => ({ id, says: today.get(id) ?? "" })),
    ticked: new Set(),
  });
  return undated.size;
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
    removedItems?: unknown;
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
  workspaceId: string,
  userId: string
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
      removedItems: layerTwo.removedItems,
      userId,
    }),
  };
}

type ListOf<K extends keyof TemplateItems> =
  TemplateItems[K] extends ReadonlyArray<infer T> ? T : never;

/**
 * The changes known to stay in one space, by the list that holds them: only
 * these are its owner's. A list, or an item, not said here is a pod admin's,
 * so a new kind of choice is never an owner's by default.
 */
const STAYS_IN_SPACE: {
  [K in keyof TemplateItems]?: (
    item: ListOf<K>,
    ownKinds: ReadonlySet<string>,
    here: { workspaceId: string; ownerId: string }
  ) => boolean;
} = {
  names: (n, ownKinds) =>
    n.outcome !== "offered" ||
    n.what === "space" ||
    n.what === "view" ||
    n.what === "playbook" ||
    ownKinds.has(n.rowId),
  // Asked, and only about this space. "access" lets the space read more, and a
  // reason not said here is an admin's.
  left: (l) =>
    !l.shared &&
    ["removed", "unsure", "edited", "maybe-edited", "waits"].includes(l.why),
  // What leaves a space is its owner's alone to give: a skill that lives here,
  // with its tools. Any other line lets more people or agents in: an admin's.
  // A person's own skill is that person's to open, whichever way.
  reach: (r, _ownKinds, { workspaceId, ownerId }) =>
    "set" in r &&
    (r.person === null
      ? opensEverywhere(r) && r.home === workspaceId
      : r.person === ownerId &&
        (!opensEverywhere(r) || r.home === null || r.home === workspaceId)),
  moves: () => true,
  removed: () => true,
  doubles: () => true,
};
/** Facts about the items, not changes a person takes. */
const NOT_CHOICES: ReadonlySet<string> = new Set<keyof TemplateItems>([
  "settled",
  "unread",
]);

/**
 * What the owner of one space may take of it: every change but what other
 * spaces read, or what lets more people in. Those are a pod admin's.
 */
export async function ownItems(
  items: TemplateItems,
  workspaceId: string,
  ownerId: string
): Promise<{
  items: TemplateItems;
  /** What nobody touched. The kinds are said by the re-sync (`heldForAdmin`). */
  forAdmin: string[];
  /** What somebody of the space touched, or may have: each has its own box. */
  asks: AdminAsk[];
  /** The changes left to a pod admin, and nothing else. */
  shared: TemplateItems;
}> {
  const kinds = items.names.filter(
    (n) => n.what === "kind" && n.outcome === "offered"
  );
  const own = new Set(
    kinds.length === 0
      ? []
      : (
          await db
            .select({
              id: profiles.id,
              scope: profiles.scope,
              workspaceId: profiles.workspaceId,
              entityScope: profiles.entityScope,
            })
            .from(profiles)
            .where(
              inArray(
                profiles.id,
                kinds.map((k) => k.rowId)
              )
            )
        )
          .filter((k) => ownKind(k, workspaceId))
          .map((k) => k.id)
  );
  const mine: Record<string, unknown> = { ...items };
  const shared: Record<string, unknown> = { ...items, settled: [] };
  const forAdmin: string[] = [];
  for (const [list, all] of Object.entries(items)) {
    if (NOT_CHOICES.has(list) || !Array.isArray(all)) continue;
    const stays = STAYS_IN_SPACE[list as keyof TemplateItems] as
      | ((
          item: unknown,
          ownKinds: ReadonlySet<string>,
          here: { workspaceId: string; ownerId: string }
        ) => boolean)
      | undefined;
    const theirs = all.filter(
      (item) => !stays?.(item, own, { workspaceId, ownerId })
    );
    mine[list] = all.filter((item) => !theirs.includes(item));
    shared[list] = theirs;
  }
  const theirs = shared as unknown as TemplateItems;
  // One that leaves another space is that owner's, and another person's own is
  // that person's: nobody answers it here.
  theirs.reach = theirs.reach.filter(
    (r) =>
      !("set" in r) ||
      (r.person === null && !(opensEverywhere(r) && r.home !== null))
  );
  const taken = new Set(takenByYes(theirs));
  // The use of another space's type is said by the pass itself, by its name.
  forAdmin.push(
    ...[...theirs.names, ...theirs.left]
      .filter(
        // The use of another space's type is said by the pass, by its name.
        (item) =>
          taken.has(item.id) && !("why" in item && item.why === "access")
      )
      .map(adminLine)
  );
  return {
    items: mine as unknown as TemplateItems,
    forAdmin,
    asks: await withReaders(adminAsks(theirs, workspaceId), workspaceId),
    shared: theirs,
  };
}

/** One change left to a pod admin, as they read it. */
function adminLine(item: {
  from?: string;
  to?: string;
  label?: string;
}): string {
  if (item.label) return item.label;
  return item.from && item.to
    ? `Kind "${item.from}" becomes "${item.to}"`
    : "A change that reaches beyond this space";
}

const NOUN: Record<TemplateNameChange["what"], string> = {
  space: "Space",
  kind: "Kind",
  view: "View",
  playbook: "Playbook",
};

const noteOf = (sentences: string[]): { note?: string } =>
  sentences.length > 0
    ? { note: sentences.map((s) => s.replace(/\.$/, "")).join(". ") }
    : {};

/** What a move does beside moving the item, in the order it matters. */
function moveNotes(m: TemplateItemMove): string[] {
  const names = (list: string[]) => list.map((n) => `"${n}"`).join(", ");
  return [
    ...(m.brings.length > 0
      ? [`Its automations come too: ${names(m.brings)}`]
      : []),
    ...m.own
      .filter((a) => a.refused !== null)
      .map(
        (a) =>
          `Your automation "${a.name}" stays in ${m.fromSpaceName}: ${a.refused}`
      ),
    ...m.warnings,
    ...(m.what === "playbook" && m.fromSpaceName
      ? [`Its past runs stay in ${m.fromSpaceName}`]
      : []),
    ...(m.updates.length > 0 ? [`Also updated: ${fieldList(m.updates)}`] : []),
    ...(m.keeps.length > 0 ? [`Your changes kept: ${fieldList(m.keeps)}`] : []),
  ];
}

/** The choices the page draws, one per change the person may take. */
export function itemChoices(items: TemplateItems): PackageUpdateItemChoice[] {
  return [
    ...items.names
      .filter((n) => n.outcome === "offered")
      .map((n) => ({
        id: n.id,
        label: `${NOUN[n.what]} "${n.from}" becomes "${n.to}"`,
        suggested: n.suggested,
        ...saidNo(n),
        ...(n.sameName || n.otherSpaces
          ? noteOf([
              ...(n.sameName
                ? [`You already have a type called "${n.to}"`]
                : []),
              ...(n.otherSpaces
                ? [
                    `${n.otherSpaces} other ${n.otherSpaces === 1 ? "space uses" : "spaces use"} this kind and will see the new name`,
                  ]
                : []),
            ])
          : n.suggested
            ? n.menuFollows
              ? { note: "The menu and the opening board follow" }
              : {}
            : {
                note: n.declined
                  ? "You kept the current name before"
                  : "This may be a name you chose: tick it only if you want the new one",
              }),
      })),
    // Never ticked for them: each undoes a removal, or widens who reaches a type.
    ...items.left.map((l) => ({
      id: l.id,
      label: l.label,
      suggested: false,
      note:
        l.note ??
        (l.why === "access" && l.was === "removed"
          ? "Given up here: tick it to use it again"
          : LEFT_NOTE[l.why]),
      ...reachesOthers(l),
      ...saidNo(l),
    })),
    ...items.reach.map((r) => ({
      ...skillReachChoice(r),
      // Opened everywhere, its note says what that does.
      ...(opensEverywhere(r) || ("set" in r && r.person !== null)
        ? {}
        : { reachesOthers: true as const }),
      ...saidNo(r),
    })),
    ...items.moves
      .filter((m) => m.refused === null)
      .flatMap((m) => [
        {
          id: m.id,
          label: `${NOUN[m.what]} "${m.from}" comes here from ${m.fromSpaceName}${m.to === m.from ? "" : `, and becomes "${m.to}"`}`,
          // It leaves a space the person may still use it in: their call.
          suggested: false,
          ...saidNo(m),
          ...noteOf(moveNotes(m)),
        },
        ...m.own
          .filter((a) => a.refused === null)
          .map((a) => ({
            id: a.id,
            label: `Your automation "${a.name}" comes with "${m.from}"`,
            suggested: false,
            ...saidNo(a),
            ...noteOf([
              `Not ticked, it stays in ${m.fromSpaceName} and keeps running the playbook from there`,
              ...a.warnings,
            ]),
          })),
      ]),
    ...items.removed
      .filter((r) => r.state === "offer")
      .map((r) => ({
        id: r.id,
        label: `Archive the playbook "${r.name}": the template no longer has it`,
        suggested: false,
        ...saidNo(r),
      })),
  ];
}

const LEFT_NOTE: Record<TemplateItemLeft, string> = {
  deleted:
    "Removed on this pod. A yes brings it back, also in the spaces that used it",
  removed: "Removed here: tick it to bring it back",
  unsure: "New, or removed here: tick it if you want it",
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

const seenBoxes = (sent: {
  acceptItems?: readonly string[];
  shownItems?: readonly string[];
}): ReadonlySet<string> =>
  new Set([...(sent.shownItems ?? []), ...(sent.acceptItems ?? [])]);

/**
 * What a person answered of it: the boxes that were on their page, and the
 * ticked ones. The rest is not a no: `itemsWaiting` says what is still open.
 */
export function answeredItems(
  items: TemplateItems,
  sent: { acceptItems?: readonly string[]; shownItems?: readonly string[] }
): TemplateItems {
  const seen = seenBoxes(sent);
  const of = <I extends { id: string }>(list: I[]) =>
    list.filter((i) => seen.has(i.id));
  return {
    ...items,
    names: of(items.names),
    left: of(items.left),
    reach: of(items.reach),
    // A move keeps every automation it could take: what nobody ticked stays.
    moves: items.moves
      .filter((m) => seen.has(m.id) || of(m.own).length > 0)
      .map((m) => ({
        ...m,
        own: m.own.map((a) =>
          seen.has(a.id) ? a : { ...a, unseen: true as const }
        ),
      })),
    removed: of(items.removed),
  };
}

/** Throws when a ticked box was not on the page that sent it. */
export function assertShown(sent: {
  acceptItems?: readonly string[];
  shownItems?: readonly string[];
}): void {
  if (!sent.shownItems) return;
  const shown = new Set(sent.shownItems);
  const unseen = (sent.acceptItems ?? []).filter((id) => !shown.has(id));
  if (unseen.length > 0) throw choicesMoved(unseen.length);
}

const forAll = (m: TemplateItemMove): TemplateItemMove =>
  m.stays
    ? { ...m, fromSpaceName: THIS_SPACE }
    : withoutItsSpace(m, ANOTHER_SPACE);

/** The items in words any reader may have, whichever spaces they are in. */
export const forAnyReader = (items: TemplateItems): TemplateItems => ({
  ...items,
  moves: items.moves.map((m) => ({
    ...forAll(m),
    refused: m.refused && ASKER_CANNOT_MOVE,
  })),
  doubles: items.doubles.map((d) => ({ ...d, spaceName: ANOTHER_SPACE })),
});

/**
 * The questions still open for the reader: ONLY boxes the page draws
 * (`itemChoices`), so an update never waits on something nobody can answer.
 * `sent` is what their page showed; without it, nobody was asked yet.
 */
export function itemsWaiting(
  items: TemplateItems,
  sent: Parameters<typeof answeredItems>[1] = {}
): string[] {
  const seen = seenBoxes(sent);
  const settled = new Set(
    items.left
      .filter(
        (l) =>
          l.why === "removed" ||
          // Theirs is kept, and there is nothing more to know. Not so for an
          // old schedule: kept, it runs beside the playbook's.
          (l.why === "edited" && !isMovedSchedule(l))
      )
      .map((l) => l.id)
  );
  return itemChoices({
    ...items,
    // An automation is asked with its move and never waits alone: without a
    // tick it stays where it is, and keeps running. These lines are kept on
    // the space, for all its people: not the other space's words.
    moves: items.moves.map((m) => ({ ...forAll(m), own: [] })),
    // One it no longer ships stays as it is: nothing waits on that.
    removed: [],
  })
    .filter((c) => !c.saidNo && !settled.has(c.id) && !seen.has(c.id))
    .map((c) => `Waits for your choice: ${c.label}`);
}

/**
 * What cannot come from another space: told, and nothing waits on it. An
 * approved request keeps it, for others: the page has the reason.
 */
export const movesRefused = (items: TemplateItems): string[] =>
  forAnyReader(items).moves.flatMap((m) =>
    m.refused === null
      ? []
      : [`"${m.from}" cannot come from ${m.fromSpaceName}: ${m.refused}`]
  );

export const choicesMoved = (n: number): TRPCError =>
  packageUpdateRefusal(
    "PRECONDITION_FAILED",
    "PAGE_OUT_OF_DATE",
    `${n} of the changes you ticked can no longer be made: something changed since this update was shown. Review it again. Nothing was written.`
  );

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
 * A first install's names: what an update would tick for the person
 * (`suggested`), given at once. On a pod whose content language the template
 * labels, the items it just made take their labels there
 * (`template-labels.ts`); a name the person gave, one other spaces would see
 * or one already taken stays as it is, offered by the next update. Runs once
 * layer 2 made the playbooks. The space's own template's labels are recorded
 * on it first, so its extensions know them.
 */
export async function giveFirstInstallNames(input: {
  workspaceId: string;
  packageSlug: string;
  userId: string;
  /** Layer 1's definition with layer 2's playbooks. */
  template: TemplateNamesSource;
}): Promise<TemplateNameChange[]> {
  const { workspaceId, packageSlug, userId, template } = input;
  const [ws] = await db
    .select({ settings: workspaces.settings })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (readTemplateState(ws?.settings)?.slug === packageSlug)
    await recordTemplateLabels(db, workspaceId, template.labels);
  const names = await readTemplateNames(db, {
    workspaceId,
    packageSlug,
    template,
  });
  const given = names.changes.filter(
    (n) => n.outcome === "offered" && n.suggested
  );
  await renameTicked(
    userId,
    given,
    new Map(given.map((n) => [n.id, workspaceId]))
  );
  return given;
}

/**
 * Write the ticked names and moves. Every rename lands, or none does. A left
 * item is answered on the space's record, which the template's own apply then
 * reads. The
 * moves then run one by one: one the pod refuses after all leaves the rest
 * done. `warnings`: what the person must know after it (an approval that
 * lapsed). `stayed`: the spaces a ticked move did not reach, still asked.
 */
export async function applyItemChoices(input: {
  userId: string;
  ids: readonly string[];
  spaces: readonly SpaceTemplateItems[];
}): Promise<{ warnings: string[]; stayed: ReadonlySet<string> }> {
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
    await widenSkills(input.userId, items.reach, ticked);
    await rememberDeclinedItems(db, workspaceId, {
      offered: offeredOf(items),
      ticked,
    });
  }
  const warnings: string[] = [];
  const stayed = new Set<string>();
  for (const { workspaceId, packageSlug, items } of input.spaces)
    for (const move of items.moves) {
      if (!ticked.has(move.id) || move.refused !== null) continue;
      try {
        warnings.push(
          ...(await takeOverItem(move, {
            workspaceId,
            packageSlug,
            userId: input.userId,
            ticked,
          }))
        );
      } catch (err) {
        // It changed since `assertMovable`. The rest is written: say so.
        if (!(err instanceof TRPCError)) throw err;
        stayed.add(workspaceId);
        warnings.push(
          `"${move.from}" did not come here, and stays in ${move.fromSpaceName}: ${err.message} The other changes you ticked were made.`
        );
      }
    }
  return { warnings, stayed };
}

/** Throws when the pod would refuse a ticked move. Before the first write. */
export async function assertMovable(
  userId: string,
  spaces: readonly SpaceTemplateItems[],
  ticked: ReadonlySet<string>
): Promise<void> {
  for (const { workspaceId, items } of spaces)
    for (const move of items.moves) {
      if (!ticked.has(move.id)) continue;
      const refused = await refusalOf(move, { workspaceId, userId, ticked });
      if (refused !== null)
        throw packageUpdateRefusal(
          "CONFLICT",
          "CANNOT_OPEN",
          `"${move.from}" cannot come here as you ticked it: ${refused} Nothing was written.`
        );
    }
}

/**
 * Archive the ticked playbooks the template no longer has, through the
 * governed door, once the template's own apply stopped naming them. One edited
 * since is left.
 */
export async function archiveItemChoices(input: {
  userId: string;
  ids: readonly string[];
  spaces: readonly SpaceTemplateItems[];
}): Promise<void> {
  const ticked = new Set(input.ids);
  for (const { workspaceId, items } of input.spaces)
    for (const item of items.removed) {
      if (item.state !== "offer" || !ticked.has(item.id)) continue;
      const { playbooksRouter } = await import("../../routers/playbooks.js");
      await playbooksRouter
        .createCaller({
          db,
          authenticated: true,
          userId: input.userId,
          workspaceId,
        } as unknown as Context)
        .archive({
          id: item.rowId,
          reasoning: "The template no longer has it",
        });
    }
}

/**
 * A template's Home arrives with its update.
 *
 * A template DECLARES a Home (`layoutConfig.primarySurface`: a view, a cell, a
 * url, an app, or a page it ships, `{kind: "document", documentSlug}`, founder
 * 29 Dec 2026; a cell may be one the template ships itself). It is applied
 * AFTER layer two, and only when what it points at is really there, on a
 * create and on an update alike (it used to be set on create alone, before its
 * cell existed). What was GIVEN is on the template's record
 * (`START_HOME_KEY`, the identity of the Home it last gave), so the rule is:
 *
 *   - the space's Home is the one this template gave → replaced by the new one;
 *   - no Home, and this template never gave one → set;
 *   - anything else (the person chose another, or cleared the template's) →
 *     theirs is kept, and the declared one is OFFERED in the Home picker.
 *
 * Only the template that IS the space (its identity) sets or replaces. An
 * extension (a pack composed onto the space) only ever OFFERS its Home, unless
 * it OVERRIDES it (`overrides: [{ key: home }]`, `template-overrides.ts`): then
 * the Home is the extension's to give, the base's counts as one it gave, and
 * the base's own updates only offer theirs. The person's choice still wins.
 *
 * A space whose record lists no Home (installed before this entry) cannot say
 * "cleared" from "never had one": it reads as never had one.
 *
 * The preview (`planTemplateHome`, no write) and the apply are one function, so
 * what the person reads is what runs.
 */
import {
  db,
  and,
  eq,
  isNull,
  readTemplateState,
  liveLinkWhere,
  overriddenByPacks,
  overriddenKeys,
  HOME_OVERRIDE,
  resolveWorkspacePrimarySurface,
  setTemplateGivenValue,
  templateDocumentsOfSpace,
  START_HOME_KEY,
  type TemplateGiven,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
} from "@synap/database";
import {
  cellInstances,
  documents,
  links,
  views,
  widgetDefinitions,
  workspaces,
} from "@synap/database/schema";
import { sql as drizzleSql } from "drizzle-orm";
import { humanizeToken } from "@synap-core/types/vocabulary";

import { packageCellTypeKey } from "../cells/install-cell-from-definition.js";
import { homeChoiceOfStartPage } from "../workspace-start-page.js";
import { setScopeHome, type ScopeHomeChoice } from "../surfaces/scope-home.js";
import type { SurfaceAnchor } from "@synap-core/types/surfaces";

export type TemplateHomePlan =
  | { act: "none" }
  | { act: "same"; identity: string }
  | {
      act: "set" | "replace" | "offer";
      choice: NonNullable<ScopeHomeChoice>;
      /** What the Home opens on, as a person reads it. */
      name: string;
      /** Offered because the template is an extension, not the space's own. */
      extension?: true;
    };

/** The identity a Home choice has on the record. Null: not known before it is made. */
function identityOfChoice(choice: NonNullable<ScopeHomeChoice>): string | null {
  switch (choice.kind) {
    case "view":
      return `view:${choice.viewId}`;
    case "document":
      return `document:${choice.documentId}`;
    case "cell":
      return `cell:${choice.cellKey}`;
    default:
      return null; // a link is a document made when it is set
  }
}

/**
 * Whose look wins, for a space's Home, a kind's page
 * (`template-kind-pages.ts`) and a playbook's own page
 * (`playbooks/playbook-page.ts`): the one the template gave gives way to its
 * new one; nothing there and nothing ever given is set; anything else is what
 * a person chose, or took off, and stays. Identities; null = none. Asked only
 * when the declared look is not already the one there.
 */
export function givenLookAct(
  now: string | null,
  gave: string | null
): "set" | "replace" | "offer" {
  if (gave !== null && now === gave) return "replace";
  if (now === null && gave === null) return "set";
  return "offer";
}

/**
 * The same rule when the template no longer declares the look it gave (a
 * kind's page, a playbook's own page): the one it gave is taken back; where
 * the person's own stands by now, only the record is forgotten.
 */
export function droppedLookAct(
  now: string | null,
  gave: string
): "take-back" | "forget" {
  return now === gave ? "take-back" : "forget";
}

/**
 * What an object opens on now (its `detail` slot), by the same identity; null
 * when it has none. A space holds one at most; a playbook may hold several,
 * which is never the one look a template gave.
 */
export async function detailLookIdentity(
  anchor: Pick<SurfaceAnchor, "kind" | "id">
): Promise<string | null> {
  return (await detailLook(anchor))?.identity ?? null;
}

/** The same look, with the space its cell was placed in (`cellSpace`). */
export async function detailLook(
  anchor: Pick<SurfaceAnchor, "kind" | "id">
): Promise<{ identity: string; cellSpace?: string | null } | null> {
  const looks = await db
    .select({ toType: links.toType, toId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, anchor.kind),
        eq(links.fromId, anchor.id),
        eq(links.linkType, "attaches"),
        drizzleSql`${links.metadata}->>'slot' = 'detail'`,
        liveLinkWhere()
      )
    )
    .limit(2);
  if (looks.length > 1) return { identity: "several" };
  const home = looks[0];
  if (!home) return null;
  if (home.toType === "cell_instance") {
    const [cell] = await db
      .select({
        cellType: cellInstances.cellType,
        cellSpace: cellInstances.workspaceId,
      })
      .from(cellInstances)
      .where(eq(cellInstances.id, home.toId))
      .limit(1);
    return cell
      ? { identity: `cell:${cell.cellType}`, cellSpace: cell.cellSpace }
      : { identity: `cell_instance:${home.toId}` };
  }
  return { identity: `${home.toType}:${home.toId}` };
}

/**
 * The Home the definition declares, when what it points at is in the space:
 * a view it holds, a cell this template ships that is installed, a page it
 * ships that is live in the space (else its fallback view). Null: none
 * declared, or not there (never a Home pointing at nothing).
 */
async function declaredHere(
  definition: WorkspaceDefinitionInput,
  workspaceId: string,
  shipped: ReadonlySet<string>
): Promise<{ choice: NonNullable<ScopeHomeChoice>; name: string } | null> {
  const authored = definition.layoutConfig?.primarySurface;
  if (!authored) return null;
  const rows = await db
    .select({
      id: views.id,
      name: views.name,
      slug: drizzleSql<string | null>`${views.config}->>'slug'`,
    })
    .from(views)
    .where(eq(views.workspaceId, workspaceId));
  // A page Home: the template's LIVE documents of the space, by slug (one the
  // person deleted is not brought back as the Home).
  const pages: Record<string, string> = {};
  if (authored.kind === "document")
    for (const [slug, row] of await templateDocumentsOfSpace(db, workspaceId))
      if (row.live) pages[slug] = row.id;
  let resolved;
  try {
    resolved = resolveWorkspacePrimarySurface(
      authored,
      rows.map((v) => ({
        id: v.id,
        name: v.name,
        ...(typeof v.slug === "string" ? { slug: v.slug } : {}),
      })),
      pages
    );
  } catch {
    return null; // a view the space does not hold, or holds twice
  }
  const choice = homeChoiceOfStartPage(resolved);
  if (!choice) return null;
  if (choice.kind === "view") {
    const view = rows.find((v) => v.id === choice.viewId);
    return view ? { choice, name: view.name } : null;
  }
  if (choice.kind === "cell") {
    if (shipped.has(choice.cellKey)) {
      // Its install failed: no Home on a missing cell.
      if (!(await cellInstalled(workspaceId, choice.cellKey))) return null;
    }
    return { choice, name: humanizeToken(choice.cellKey.split(":").pop()!) };
  }
  if (choice.kind === "link")
    return { choice, name: choice.title || choice.url || choice.appId || "" };
  // A page: named by its title, and only when it is there.
  const [page] = await db
    .select({ title: documents.title })
    .from(documents)
    .where(
      and(eq(documents.id, choice.documentId), isNull(documents.deletedAt))
    )
    .limit(1);
  return page ? { choice, name: choice.title || page.title || "" } : null;
}

/** Is this cell in the space (so a look on it would not open blank)? */
export async function cellInstalled(
  workspaceId: string,
  cellKey: string
): Promise<boolean> {
  const [cell] = await db
    .select({ id: widgetDefinitions.id })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.workspaceId, workspaceId),
        eq(widgetDefinitions.typeKey, cellKey),
        eq(widgetDefinitions.isActive, true)
      )
    )
    .limit(1);
  return !!cell;
}

/** What the update would do with the Home. Writes nothing. */
export async function planTemplateHome(input: {
  workspaceId: string;
  packageSlug?: string;
  definition: WorkspaceDefinitionInput;
  /** The `cell:<slug>:<key>` of every cell the template ships. */
  shipped?: ReadonlySet<string>;
}): Promise<TemplateHomePlan> {
  const declared = await declaredHere(
    input.definition,
    input.workspaceId,
    input.shipped ?? new Set()
  );
  if (!declared) return { act: "none" };
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId))
    .limit(1);
  const gaveOf = (slug: string | null | undefined): string | null => {
    const record: TemplateGiven | undefined = slug
      ? (ws?.settings as WorkspaceSettings | null)?.templateGiven?.[slug]
      : undefined;
    return record?.given[START_HOME_KEY] || null;
  };
  const gave = gaveOf(input.packageSlug);
  const now = await detailLookIdentity({
    kind: "workspace",
    id: input.workspaceId,
  });
  const next = identityOfChoice(declared.choice);
  if (now !== null && now === next) return { act: "same", identity: now };
  const { choice, name } = declared;
  // A space with no identity yet is being built by this template: its own.
  const state = ws ? readTemplateState(ws.settings, ws) : null;
  const identity = state?.slug;
  if (identity && identity !== input.packageSlug) {
    if (!overriddenKeys(input.definition.overrides).includes(HOME_OVERRIDE))
      return { act: "offer", choice, name, extension: true };
    // It overrides the Home: where the base's (or its own) still is, it gives its own.
    const baseGave = gaveOf(identity);
    if (now !== null && (now === gave || now === baseGave))
      return { act: "replace", choice, name };
    if (now === null && gave === null && baseGave === null)
      return { act: "set", choice, name };
    return { act: "offer", choice, name };
  }
  // An extension overrides the Home: the space's own template only offers it.
  if (overriddenByPacks(state?.packs, input.packageSlug).has(HOME_OVERRIDE))
    return { act: "offer", choice, name };
  return { act: givenLookAct(now, gave), choice, name };
}

/** Apply it after layer two. A failure costs the Home only, never the apply. */
export async function applyTemplateHome(input: {
  workspaceId: string;
  userId: string;
  packageSlug?: string;
  definition: WorkspaceDefinitionInput;
  shipped?: ReadonlySet<string>;
}): Promise<TemplateHomePlan> {
  const plan = await planTemplateHome(input);
  let identity: string | null = null;
  if (plan.act === "same") identity = plan.identity;
  else if (plan.act === "set" || plan.act === "replace") {
    const { surface } = await setScopeHome({
      anchor: { kind: "workspace", id: input.workspaceId },
      choice: plan.choice,
      userId: input.userId,
      workspaceId: input.workspaceId,
    });
    identity =
      identityOfChoice(plan.choice) ??
      (surface ? `${surface.type}:${surface.id}` : null);
  }
  if (identity && input.packageSlug)
    await setTemplateGivenValue(db, {
      workspaceId: input.workspaceId,
      packageSlug: input.packageSlug,
      key: START_HOME_KEY,
      value: identity,
    });
  return plan;
}

/** The preview's line: what the Home opens on, and whether it changes. */
export function templateHomeLine(plan: TemplateHomePlan): string | null {
  if (plan.act === "set" || plan.act === "replace")
    return `Opens on "${plan.name}"`;
  if (plan.act === "offer" && plan.extension)
    return `Opens on "${plan.name}": offered in the Home picker, an extension never sets the Home of a space`;
  if (plan.act === "offer")
    return `Opens on "${plan.name}": offered in the Home picker, the Home this space has is kept`;
  return null;
}

/** The `cell:<slug>:<key>` of every cell a layer-two body ships. */
export function shippedCellKeys(
  packageSlug: string | undefined,
  body: { cells?: ReadonlyArray<{ key?: string }> } | null | undefined
): Set<string> {
  const keys = new Set<string>();
  if (!packageSlug) return keys;
  for (const cell of body?.cells ?? [])
    if (cell.key) keys.add(packageCellTypeKey(packageSlug, cell.key));
  return keys;
}

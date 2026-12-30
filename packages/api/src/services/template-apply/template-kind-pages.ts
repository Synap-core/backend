/**
 * A template's pages for its kinds arrive with its update.
 *
 * A template DECLARES the page of one of its kinds (`layoutConfig.kindPages`:
 * `{kind, cell}`, the cell one it ships itself, spelled `cell:<slug>:<key>` as a Home cell is). Applying it binds that cell as
 * the kind's page in THIS space (a workspace-scope binding, the `detail` slot,
 * the same door a person's pick goes through), on a create and on an update
 * alike. What was GIVEN is on the template's record (`kindPageKey(kind)`, the
 * identity of the page it last gave), so, per kind, the rule is the Home's
 * (`template-home.ts`):
 *
 *   - the space's page for the kind is the one this template gave → replaced;
 *   - no page, and this template never gave one → set;
 *   - anything else (the person chose another, or cleared it) → theirs is kept.
 *
 * A later version that no longer declares a kind's page takes back only what
 * it gave: the page is unbound where it is still the one given, and left
 * alone where the person changed it. A page the person bound for themselves
 * (user or project scope) is never read or touched here.
 *
 * Only the template that IS the space sets or replaces; an extension composed
 * onto it never does (it ships no page for a kind it does not own).
 *
 * The preview (`planTemplateKindPages`, no write) and the apply are one
 * function, so what the person reads is what runs.
 */
import {
  db,
  and,
  eq,
  isNull,
  activeRendererBindingWhere,
  readTemplateState,
  kindPageKey,
  KIND_PAGE_PREFIX,
  removeTemplateGivenValue,
  setTemplateGivenValue,
  type TemplateGiven,
  type WorkspaceDefinitionInput,
  type WorkspaceSettings,
} from "@synap/database";
import {
  rendererBindings,
  widgetDefinitions,
  workspaces,
} from "@synap/database/schema";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type { RendererRef } from "@synap-core/types/renderer-ref";
import type { WorkspaceKindPage } from "@synap-core/types/workspaces";

import { setProfileRenderer } from "../profiles/set-profile-renderer.js";

export type KindPageAct =
  "set" | "replace" | "offer" | "same" | "take-back" | "forget";

export interface KindPagePlan {
  kind: string;
  act: KindPageAct;
  /** The cell the template declared (or gave, for a take-back): its typeKey. */
  cellKey: string;
  /** What the page is, as a person reads it. */
  name: string;
}

const identityOf = (cellKey: string) => `cell:${cellKey}`;

/** The page this space binds for a kind now, by the same identity; null: none. */
async function currentIdentity(
  workspaceId: string,
  kind: string
): Promise<string | null> {
  const [row] = await db
    .select({ ref: rendererBindings.ref })
    .from(rendererBindings)
    .where(
      and(
        activeRendererBindingWhere(),
        eq(rendererBindings.scopeKind, "workspace"),
        eq(rendererBindings.workspaceId, workspaceId),
        eq(rendererBindings.subjectKind, kind),
        isNull(rendererBindings.subjectId),
        eq(rendererBindings.contentKind, "entity-detail"),
        eq(rendererBindings.surface, "app")
      )
    )
    .limit(1);
  if (!row) return null;
  return row.ref.kind === "cell" ? identityOf(row.ref.cellKey) : row.ref.kind;
}

/** Is this cell installed in the space (so the page would not open blank)? */
async function cellInstalled(
  workspaceId: string,
  cellKey: string
): Promise<boolean> {
  const [cell] = await db
    .select({ id: widgetDefinitions.id })
    .from(widgetDefinitions)
    .where(
      and(
        eq(widgetDefinitions.workspaceId, workspaceId),
        eq(widgetDefinitions.typeKey, cellKey)
      )
    )
    .limit(1);
  return !!cell;
}

const nameOf = (cellKey: string) => humanizeToken(cellKey.split(":").pop()!);

/** What the update would do with the kinds' pages. Writes nothing. */
export async function planTemplateKindPages(input: {
  workspaceId: string;
  packageSlug?: string;
  definition: WorkspaceDefinitionInput;
  /** The `cell:<slug>:<key>` of every cell this pass ships (one that failed to install gets no page). */
  shipped?: ReadonlySet<string>;
}): Promise<KindPagePlan[]> {
  const { workspaceId, packageSlug } = input;
  if (!packageSlug) return [];
  const [ws] = await db
    .select({
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  // Only the template that IS the space (a space with no identity yet is being
  // built by this one) gives its pages.
  const identity = ws ? readTemplateState(ws.settings, ws)?.slug : undefined;
  if (identity && identity !== packageSlug) return [];
  const record: TemplateGiven | undefined = (
    ws?.settings as WorkspaceSettings | null
  )?.templateGiven?.[packageSlug];
  const declared = definitionKindPages(input.definition) ?? [];
  const plans: KindPagePlan[] = [];
  const declaredKinds = new Set(declared.map((d) => d.kind));
  for (const { kind, cell } of declared) {
    const cellKey = cell;
    // Never a page on a cell this pass ships that did not install.
    if (
      input.shipped?.has(cellKey) &&
      !(await cellInstalled(workspaceId, cellKey))
    )
      continue;
    const now = await currentIdentity(workspaceId, kind);
    const gave = record?.given[kindPageKey(kind)] || null;
    const next = identityOf(cellKey);
    const name = nameOf(cellKey);
    const act: KindPageAct =
      now === next
        ? "same"
        : gave !== null && now === gave
          ? "replace"
          : now === null && gave === null
            ? "set"
            : "offer";
    plans.push({ kind, act, cellKey, name });
  }
  // Declared before, not now: take back only what it gave.
  for (const [key, value] of Object.entries(record?.given ?? {})) {
    if (!key.startsWith(KIND_PAGE_PREFIX) || !value) continue;
    const kind = key.slice(KIND_PAGE_PREFIX.length);
    if (declaredKinds.has(kind)) continue;
    const cellKey = value.slice("cell:".length);
    const now = await currentIdentity(workspaceId, kind);
    plans.push({
      kind,
      // The person's own page by now: nothing of theirs is taken, only the record.
      act: now === value ? "take-back" : "forget",
      cellKey,
      name: nameOf(cellKey),
    });
  }
  return plans;
}

function definitionKindPages(
  definition: WorkspaceDefinitionInput
): WorkspaceKindPage[] | undefined {
  return (
    definition.layoutConfig as { kindPages?: WorkspaceKindPage[] } | undefined
  )?.kindPages;
}

/** Apply them after layer two. A failure costs the pages only, never the apply. */
export async function applyTemplateKindPages(input: {
  workspaceId: string;
  userId: string;
  packageSlug?: string;
  definition: WorkspaceDefinitionInput;
  shipped?: ReadonlySet<string>;
}): Promise<KindPagePlan[]> {
  const plans = await planTemplateKindPages(input);
  const { workspaceId, userId, packageSlug } = input;
  if (!packageSlug) return plans;
  for (const plan of plans) {
    const key = kindPageKey(plan.kind);
    const bind = (ref: RendererRef | null) =>
      setProfileRenderer({
        userId,
        workspaceId,
        profileSlug: plan.kind,
        slot: "detail",
        ref,
        scope: "workspace",
      });
    if (plan.act === "set" || plan.act === "replace") {
      await bind({ kind: "cell", cellKey: plan.cellKey, props: {} });
      await setTemplateGivenValue(db, {
        workspaceId,
        packageSlug,
        key,
        value: identityOf(plan.cellKey),
      });
    } else if (plan.act === "same") {
      await setTemplateGivenValue(db, {
        workspaceId,
        packageSlug,
        key,
        value: identityOf(plan.cellKey),
      });
    } else if (plan.act === "take-back" || plan.act === "forget") {
      if (plan.act === "take-back") await bind(null);
      await removeTemplateGivenValue(db, { workspaceId, packageSlug, key });
    }
  }
  return plans;
}

/** The preview's lines: what each kind's page is, and whether it changes. */
export function templateKindPageLines(
  plans: readonly KindPagePlan[]
): string[] {
  const lines: string[] = [];
  for (const p of plans) {
    const kind = humanizeToken(p.kind);
    if (p.act === "set" || p.act === "replace")
      lines.push(`A ${kind} opens on "${p.name}"`);
    else if (p.act === "offer")
      lines.push(
        `A ${kind} could open on "${p.name}": the page this space has for it is kept`
      );
    else if (p.act === "take-back")
      lines.push(
        `A ${kind} no longer opens on "${p.name}" (this version drops it)`
      );
  }
  return lines;
}

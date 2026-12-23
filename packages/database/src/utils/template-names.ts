/**
 * The names a template changed, read and written in ONE place each.
 *
 *   readTemplateNames   every item of a template against its row on a space,
 *                       from one snapshot: what the person is offered, what is
 *                       theirs, what is already so. The preview, the apply and
 *                       the start-up pass all read this.
 *   applyTemplateNames  the renames the person TICKED, in one transaction:
 *                       every one lands, or none does.
 *   stampTemplateNames  records the template's name on the rows that hold it,
 *                       so a name the person gives later is known as theirs,
 *                       and a playbook's key (what an app finds it by).
 *
 * Only the package that made an item renames it, and only on its own space:
 * an extension never renames its host, nor a kind another space owns. Which
 * row is which item, and whose name it holds: `template-item-name.ts`.
 */

import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  ne,
  sql as drizzleSql,
} from "drizzle-orm";
import { playbooks } from "../schema/playbooks.js";
import { ProfileScope, profiles, spaceAccess } from "../schema/profiles.js";
import { views } from "../schema/views.js";
import { workspaces } from "../schema/workspaces.js";
import {
  KIND_NAME_STAMP_KEY,
  KIND_PACKAGE_STAMP_KEY,
  VIEW_NAME_STAMP_KEY,
  decideTemplateName,
  pickTemplateItemRow,
  readFormerNames,
  sureFormerNames,
  templateNameKey,
  type TemplateNameChange,
} from "./template-item-name.js";
import { readTemplateState, writeTemplateState } from "./template-state.js";
import { findWorkspaceIdentityConflict } from "./workspace-identity.js";

// Either the pod's client or a transaction of it.
type Executor = any;
type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

/** The elements of a definition that carry a name (untyped wire). */
export interface TemplateNamesSource {
  workspaceName?: unknown;
  formerWorkspaceNames?: unknown;
  profiles?: readonly unknown[];
  views?: readonly unknown[];
  playbooks?: readonly unknown[];
}

interface NamedRow {
  id: string;
  name: string;
  stamp: string | null;
  /** This package CREATED it (adopting one is not): the row says so itself. */
  made: boolean;
  /** This package may rename it. */
  owned: boolean;
  /** A playbook's key in its template. */
  key?: string | null;
}

/** A row that holds the template's name without the stamp that says so. */
export interface TemplateNameStamp {
  what: TemplateNameChange["what"];
  rowId: string;
  name: string;
}

export interface TemplateNames {
  changes: TemplateNameChange[];
  /** Ids of the items that already hold the template's name. */
  settled: string[];
  unstamped: TemplateNameStamp[];
  /** Playbooks whose template gives them a key the row does not hold yet. */
  unkeyed: Array<{ rowId: string; key: string }>;
}

export const templateNameId = (
  what: TemplateNameChange["what"],
  rowId: string
): string => `name:${what}:${rowId}`;

/** The stamps a kind a template creates is born with. */
export function kindNameStamps(name: string, packageSlug: string | undefined) {
  return packageSlug
    ? { [KIND_NAME_STAMP_KEY]: name, [KIND_PACKAGE_STAMP_KEY]: packageSlug }
    : {};
}

export async function readTemplateNames(
  db: Executor,
  input: {
    /** null: the pod-wide playbooks of a pack. */
    workspaceId: string | null;
    packageSlug: string | undefined;
    template: TemplateNamesSource;
  }
): Promise<TemplateNames> {
  const out: TemplateNames = {
    changes: [],
    settled: [],
    unstamped: [],
    unkeyed: [],
  };
  const { workspaceId, packageSlug, template } = input;
  // No package: nothing says whose the items are.
  if (!packageSlug) return out;

  const [space] = workspaceId
    ? await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          settings: workspaces.settings,
          packageSlug: workspaces.packageSlug,
          provisioningStatus: workspaces.provisioningStatus,
        })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1)
    : [];
  const state = space ? readTemplateState(space.settings, space) : null;
  /** The space's own template, not an extension on it. */
  const own = state?.slug === packageSlug;
  const declined = new Set(state?.declinedItems ?? []);

  const decide = async (
    what: TemplateNameChange["what"],
    key: string,
    row: NamedRow | undefined,
    to: string,
    formerNames: readonly string[],
    more: {
      taken?: () => Promise<boolean>;
      otherSpaces?: () => Promise<number>;
    } = {}
  ) => {
    if (!row?.owned) return;
    const id = templateNameId(what, row.id);
    const decision = decideTemplateName({
      live: row.name,
      declared: to,
      formerNames,
      stamp: row.stamp,
    });
    if (decision === "unasked") return;
    if (decision === "same") {
      out.settled.push(id);
      if (row.stamp !== to)
        out.unstamped.push({ what, rowId: row.id, name: to });
      return;
    }
    const outcome =
      decision === "yours"
        ? "yours"
        : (await more.taken?.())
          ? "taken"
          : "offered";
    const otherSpaces =
      outcome === "offered" ? ((await more.otherSpaces?.()) ?? 0) : 0;
    out.changes.push({
      id,
      rowId: row.id,
      what,
      key,
      from: row.name,
      to,
      outcome,
      suggested:
        outcome === "offered" &&
        row.made &&
        row.stamp !== null &&
        !declined.has(id) &&
        otherSpaces === 0,
      ...(outcome === "offered" && declined.has(id) ? { declined: true } : {}),
      ...(otherSpaces > 0 ? { otherSpaces } : {}),
    });
  };

  // ── The space ────────────────────────────────────────────────────────────
  const spaceNameTo = str(template.workspaceName);
  if (space && own && spaceNameTo) {
    await decide(
      "space",
      space.id,
      {
        id: space.id,
        name: space.name,
        stamp: state?.nameFromTemplate ?? null,
        made: state?.builtByTemplate === true,
        owned: true,
      },
      spaceNameTo,
      readFormerNames(template.formerWorkspaceNames),
      {
        taken: async () =>
          !!(await findWorkspaceIdentityConflict(db, {
            name: spaceNameTo,
            excludeId: space.id,
          })),
      }
    );
  }

  // ── Its kinds: known by their slug, which never changes ──────────────────
  const kinds = (template.profiles ?? []).flatMap((p) => {
    const e = bag(p);
    const slug = str(e.slug);
    const name = str(e.displayName);
    return slug && name
      ? [{ slug, name, formerNames: readFormerNames(e.formerNames) }]
      : [];
  });
  if (space && kinds.length > 0) {
    const rows = await db
      .select()
      .from(profiles)
      .where(
        and(
          inArray(
            profiles.slug,
            kinds.map((k) => k.slug)
          ),
          eq(profiles.isActive, true),
          // A system kind is named by the pod itself.
          ne(profiles.scope, ProfileScope.SYSTEM)
        )
      );
    for (const kind of kinds) {
      const row = rows.find(
        (r: typeof profiles.$inferSelect) =>
          r.slug === kind.slug &&
          (r.workspaceId === space.id ||
            (r.ownerKind === "workspace" && r.ownerId === space.id))
      );
      if (!row) continue;
      const hints = bag(row.uiHints);
      const madeBy = str(hints[KIND_PACKAGE_STAMP_KEY]);
      await decide(
        "kind",
        kind.slug,
        {
          id: row.id,
          name: row.displayName,
          stamp: str(hints[KIND_NAME_STAMP_KEY]),
          made: madeBy === packageSlug,
          owned: madeBy ? madeBy === packageSlug : own,
        },
        kind.name,
        kind.formerNames,
        {
          otherSpaces: async () => {
            const [shared] = await db
              .select({ n: count() })
              .from(spaceAccess)
              .where(
                and(
                  eq(spaceAccess.objectType, "profile"),
                  eq(spaceAccess.objectId, row.id),
                  ne(spaceAccess.workspaceId, space.id)
                )
              );
            return Number(shared?.n ?? 0);
          },
        }
      );
    }
  }

  // ── Its views and playbooks: known by their stamp, then their names ──────
  const named = (elements: readonly unknown[] | undefined) => {
    const items = (elements ?? []).flatMap((el) => {
      const e = bag(el);
      const name = str(e.name) ?? str(e.displayName);
      return name
        ? [
            {
              name,
              formerNames: readFormerNames(e.formerNames),
              key: str(e.key),
            },
          ]
        : [];
    });
    const sure = sureFormerNames(items);
    return items.map((i, n) => ({ ...i, formerNames: sure[n]! }));
  };
  const each = async (
    what: "view" | "playbook",
    items: ReturnType<typeof named>,
    rows: NamedRow[],
    unique: boolean
  ) => {
    const claimed = new Set<string>();
    for (const item of items) {
      const row = pickTemplateItemRow(
        rows.filter((r) => !claimed.has(r.id)),
        item,
        // A view is only recognised here, never adopted: an old one that does
        // not say who made it still matches, so it gets no double.
        (r) =>
          what === "playbook"
            ? { ...r, made: r.owned }
            : { ...r, made: undefined }
      );
      if (!row) continue;
      claimed.add(row.id);
      if (what === "playbook" && row.owned && item.key && row.key !== item.key)
        out.unkeyed.push({ rowId: row.id, key: item.key });
      await decide(what, item.name, row, item.name, item.formerNames, {
        taken: async () =>
          unique &&
          rows.some(
            (r) =>
              r.id !== row.id &&
              templateNameKey(r.name) === templateNameKey(item.name)
          ),
      });
    }
  };

  const viewItems = named(template.views);
  if (space && viewItems.length > 0) {
    const rows = await db
      .select({ id: views.id, name: views.name, metadata: views.metadata })
      .from(views)
      .where(eq(views.workspaceId, space.id))
      .orderBy(asc(views.createdAt), asc(views.id));
    await each(
      "view",
      viewItems,
      rows.map((r: { id: string; name: string; metadata: unknown }) => {
        const madeBy = str(bag(r.metadata).installedByPackage);
        return {
          id: r.id,
          name: r.name,
          stamp: str(bag(r.metadata)[VIEW_NAME_STAMP_KEY]),
          made: madeBy === packageSlug,
          owned: madeBy ? madeBy === packageSlug : own,
        };
      }),
      false
    );
  }

  const playbookItems = named(template.playbooks);
  if (playbookItems.length > 0) {
    const rows = await db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        metadata: playbooks.metadata,
      })
      .from(playbooks)
      .where(
        and(
          workspaceId
            ? eq(playbooks.workspaceId, workspaceId)
            : isNull(playbooks.workspaceId),
          ne(playbooks.status, "archived")
        )
      )
      .orderBy(asc(playbooks.createdAt), asc(playbooks.id));
    await each(
      "playbook",
      playbookItems,
      rows.map((r: { id: string; name: string; metadata: unknown }) => {
        const source = bag(bag(r.metadata).marketSource);
        const mine = source.packageSlug === packageSlug;
        return {
          id: r.id,
          name: r.name,
          stamp: mine ? str(bag(source.baseline).name) : null,
          made: mine && source.created === true,
          owned: mine,
          key: mine ? str(source.key) : null,
        };
      }),
      true
    );
  }
  return out;
}

/** The row changed since the person was shown the rename. Nothing was renamed. */
export class TemplateNameMovedError extends Error {
  constructor(change: TemplateNameChange) {
    super(
      `"${change.from}" was renamed since this update was shown. Review it again. Nothing was renamed.`
    );
    this.name = "TemplateNameMovedError";
  }
}

/** Write one name and its stamp, only while the row still has `from`. */
async function writeName(
  tx: Executor,
  c: { what: TemplateNameChange["what"]; rowId: string; from: string },
  to: string
): Promise<boolean> {
  const now = new Date();
  if (c.what === "space") {
    const rows = await tx
      .update(workspaces)
      .set({ name: to, updatedAt: now })
      .where(and(eq(workspaces.id, c.rowId), eq(workspaces.name, c.from)))
      .returning({ id: workspaces.id });
    if (rows.length > 0)
      // No user: that would announce the change before it is committed.
      await writeTemplateState(tx, c.rowId, { nameFromTemplate: to });
    return rows.length > 0;
  }
  if (c.what === "kind") {
    const rows = await tx
      .update(profiles)
      .set({
        displayName: to,
        uiHints: drizzleSql`coalesce(${profiles.uiHints}, '{}'::jsonb) || jsonb_build_object(${KIND_NAME_STAMP_KEY}::text, ${to}::text)`,
        updatedAt: now,
      })
      .where(and(eq(profiles.id, c.rowId), eq(profiles.displayName, c.from)))
      .returning({ id: profiles.id });
    return rows.length > 0;
  }
  if (c.what === "view") {
    // By id alone: whoever made the view, the update is the space's.
    const rows = await tx
      .update(views)
      .set({
        name: to,
        metadata: drizzleSql`coalesce(${views.metadata}, '{}'::jsonb) || jsonb_build_object(${VIEW_NAME_STAMP_KEY}::text, ${to}::text)`,
        updatedAt: now,
      })
      .where(and(eq(views.id, c.rowId), eq(views.name, c.from)))
      .returning({ id: views.id });
    return rows.length > 0;
  }
  const rows = await tx
    .update(playbooks)
    .set({
      name: to,
      metadata: drizzleSql`jsonb_set(${playbooks.metadata}, '{marketSource,baseline,name}', to_jsonb(${to}::text), true)`,
      updatedAt: now,
    })
    .where(and(eq(playbooks.id, c.rowId), eq(playbooks.name, c.from)))
    .returning({ id: playbooks.id });
  return rows.length > 0;
}

const NAME_COLUMN = {
  space: [workspaces, workspaces.id, workspaces.name],
  kind: [profiles, profiles.id, profiles.displayName],
  view: [views, views.id, views.name],
  playbook: [playbooks, playbooks.id, playbooks.name],
} as const;

/**
 * Rename what the person ticked. One transaction: a row that no longer has
 * the name that was shown (and not the new one, which another update of the
 * same template just gave it) undoes them all. Returns what it wrote.
 */
export async function applyTemplateNames(
  db: Executor,
  changes: readonly TemplateNameChange[]
): Promise<TemplateNameChange[]> {
  if (changes.length === 0) return [];
  return db.transaction(async (tx: Executor) => {
    const wrote: TemplateNameChange[] = [];
    // One order for every update, so two at once wait instead of deadlocking.
    for (const c of [...changes].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (await writeName(tx, c, c.to)) {
        wrote.push(c);
        continue;
      }
      const [table, id, name] = NAME_COLUMN[c.what];
      const [row] = await tx
        .select({ name })
        .from(table)
        .where(eq(id, c.rowId))
        .limit(1);
      if (row?.name !== c.to) throw new TemplateNameMovedError(c);
    }
    return wrote;
  });
}

/**
 * Remember what the person left unticked, and forget a no they took back: an
 * offered item is ticked for them only while they never declined it.
 */
export async function rememberDeclinedItems(
  db: Executor,
  workspaceId: string,
  choices: { offered: readonly string[]; ticked: ReadonlySet<string> }
): Promise<void> {
  if (choices.offered.length === 0) return;
  await writeTemplateState(db, workspaceId, (current) => {
    if (!current) return null;
    const next = new Set(current.declinedItems ?? []);
    for (const id of choices.offered)
      if (choices.ticked.has(id)) next.delete(id);
      else next.add(id);
    return { declinedItems: next.size > 0 ? [...next] : null };
  });
}

/** Record the template's name on rows that hold it. Changes no name. */
export async function stampTemplateNames(
  db: Executor,
  names: Pick<TemplateNames, "unstamped" | "unkeyed">
): Promise<void> {
  for (const s of names.unstamped)
    await writeName(db, { ...s, from: s.name }, s.name);
  for (const { rowId, key } of names.unkeyed)
    await db
      .update(playbooks)
      .set({
        metadata: drizzleSql`jsonb_set(${playbooks.metadata}, '{marketSource,key}', to_jsonb(${key}::text), true)`,
      })
      .where(eq(playbooks.id, rowId));
}

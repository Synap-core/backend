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
 *
 * Except by name: an overlay that OVERRIDES the space's name or a kind's
 * (`template-overrides.ts`) owns that name. The base's name counts as one it
 * gave before, so a row that still holds it is renamed and a name the person
 * gave stays theirs; and the base's own updates leave that name alone.
 *
 * And by language: an item's name is its LABEL in the pod's content language
 * (`template-labels.ts`, `readPodContentLanguage`), else the template's own
 * word. A label rides this same path: offered on an update, given on a first
 * install where the update would tick it, never written untaken; the
 * template's word and the item's other labels count as names it gave before,
 * so a name the person gave stays theirs. A view's and a playbook's stamp
 * keeps the template's word (it is how the template finds the row); the label
 * is stamped beside it (`template-item-name.ts`). An extension's pass also
 * names the items of the layers beneath that its own labels name.
 */

import { createLogger } from "@synap-core/core";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNull,
  ne,
  or,
  sql as drizzleSql,
} from "drizzle-orm";
import { eventRepository } from "../repositories/event-repository.js";
import {
  ProfileRepository,
  addProfileSynonyms,
  markProfile,
} from "../repositories/profile-repository.js";
import { WorkspaceRepository } from "../repositories/workspace-repository.js";
import { playbooks } from "../schema/playbooks.js";
import { ProfileScope, profiles, spaceAccess } from "../schema/profiles.js";
import { views } from "../schema/views.js";
import {
  workspaces,
  type WorkspaceLayoutConfig,
  type WorkspaceSettings,
} from "../schema/workspaces.js";
import {
  KIND_NAME_STAMP_KEY,
  KIND_PACKAGE_STAMP_KEY,
  TEMPLATE_ITEMS_MAX,
  VIEW_LABEL_STAMP_KEY,
  VIEW_NAME_STAMP_KEY,
  decideTemplateName,
  pickTemplateItemRow,
  playbookLabelStamp,
  readFormerNames,
  viewLabelStamp,
  sureFormerNames,
  sureKeys,
  templateNameKey,
  unreadFormerNames,
  type TemplateNameChange,
} from "./template-item-name.js";
import { nextDeclined } from "./template-given.js";
import { readTemplateState, writeTemplateState } from "./template-state.js";
import { holdNoticesUntilCommit } from "./request-write-context.js";
import { findWorkspaceIdentityConflict } from "./workspace-identity.js";
import {
  SPACE_NAME_OVERRIDE,
  kindNameOverride,
  overriddenByPacks,
  overriddenKeys,
} from "./template-overrides.js";
import {
  isLabelsOnly,
  keysLabelledBy,
  readLabels,
  sameLabels,
  labelLayers,
  labelWords,
  resolveLabel,
} from "./template-labels.js";
import { readPodContentLanguage } from "./pod-content-language.js";

// Either the pod's client or a transaction of it.
type Executor = any;
type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : null;

const logger = createLogger({ module: "template-names" });

/** The elements of a definition that carry a name (untyped wire). */
export interface TemplateNamesSource {
  workspaceName?: unknown;
  formerWorkspaceNames?: unknown;
  profiles?: readonly unknown[];
  views?: readonly unknown[];
  playbooks?: readonly unknown[];
  /** The name of the space's Home bento, and the names the template gave it before. */
  bentoViewName?: unknown;
  formerBentoNames?: unknown;
  /** An overlay's `overrides` (`template-overrides.ts`). */
  overrides?: unknown;
  /** Its labels (`template-labels.ts`). */
  labels?: unknown;
  /** Its menu and Home blocks: their own labels and titles take labels too. */
  layoutConfig?: unknown;
  bentoViewBlocks?: readonly unknown[];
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
  /** A view's or a playbook's label stamp (`template-item-name.ts`). */
  label?: string | null;
}

/** A row that holds the template's name without the stamp that says so. */
export interface TemplateNameStamp {
  what: TemplateNameChange["what"];
  rowId: string;
  name: string;
  /**
   * A view or a playbook: the template's own word, which its stamp keeps;
   * `name` is then stamped as its label when it differs.
   */
  templateName?: string;
}

export interface TemplateNames {
  changes: TemplateNameChange[];
  /** Ids of the items that already hold the template's name. */
  settled: string[];
  unstamped: TemplateNameStamp[];
  /** Playbooks whose template gives them a key the row does not hold yet. */
  unkeyed: Array<{ rowId: string; key: string }>;
  /** Items whose former names were not all read (`unreadFormerNames`). */
  unread: string | null;
}

/**
 * The space's menu and opening board after a board is renamed. Both name the
 * board: they keep showing it. A menu label the person wrote stays. The same
 * object when nothing moves. Pure.
 */
export function layoutAfterRename(
  layout: WorkspaceLayoutConfig | undefined,
  view: { id: string; from: string; to: string },
  /** Another board has the old name: the opening board may mean that one. */
  shared = false
): WorkspaceLayoutConfig | undefined {
  if (!layout) return layout;
  let moved = false;
  const sidebarItems = layout.sidebarItems?.map((item) => {
    if (item.kind !== "view") return item;
    if (item.viewId ? item.viewId !== view.id : item.viewName !== view.from)
      return item;
    if (item.viewName !== view.from && item.label !== view.from) return item;
    moved = true;
    return {
      ...item,
      ...(item.viewName === view.from ? { viewName: view.to } : {}),
      ...(item.label === view.from ? { label: view.to } : {}),
    };
  });
  const opens = !shared && layout.defaultView === view.from;
  if (!moved && !opens) return layout;
  return {
    ...layout,
    ...(sidebarItems ? { sidebarItems } : {}),
    ...(opens ? { defaultView: view.to } : {}),
  };
}

/** Does `live` still show one of the template's `words`? */
const showsOneOf = (live: unknown, words: readonly string[]): boolean =>
  typeof live === "string" &&
  words.some((w) => templateNameKey(w) === templateNameKey(live));

/**
 * The menu after a view takes its label: the item that opens it takes the
 * menu label (`menu.<view>`) where its own label is still one the template
 * gave. A label the person wrote stays. The same object when nothing moves.
 * Pure.
 */
export function layoutWithMenuLabel(
  layout: WorkspaceLayoutConfig | undefined,
  view: { id: string; name: string },
  menu: { to: string; words: readonly string[] }
): WorkspaceLayoutConfig | undefined {
  if (!layout?.sidebarItems) return layout;
  let moved = false;
  const sidebarItems = layout.sidebarItems.map((item) => {
    if (item.kind !== "view") return item;
    if (item.viewId ? item.viewId !== view.id : item.viewName !== view.name)
      return item;
    if (item.label === menu.to || !showsOneOf(item.label, menu.words))
      return item;
    moved = true;
    return { ...item, label: menu.to };
  });
  return moved ? { ...layout, sidebarItems } : layout;
}

/**
 * The Home's blocks after a view takes its label: the block that shows it
 * takes the title label (`home.views.<view>`) where its title is none or one
 * the template gave; `to: null` gives the view's own name back. A title the
 * person wrote stays. The same array when nothing moves. Pure.
 */
export function blocksWithTitle(
  blocks: readonly unknown[],
  viewId: string,
  title: { to: string | null; words: readonly string[] }
): readonly unknown[] {
  let moved = false;
  const next = blocks.map((b) => {
    const block = bag(b);
    if (block.kind !== "view" || block.viewId !== viewId) return b;
    const overrides = bag(block.overrides);
    const live = str(overrides.title);
    if ((live ?? null) === title.to) return b;
    if (live !== null && !showsOneOf(live, title.words)) return b;
    moved = true;
    const { title: _old, ...rest } = overrides;
    return {
      ...block,
      overrides: title.to === null ? rest : { ...rest, title: title.to },
    };
  });
  return moved ? next : blocks;
}

/** Title the Home block of a view (`blocksWithTitle`), on the Home view row. */
async function titleHomeBlock(
  tx: Executor,
  homeId: string | undefined,
  viewId: string,
  title: { to: string | null; words: readonly string[] }
): Promise<void> {
  if (!homeId) return;
  const [home] = await tx
    .select({ config: views.config })
    .from(views)
    .where(eq(views.id, homeId))
    .for("update");
  const config = bag(home?.config);
  if (!Array.isArray(config.blocks)) return;
  const blocks = blocksWithTitle(config.blocks, viewId, title);
  if (blocks === config.blocks) return;
  await tx
    .update(views)
    .set({ config: { ...config, blocks }, updatedAt: new Date() })
    .where(eq(views.id, homeId));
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
    unread: null,
  };
  const { workspaceId, packageSlug, template } = input;
  // No package: nothing says whose the items are.
  if (!packageSlug) return out;
  out.unread = unreadFormerNames([
    [
      {
        name: template.workspaceName,
        formerNames: template.formerWorkspaceNames,
      },
    ],
    // Every kind is read: only the names themselves can be too long.
    ...(template.profiles ?? []).map((kind) => [kind]),
    template.views,
    template.playbooks,
    [
      {
        name: template.bentoViewName,
        formerNames: template.formerBentoNames,
      },
    ],
  ]);
  if (out.unread)
    logger.warn(
      { workspaceId, packageSlug, items: out.unread },
      "A template's renames were not all read: too many items, or former names too many or too long"
    );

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
  // The names this overlay overrides, and those another layer's override took
  // from this template.
  const overrides = new Set(own ? [] : overriddenKeys(template.overrides));
  const takenByPack = overriddenByPacks(state?.packs, packageSlug);
  /** An overridden name's former names: the base's name, which the row holds. */
  const andBaseName = (formerNames: readonly string[], stamp: string | null) =>
    stamp ? [...formerNames, stamp] : formerNames;
  // The words of the pod's content language, by every layer of the space.
  const language = await readPodContentLanguage(db);
  const layers = labelLayers({
    own: state ? { slug: state.slug, labels: state.labels } : null,
    packs: state?.packs,
    applying: {
      slug: packageSlug,
      labels: template.labels,
      own,
      // Read off the template only when it carries its labels: a caller that
      // passes part of it (its playbooks) keeps what the space recorded.
      labelsOnly:
        !own && template.labels !== undefined
          ? isLabelsOnly(template)
          : undefined,
    },
  });
  const labelOf = (...keys: string[]) => {
    for (const key of keys) {
      const label = resolveLabel(layers, language, key);
      if (label) return label;
    }
    return null;
  };
  /** The keys THIS extension labels: it names those items of the base too. */
  const labelsHere = new Set(
    own ? [] : keysLabelledBy(layers, packageSlug, language)
  );
  /** The names an item had besides `to`: the template's word and its labels. */
  const otherWords = (
    keys: readonly string[],
    templateWord: string | null,
    to: string
  ): string[] =>
    [
      ...(templateWord ? [templateWord] : []),
      ...keys.flatMap((key) => labelWords(layers, key)),
    ].filter((w) => templateNameKey(w) !== templateNameKey(to));

  const decide = async (
    what: TemplateNameChange["what"],
    key: string,
    row: NamedRow | undefined,
    to: string,
    formerNames: readonly string[],
    more: {
      taken?: () => Promise<boolean>;
      otherSpaces?: () => Promise<number>;
      sameName?: () => Promise<boolean>;
      /** A view or a playbook: the template's own word (its stamp). */
      templateName?: string;
    } = {}
  ): Promise<TemplateNameChange | undefined> => {
    if (!row?.owned) return;
    const id = templateNameId(what, row.id);
    const { templateName } = more;
    const decision = decideTemplateName({
      live: row.name,
      declared: to,
      formerNames,
      stamp: row.stamp,
      label: row.label,
    });
    if (decision === "unasked") return;
    if (decision === "same") {
      out.settled.push(id);
      const stale =
        templateName === undefined
          ? row.stamp !== to
          : row.stamp !== templateName ||
            (row.label ?? null) !== (to === templateName ? null : to);
      if (stale)
        out.unstamped.push({
          what,
          rowId: row.id,
          name: to,
          ...(templateName === undefined ? {} : { templateName }),
        });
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
    const sameName =
      outcome === "offered" && ((await more.sameName?.()) ?? false);
    const change: TemplateNameChange = {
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
        otherSpaces === 0 &&
        !sameName,
      ...(outcome === "offered" && declined.has(id) ? { declined: true } : {}),
      ...(otherSpaces > 0 ? { otherSpaces } : {}),
      ...(sameName ? { sameName } : {}),
      ...(templateName === undefined ? {} : { templateName }),
    };
    out.changes.push(change);
    return change;
  };

  // ── The space ────────────────────────────────────────────────────────────
  const spaceNameTo = str(template.workspaceName);
  const overridesSpace = overrides.has(SPACE_NAME_OVERRIDE);
  // An extension that labels the space names it in its words (its own
  // workspace name is the base's, or one it does not override).
  const labelsSpace = labelsHere.has(SPACE_NAME_OVERRIDE);
  const spaceStamp = state?.nameFromTemplate ?? null;
  const spaceLabel = labelOf(SPACE_NAME_OVERRIDE);
  if (
    space &&
    spaceNameTo &&
    (overridesSpace ||
      labelsSpace ||
      (own && !takenByPack.has(SPACE_NAME_OVERRIDE)))
  ) {
    const to = spaceLabel?.word ?? spaceNameTo;
    const ownWord = own || overridesSpace ? spaceNameTo : null;
    await decide(
      "space",
      space.id,
      {
        id: space.id,
        name: space.name,
        stamp: spaceStamp,
        made: overridesSpace || labelsSpace || state?.builtByTemplate === true,
        owned: true,
      },
      to,
      [
        ...(overridesSpace || labelsSpace
          ? andBaseName(
              readFormerNames(template.formerWorkspaceNames),
              spaceStamp
            )
          : readFormerNames(template.formerWorkspaceNames)),
        ...otherWords([SPACE_NAME_OVERRIDE], ownWord, to),
      ],
      {
        taken: async () =>
          !!(await findWorkspaceIdentityConflict(db, {
            name: to,
            excludeId: space.id,
          })),
      }
    );
  }

  // ── Its kinds: known by their slug, which never changes ──────────────────
  const declaredKinds = (template.profiles ?? []).flatMap((p) => {
    const e = bag(p);
    const slug = str(e.slug);
    const name = str(e.displayName);
    return slug && name
      ? [
          {
            slug,
            name: name as string | null,
            formerNames: readFormerNames(e.formerNames),
            labelled: false,
          },
        ]
      : [];
  });
  // The kinds of the layers beneath that this extension labels: their own
  // word is the base's, unknown here; their stamp says what they show.
  const kinds = [
    ...declaredKinds,
    ...[...labelsHere].flatMap((key) => {
      const slug = /^profiles\.([^.\s]+)$/.exec(key)?.[1];
      return slug && !declaredKinds.some((k) => k.slug === slug)
        ? [
            {
              slug,
              name: null as string | null,
              formerNames: [] as string[],
              labelled: true,
            },
          ]
        : [];
    }),
  ];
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
    const usedHere = db
      .select({ id: spaceAccess.objectId })
      .from(spaceAccess)
      .where(
        and(
          eq(spaceAccess.objectType, "profile"),
          eq(spaceAccess.workspaceId, space.id)
        )
      );
    /** Another type of this space has that name, and keeps it. */
    const sameName = async (rowId: string, to: string): Promise<boolean> => {
      const others: Array<typeof profiles.$inferSelect> = await db
        .select()
        .from(profiles)
        .where(
          and(
            eq(profiles.isActive, true),
            ne(profiles.id, rowId),
            drizzleSql`lower(trim(${profiles.displayName})) = lower(trim(${to}))`,
            or(
              eq(profiles.workspaceId, space.id),
              eq(profiles.scope, ProfileScope.SYSTEM),
              inArray(profiles.id, usedHere)
            )
          )
        );
      return others.some((o) => {
        // One this template renames too leaves the name free.
        const declared = kinds.find((k) => k.slug === o.slug);
        return !(
          declared?.name &&
          templateNameKey(declared.name) !== templateNameKey(to) &&
          str(bag(o.uiHints)[KIND_NAME_STAMP_KEY]) === o.displayName
        );
      });
    };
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
      const stamp = str(hints[KIND_NAME_STAMP_KEY]);
      const key = kindNameOverride(kind.slug);
      const overriding = overrides.has(key);
      const labelKey = `profiles.${kind.slug}`;
      const to = labelOf(labelKey)?.word ?? kind.name;
      if (!to) continue;
      await decide(
        "kind",
        kind.slug,
        {
          id: row.id,
          name: row.displayName,
          stamp,
          made: overriding || kind.labelled || madeBy === packageSlug,
          owned:
            overriding ||
            kind.labelled ||
            ((madeBy ? madeBy === packageSlug : own) && !takenByPack.has(key)),
        },
        to,
        [
          ...(overriding || kind.labelled
            ? andBaseName(kind.formerNames, stamp)
            : kind.formerNames),
          ...otherWords([labelKey], kind.name, to),
        ],
        {
          sameName: () => sameName(row.id, to),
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
  // Each takes its label in the pod's language, else the template's word; the
  // stamp keeps the template's word and the label is stamped beside it.
  const named = (elements: readonly unknown[] | undefined) => {
    // Bounded: each item is compared with every row of the space.
    const read = (elements ?? []).slice(0, TEMPLATE_ITEMS_MAX);
    const items = read.flatMap((el) => {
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
    // An item past the limit could claim the same name or key.
    const keys = read.length === (elements?.length ?? 0) ? sureKeys(items) : [];
    return items.map((i, n) => ({
      ...i,
      formerNames: sure[n]!,
      sureKey: keys[n] ?? null,
      /** An item of a layer beneath, named here by this extension's labels. */
      labelled: false,
    }));
  };
  type Item = ReturnType<typeof named>[number];
  const each = async (
    what: "view" | "playbook",
    items: readonly Item[],
    rows: NamedRow[],
    unique: boolean,
    /** The label keys of an item: the first one labelled gives its word. */
    labelKeys: (item: Item) => string[],
    /** The rows a new name must not collide with (default: `rows`). */
    among: readonly NamedRow[] = rows
  ): Promise<Array<{ item: Item; change: TemplateNameChange }>> => {
    const claimed = new Set<string>();
    const decided: Array<{ item: Item; change: TemplateNameChange }> = [];
    for (const item of items) {
      const keys = labelKeys(item);
      const picked = pickTemplateItemRow(
        rows.filter((r) => !claimed.has(r.id)),
        // A row still showing one of its labels is the item too.
        { ...item, labels: keys.flatMap((key) => labelWords(layers, key)) },
        // A view is only recognised here, never adopted: an old one that does
        // not say who made it still matches, so it gets no double.
        (r) =>
          what === "playbook"
            ? { ...r, made: r.owned }
            : { ...r, made: undefined }
      );
      if (!picked) continue;
      // This extension labels it: it names it, as an override would.
      const row = item.labelled
        ? { ...picked, made: true, owned: true }
        : picked;
      claimed.add(row.id);
      // Another row still called what the item was: that one may be the item,
      // and this one an old playbook the template dropped. A key is for good.
      const former = new Set(item.formerNames.map(templateNameKey));
      const rival = rows.some(
        (r) =>
          r.id !== row.id &&
          r.owned &&
          [r.name, r.stamp].some((n) => n && former.has(templateNameKey(n)))
      );
      if (
        what === "playbook" &&
        row.owned &&
        item.sureKey &&
        !row.key &&
        !rival
      )
        out.unkeyed.push({ rowId: row.id, key: item.sureKey });
      const to = labelOf(...keys)?.word ?? item.name;
      const change = await decide(
        what,
        item.name,
        row,
        to,
        [...item.formerNames, ...otherWords(keys, item.name, to)],
        {
          taken: async () =>
            unique &&
            among.some(
              (r) =>
                r.id !== row.id &&
                templateNameKey(r.name) === templateNameKey(to)
            ),
          templateName: item.name,
        }
      );
      if (change) decided.push({ item, change });
    }
    return decided;
  };
  /** The items of the layers beneath this extension labels, by `prefix`. */
  const labelledBeneath = (
    prefix: string,
    declared: readonly Item[]
  ): string[] =>
    [...labelsHere].flatMap((key) => {
      const name = key.startsWith(prefix) ? key.slice(prefix.length) : "";
      return name &&
        !name.includes(".criteria.") &&
        !declared.some((i) => i.name === name || i.key === name)
        ? [name]
        : [];
    });
  const beneath = (name: string, key: string | null = null): Item => ({
    name,
    formerNames: [],
    key,
    sureKey: null,
    labelled: true,
  });

  /**
   * What a view's menu item and Home block take with it: the label of
   * `menu.<view>` / `home.views.<view>`, else the template's own.
   */
  const sidebar = bag(template.layoutConfig).sidebarItems;
  const followsOf = (
    viewName: string
  ): TemplateNameChange["follows"] | undefined => {
    const menuKey = `menu.${viewName}`;
    const homeKey = `home.views.${viewName}`;
    const item = (Array.isArray(sidebar) ? sidebar : [])
      .map(bag)
      .find((i) => i.kind === "view" && i.viewName === viewName);
    const ownMenu = item ? str(item.label) : null;
    const menuTo = labelOf(menuKey)?.word ?? ownMenu;
    const menuWords = [
      ...(ownMenu ? [ownMenu] : []),
      ...labelWords(layers, menuKey),
    ];
    const block = (template.bentoViewBlocks ?? [])
      .map(bag)
      .find((b) => b.viewName === viewName);
    const ownTitle = block ? str(bag(block.overrides).title) : null;
    const homeTo = labelOf(homeKey)?.word ?? ownTitle;
    const homeWords = [
      ...(ownTitle ? [ownTitle] : []),
      ...labelWords(layers, homeKey),
    ];
    const follows: NonNullable<TemplateNameChange["follows"]> = {
      ...(menuTo && menuWords.length > 0
        ? { menu: { to: menuTo, words: menuWords } }
        : {}),
      ...(homeWords.length > 0
        ? { homeTitle: { to: homeTo, words: homeWords } }
        : {}),
    };
    return follows.menu || follows.homeTitle ? follows : undefined;
  };

  const viewItems = named(template.views);
  const viewsBeneath = labelledBeneath("views.", viewItems).map((n) =>
    beneath(n)
  );
  if (space && viewItems.length + viewsBeneath.length > 0) {
    const rows = await db
      .select({ id: views.id, name: views.name, metadata: views.metadata })
      .from(views)
      .where(eq(views.workspaceId, space.id))
      .orderBy(asc(views.createdAt), asc(views.id));
    const decided = await each(
      "view",
      [...viewItems, ...viewsBeneath],
      rows.map((r: { id: string; name: string; metadata: unknown }) => {
        const madeBy = str(bag(r.metadata).installedByPackage);
        return {
          id: r.id,
          name: r.name,
          stamp: str(bag(r.metadata)[VIEW_NAME_STAMP_KEY]),
          label: viewLabelStamp(r.metadata),
          made: madeBy === packageSlug,
          owned: madeBy ? madeBy === packageSlug : own,
        };
      }),
      false,
      (item) => [`views.${item.name}`]
    );
    for (const { item, change } of decided) {
      const follows =
        change.outcome === "offered" ? followsOf(item.name) : undefined;
      if (follows) change.follows = follows;
    }
    const layout = (space.settings as WorkspaceSettings | null)?.layout;
    for (const c of out.changes)
      if (
        c.what === "view" &&
        layoutAfterRename(layout, { id: c.rowId, from: c.from, to: c.to }) !==
          layout
      )
        c.menuFollows = true;
  }

  // ── Its Home bento: a view of type bento, known by its stamp, then its
  // names. Never adopted by a name alone, and never given a name another view
  // of the space holds. Its label is `home`.
  const bentoTo = str(template.bentoViewName);
  if (space && bentoTo) {
    const all = await db
      .select({
        id: views.id,
        name: views.name,
        type: views.type,
        metadata: views.metadata,
      })
      .from(views)
      .where(eq(views.workspaceId, space.id))
      .orderBy(asc(views.createdAt), asc(views.id));
    const asRow = (r: { id: string; name: string; metadata: unknown }) => {
      const madeBy = str(bag(r.metadata).installedByPackage);
      return {
        id: r.id,
        name: r.name,
        stamp: str(bag(r.metadata)[VIEW_NAME_STAMP_KEY]),
        label: viewLabelStamp(r.metadata),
        made: madeBy === packageSlug,
        owned: madeBy ? madeBy === packageSlug : own,
      };
    };
    // A row a view of the template already reads is that view's, not the bento's.
    const claimedByViews = new Set([
      ...out.changes.filter((c) => c.what === "view").map((c) => c.rowId),
      ...out.settled
        .filter((id) => id.startsWith("name:view:"))
        .map((id) => id.slice("name:view:".length)),
    ]);
    const bentos = all.filter(
      (r: { id: string; type: string }) =>
        r.type === "bento" && !claimedByViews.has(r.id)
    );
    const [item] = named([
      { name: bentoTo, formerNames: template.formerBentoNames },
    ]);
    if (item)
      await each(
        "view",
        [item],
        bentos.map(asRow),
        true,
        () => ["home"],
        all.map(asRow)
      );
  }

  const playbookItems = named(template.playbooks);
  const playbooksBeneath = labelledBeneath("playbooks.", playbookItems);
  if (playbookItems.length + playbooksBeneath.length > 0) {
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
    /** A playbook of the space and what its source link says. */
    interface PlaybookRead {
      row: { id: string; name: string; metadata: unknown };
      slug: string | null;
      stamp: string | null;
      key: string | null;
      label: string | null;
      created: boolean;
    }
    // `db` is untyped: the rows are typed here, once.
    const read: PlaybookRead[] = rows.map(
      (r: { id: string; name: string; metadata: unknown }): PlaybookRead => {
        const source = bag(bag(r.metadata).marketSource);
        return {
          row: r,
          slug: str(source.packageSlug),
          stamp: str(bag(source.baseline).name),
          key: str(source.key),
          label: playbookLabelStamp(r.metadata),
          created: source.created === true,
        };
      }
    );
    const asRow = (p: PlaybookRead, mine: boolean): NamedRow => ({
      id: p.row.id,
      name: p.row.name,
      stamp: mine ? p.stamp : null,
      made: mine && p.created,
      owned: mine,
      key: mine ? p.key : null,
      label: mine ? p.label : null,
    });
    const allRows = read.map((p) => asRow(p, p.slug === packageSlug));
    const keysOf = (item: Item) => [
      ...(item.key ? [`playbooks.${item.key}`] : []),
      `playbooks.${item.name}`,
    ];
    await each("playbook", playbookItems, allRows, true, keysOf);
    // Another template's playbooks this extension labels, found by their key
    // or the template's word their stamp keeps.
    const others = read.filter(
      (p) => p.slug && p.slug !== packageSlug && p.stamp
    );
    const items = playbooksBeneath.flatMap((n) => {
      const p =
        others.find((o) => o.key === n) ?? others.find((o) => o.stamp === n);
      return p ? [beneath(p.stamp!, p.key)] : [];
    });
    if (items.length > 0)
      await each(
        "playbook",
        items,
        others.map((p) => asRow(p, true)),
        true,
        keysOf,
        allRows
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

/**
 * Lock the row and read its name: from here to the commit it cannot change, so
 * comparing it and then writing through a repository is one step.
 */
async function lockedName(
  tx: Executor,
  what: TemplateNameChange["what"],
  rowId: string
): Promise<{ name: string; uiHints?: unknown } | undefined> {
  const [row] =
    what === "space"
      ? await tx
          .select({ name: workspaces.name })
          .from(workspaces)
          .where(eq(workspaces.id, rowId))
          .for("update")
      : what === "kind"
        ? await tx
            .select({ name: profiles.displayName, uiHints: profiles.uiHints })
            .from(profiles)
            .where(eq(profiles.id, rowId))
            .for("update")
        : what === "view"
          ? await tx
              .select({ name: views.name })
              .from(views)
              .where(eq(views.id, rowId))
              .for("update")
          : await tx
              .select({ name: playbooks.name })
              .from(playbooks)
              .where(eq(playbooks.id, rowId))
              .for("update");
  return row;
}

/** Record on a row that `name` is the template's. The row is locked. */
async function writeStamp(tx: Executor, s: TemplateNameStamp): Promise<void> {
  if (s.what === "space") {
    await writeTemplateState(tx, s.rowId, { nameFromTemplate: s.name });
    return;
  }
  if (s.what === "kind") {
    // The mark only: the type was not modified, and its date does not move.
    await markProfile(tx, s.rowId, { [KIND_NAME_STAMP_KEY]: s.name });
    return;
  }
  // A view's and a playbook's stamp keeps the template's own word; a label
  // is stamped beside it, and a word that is no label clears it.
  const own = s.templateName ?? s.name;
  const label = s.name === own ? null : s.name;
  if (s.what === "view") {
    await tx
      .update(views)
      .set({
        metadata: label
          ? drizzleSql`coalesce(${views.metadata}, '{}'::jsonb) || jsonb_build_object(${VIEW_NAME_STAMP_KEY}::text, ${own}::text, ${VIEW_LABEL_STAMP_KEY}::text, ${label}::text)`
          : drizzleSql`(coalesce(${views.metadata}, '{}'::jsonb) - ${VIEW_LABEL_STAMP_KEY}::text) || jsonb_build_object(${VIEW_NAME_STAMP_KEY}::text, ${own}::text)`,
      })
      .where(eq(views.id, s.rowId));
    return;
  }
  await tx
    .update(playbooks)
    .set({
      metadata: label
        ? drizzleSql`jsonb_set(jsonb_set(${playbooks.metadata}, '{marketSource,baseline,name}', to_jsonb(${own}::text), true), '{marketSource,label}', to_jsonb(${label}::text), true)`
        : drizzleSql`jsonb_set(${playbooks.metadata} #- '{marketSource,label}', '{marketSource,baseline,name}', to_jsonb(${own}::text), true)`,
    })
    .where(eq(playbooks.id, s.rowId));
}

/**
 * Rename what the person ticked. One transaction, each row locked before it
 * is compared: a row that no longer has the name that was shown (and not the
 * new one, which another update of the same template just gave it) undoes
 * them all. A space and a kind are written by their repositories, on this
 * transaction.
 *
 * `owe` runs in the same transaction with what was renamed, so the facts are
 * recorded with the names or not at all. What a repository announces waits for
 * the commit (`holdNoticesUntilCommit`): a rename undone announces nothing.
 */
export async function applyTemplateNames<T = undefined>(
  db: Executor,
  changes: readonly TemplateNameChange[],
  opts: {
    userId: string;
    owe?: (tx: Executor, wrote: readonly TemplateNameChange[]) => Promise<T>;
  }
): Promise<{ wrote: TemplateNameChange[]; owed?: T }> {
  if (changes.length === 0) return { wrote: [] };
  const { result, release } = await holdNoticesUntilCommit(() =>
    (
      db as { transaction: <R>(fn: (tx: Executor) => Promise<R>) => Promise<R> }
    ).transaction(async (tx) => {
      const wrote: TemplateNameChange[] = [];
      // A renamed board moves its space's menu too: the spaces are locked
      // first, by every update in one order.
      const rowIds = (what: TemplateNameChange["what"]) =>
        changes.filter((c) => c.what === what).map((c) => c.rowId);
      const spaces: Array<{ id: string; settings: unknown }> =
        rowIds("view").length > 0
          ? await tx
              .select({ id: workspaces.id, settings: workspaces.settings })
              .from(workspaces)
              .where(
                or(
                  inArray(workspaces.id, rowIds("space")),
                  inArray(
                    workspaces.id,
                    tx
                      .select({ id: views.workspaceId })
                      .from(views)
                      .where(inArray(views.id, rowIds("view")))
                  )
                )
              )
              .orderBy(asc(workspaces.id))
              .for("update")
          : [];
      const layouts = new Map(
        spaces.map((s) => [
          s.id,
          (s.settings as WorkspaceSettings | null)?.layout,
        ])
      );
      const homes = new Map(
        spaces.map((s) => [
          s.id,
          str(bag(s.settings).homeDashboardViewId) ?? undefined,
        ])
      );
      // One order for every update, so two at once wait instead of deadlocking.
      for (const c of [...changes].sort((a, b) => (a.id < b.id ? -1 : 1))) {
        const row = await lockedName(tx, c.what, c.rowId);
        if (row?.name === c.to) continue;
        if (!row || row.name !== c.from) throw new TemplateNameMovedError(c);
        if (c.what === "space") {
          await new WorkspaceRepository(tx, eventRepository).update(
            c.rowId,
            { name: c.to },
            opts.userId
          );
        } else if (c.what === "kind") {
          await new ProfileRepository(tx).update(c.rowId, {
            displayName: c.to,
          });
          // Search, classify and capture still find it by the name it had.
          await addProfileSynonyms(tx, c.rowId, [c.from]);
        } else if (c.what === "view") {
          // By id alone: whoever made the view, the update is the space's
          // (`ViewRepository.update` writes only its creator's).
          const [view] = await tx
            .update(views)
            .set({ name: c.to, updatedAt: new Date() })
            .where(eq(views.id, c.rowId))
            .returning({ spaceId: views.workspaceId });
          const twin = await tx
            .select({ id: views.id })
            .from(views)
            .where(
              and(
                eq(views.workspaceId, view.spaceId),
                eq(views.name, c.from),
                // A Home often has the name of the board it shows.
                ne(views.type, "bento")
              )
            )
            .limit(1);
          const layout = layouts.get(view.spaceId);
          const moved = layoutAfterRename(
            layout,
            { id: c.rowId, from: c.from, to: c.to },
            twin.length > 0
          );
          // Its menu item's own label goes with it (label `menu.<view>`).
          const next = c.follows?.menu
            ? layoutWithMenuLabel(
                moved,
                { id: c.rowId, name: c.to },
                c.follows.menu
              )
            : moved;
          if (c.follows?.homeTitle)
            await titleHomeBlock(
              tx,
              homes.get(view.spaceId),
              c.rowId,
              c.follows.homeTitle
            );
          if (next && next !== layout) {
            layouts.set(view.spaceId, next);
            await new WorkspaceRepository(tx, eventRepository).mergeSettings(
              view.spaceId,
              { layout: next },
              opts.userId
            );
          }
        } else {
          await tx
            .update(playbooks)
            .set({ name: c.to, updatedAt: new Date() })
            .where(eq(playbooks.id, c.rowId));
        }
        await writeStamp(tx, {
          what: c.what,
          rowId: c.rowId,
          name: c.to,
          ...(c.templateName === undefined
            ? {}
            : { templateName: c.templateName }),
        });
        wrote.push(c);
      }
      const owed = await opts.owe?.(tx, wrote);
      return { wrote, owed };
    })
  );
  await release();
  return result;
}

/**
 * Remember what the person left unticked, and forget a no they took back: an
 * offered item is ticked for them only while they never declined it.
 */
export async function rememberDeclinedItems(
  db: Executor,
  workspaceId: string,
  choices: {
    /** Each with what the template says of it (`saysPrint`). */
    offered: ReadonlyArray<{ id: string; says: string }>;
    ticked: ReadonlySet<string>;
  }
): Promise<void> {
  if (choices.offered.length === 0) return;
  await writeTemplateState(db, workspaceId, (current) => {
    if (!current) return null;
    const next = nextDeclined(
      current.declinedItems ?? [],
      choices.offered,
      choices.ticked
    );
    return { declinedItems: next.length > 0 ? next : null };
  });
}

/**
 * Record the space's own template's labels on its state (`TemplateState.
 * labels`), so an extension's pass knows the words the base gives. A
 * version that labels nothing clears them: the words of an older version
 * never outlive it. Nothing is written when they are already so.
 */
export async function recordTemplateLabels(
  db: Executor,
  workspaceId: string,
  labels: unknown
): Promise<void> {
  const next = readLabels(labels) ?? null;
  await writeTemplateState(db, workspaceId, (current) => {
    if (!current) return null;
    if (!next) return current.labels ? { labels: null } : null;
    return sameLabels(current.labels, next) ? null : { labels: next };
  });
}

/** Record the template's name on rows that hold it. Changes no name. */
export async function stampTemplateNames(
  db: Executor,
  names: Pick<TemplateNames, "unstamped" | "unkeyed">
): Promise<void> {
  for (const s of names.unstamped)
    await db.transaction(async (tx: Executor) => {
      const row = await lockedName(tx, s.what, s.rowId);
      // Renamed since it was read: the name is no longer the template's.
      if (row?.name === s.name) await writeStamp(tx, s);
    });
  for (const { rowId, key } of names.unkeyed)
    await db
      .update(playbooks)
      .set({
        metadata: drizzleSql`jsonb_set(${playbooks.metadata}, '{marketSource,key}', to_jsonb(${key}::text), true)`,
      })
      // Never over a key it got since: a key is for good.
      .where(
        and(
          eq(playbooks.id, rowId),
          drizzleSql`${playbooks.metadata} #>> '{marketSource,key}' IS NULL`
        )
      );
}

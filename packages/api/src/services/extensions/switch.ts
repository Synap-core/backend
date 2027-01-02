/**
 * Switch an EXTENSION off and on for a space, and read what that does.
 *
 * OFF hides its kinds and views, pauses its processes and automations, and
 * takes its blocks, sidebar items and buttons out of the space's own lists.
 * Every record, link, skill, capability and rule stays. ON puts back exactly
 * what the pack's `off` record lists, and nothing else: something the person
 * had already paused was never listed, so it stays paused.
 *
 * ── ONE TRANSACTION ─────────────────────────────────────────────────────────
 * The `off` record, the pauses and the lists are written together under the
 * space's row lock. A failure midway leaves the space as it was, and the same
 * call can be made again. The definitions are read before it opens: they may
 * come from the catalog over HTTP.
 *
 * ── PAUSED, NEVER RETIRED ───────────────────────────────────────────────────
 * `playbooks.update({status: "paused"})` also runs the activator pass, which
 * ARCHIVES the playbook's trigger automations; resuming then makes new ones,
 * active, so a trigger the person had paused would come back running and its
 * history would sit on another row. Here the playbook and its triggers are
 * paused in place. Switching on runs the activator pass afterwards: it changes
 * nothing unless something else retired a rule meanwhile, and then repairs it.
 *
 * Callers GOVERN first (`workspaces.setExtension`).
 */
import { TRPCError } from "@trpc/server";
import {
  and,
  automations,
  count,
  db,
  drizzleSql,
  eq,
  eventRepository,
  holdEchoes,
  homeTileKey,
  inArray,
  isNull,
  isPackOff,
  listableEntityWhere,
  or,
  playbooks,
  profiles,
  readTemplateState,
  setAutomationStatus,
  sidebarItemKey,
  userVisibleWhere,
  ViewRepository,
  views,
  WorkspaceRepository,
  workspaces,
  writeTemplateState,
  type TemplatePackEntry,
  type TemplatePackOff,
} from "@synap/database";
import { entities, focusSessions } from "@synap/database/schema";
import { dispatchOwed, oweEvent } from "@synap/events";
import { owePlaybookStatusChanges } from "../playbooks/playbook-status-fact.js";
import { createLogger } from "@synap-core/core";
import { nextCronRunAtFor } from "@synap/shared-utils";
import { readLegacyBlock } from "@synap-core/types/blocks";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import {
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import type {
  TemplatePackNotAddedItem,
  WorkspaceSettings,
} from "@synap-core/types/workspaces/settings";
import { AccessContext, scopedDb } from "../../access/index.js";
import {
  resolveWorkspaceTemplate,
  type ResolvedWorkspaceTemplate,
} from "../capabilities/resolve-workspace-template.js";
import { spacesWithinRequestGrant } from "../../utils/grant-spaces.js";
import { convergePlaybookActivatorsSafely } from "../playbooks/playbook-activators.js";
import { baseOperationalDefinition } from "../template-apply/base-defaults.js";
import {
  declaredBy,
  liveKindsWhere,
  playbookTriggerIds,
  readExtensionContents,
  type Declared,
  type ExtensionContents,
} from "./contents.js";

const logger = createLogger({ module: "extension-switch" });

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A value taken out of a list, with its place in it. */
interface TakenOut {
  at: number;
  value: unknown;
}
const isTakenOut = (v: unknown): v is TakenOut =>
  typeof bag(v).at === "number" && "value" in bag(v);

function takeOut(
  values: unknown[],
  owns: (v: unknown) => boolean
): { kept: unknown[]; removed: TakenOut[] } {
  const kept: unknown[] = [];
  const removed: TakenOut[] = [];
  values.forEach((value, at) =>
    owns(value) ? removed.push({ at, value }) : kept.push(value)
  );
  return { kept, removed };
}

/** Put values back at their places; one already there again is not doubled. */
function putBack(
  values: unknown[],
  removed: TakenOut[],
  keyOf: (v: unknown) => string
): unknown[] {
  const out = [...values];
  const present = new Set(out.map(keyOf));
  for (const { at, value } of [...removed].sort((a, b) => a.at - b.at)) {
    if (present.has(keyOf(value))) continue;
    out.splice(Math.min(at, out.length), 0, value);
  }
  return out;
}

const homeBlockKey = (v: unknown) => String(bag(v).id ?? JSON.stringify(v));
/** What a home block shows, whatever its id. */
const homeContentKey = (v: unknown) => {
  const block = readLegacyBlock(v);
  return block?.kind === "view" ? `view:${block.viewId}` : homeTileKey(bag(v));
};
const itemKey = (v: unknown) =>
  sidebarItemKey(v as Parameters<typeof sidebarItemKey>[0]);
const buttonKey = (v: unknown) => {
  const p = bag(v);
  return [p.profileSlug, p.surface, p.kind, p.ref].join("::");
};

const refuse = (
  code: "NOT_FOUND" | "PRECONDITION_FAILED" | "CONFLICT",
  message: string
): never => {
  throw new TRPCError({ code, message });
};

// ── The space and its extensions ────────────────────────────────────────────

export interface SpaceExtensions {
  id: string;
  name: string;
  identity: string | null;
  packs: TemplatePackEntry[];
  /** When the space's template record was last written: every write moves it. */
  recordedAt: string;
  archived: boolean;
}

function extensionsOf(row: {
  settings: unknown;
  packageSlug: string | null;
}): Pick<SpaceExtensions, "identity" | "packs" | "recordedAt"> {
  const state = readTemplateState(row.settings, row);
  const identity = state?.slug ?? null;
  // The space's own template is not an extension of it, overlay or not.
  return {
    identity,
    packs: (state?.packs ?? []).filter((p) => p.slug !== identity),
    recordedAt: state?.at ?? "",
  };
}

/**
 * Is the space still the one that was read? What an extension brought is told
 * apart by what the others on the space bring, so another one added, removed,
 * switched or applied again since makes that reading wrong.
 */
function sameExtensions(
  read: SpaceExtensions,
  now: ReturnType<typeof extensionsOf>
): boolean {
  const key = (s: ReturnType<typeof extensionsOf>) =>
    JSON.stringify([
      s.identity,
      s.recordedAt,
      s.packs.map((p) => `${p.slug}:${isPackOff(p) ? "off" : "on"}`).sort(),
    ]);
  return key(read) === key(now);
}

const ARCHIVED = (name: string) =>
  `The space "${name}" is archived, so its extensions cannot be switched. Restore it first.`;

export async function readSpace(workspaceId: string): Promise<SpaceExtensions> {
  const [row] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
      archivedAt: workspaces.archivedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  if (!row) return refuse("NOT_FOUND", "Workspace not found");
  return {
    id: row.id,
    name: row.name,
    archived: row.archivedAt != null,
    ...extensionsOf(row),
  };
}

type Templates = Map<string, ResolvedWorkspaceTemplate | null>;

/** The definition of every template on the space, and `base`'s, in one pass. */
export async function readTemplates(
  space: SpaceExtensions
): Promise<Templates> {
  const slugs = new Set([
    "base",
    ...(space.identity ? [space.identity] : []),
    ...space.packs.map((p) => p.slug),
  ]);
  return new Map(
    await Promise.all(
      [...slugs].map(
        async (s) => [s, await resolveWorkspaceTemplate(s)] as const
      )
    )
  );
}

export const nameOf = (
  slug: string,
  t: ResolvedWorkspaceTemplate | null | undefined
): string => {
  // The installed templates package does not declare `_meta.name` yet.
  const { name } = bag(t?.packageDefinition._meta);
  return typeof name === "string" && name
    ? name
    : (t?.packageDefinition.workspaceName ?? slug);
};

/**
 * What a switch-off would touch, or why it cannot be known. What the space's
 * own template and the other ON extensions bring is subtracted, so a
 * definition of theirs that cannot be read refuses too: without it a shared
 * kind would be hidden from them.
 */
export async function contentsFor(
  space: SpaceExtensions,
  slug: string,
  templates: Templates,
  opts: { subtract: boolean } = { subtract: true }
): Promise<{ contents: ExtensionContents } | { refusal: string }> {
  const own = templates.get(slug);
  if (!own)
    return {
      refusal: `The template "${slug}" cannot be read (retired, or not in the catalog), so what it added to this space is not known. It was left on.`,
    };
  const others: Declared[] = [];
  if (opts.subtract) {
    const base = templates.get("base");
    if (base)
      others.push(
        declaredBy({
          ...base,
          workspaceDefinition: baseOperationalDefinition(
            base
          ) as unknown as ResolvedWorkspaceTemplate["workspaceDefinition"],
        })
      );
    const alongside = [
      ...(space.identity ? [space.identity] : []),
      ...space.packs
        .filter((p) => p.slug !== slug && !isPackOff(p))
        .map((p) => p.slug),
    ];
    for (const other of alongside) {
      const t = templates.get(other);
      if (!t)
        return {
          refusal: `The template "${other}" on this space cannot be read, so what it shares with "${slug}" is not known. "${slug}" was left on.`,
        };
      others.push(declaredBy(t));
    }
  }
  return {
    contents: await readExtensionContents({
      workspaceId: space.id,
      slug,
      extension: declaredBy(own),
      others,
      claim: opts.subtract ? "owned" : "declared",
    }),
  };
}

// ── The receipt ─────────────────────────────────────────────────────────────

const counted = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;
/** "2 views", with the vocabulary's own nouns. */
const countedKind = (n: number, kind: string) =>
  counted(
    n,
    resolveObjectNoun(kind).toLowerCase(),
    resolveObjectNounPlural(kind).toLowerCase()
  );
const joined = (parts: Array<[number, string]>) =>
  parts
    .filter(([n]) => n > 0)
    .map(([, words]) => words)
    .join(", ");

interface Touched {
  types: number;
  views: number;
  processes: number;
  automations: number;
}
const touchedWords = (t: Touched) => ({
  shown: joined([
    [t.types, counted(t.types, "type", "types")],
    [t.views, countedKind(t.views, "view")],
  ]),
  run: joined([
    [t.processes, countedKind(t.processes, "playbook")],
    [t.automations, countedKind(t.automations, "automation")],
  ]),
});

export function extensionReceipt(r: {
  name: string;
  space: string;
  on: boolean;
  touched: Touched;
  records: number;
  openSessions: number;
  skipped?: string[];
}): string {
  const { shown, run } = touchedWords(r.touched);
  const out = [`${r.name} is ${r.on ? "on" : "off"} in ${r.space}.`];
  if (shown) out.push(`${r.on ? "Shown again" : "Hidden"}: ${shown}.`);
  if (run) out.push(`${r.on ? "Resumed" : "Paused"}: ${run}.`);
  if (!r.on) {
    out.push(
      r.records > 0
        ? `${counted(r.records, "record", "records")} and their links stay.`
        : "Every record and link stays."
    );
    if (r.openSessions > 0)
      out.push(
        `${counted(r.openSessions, "open session continues", "open sessions continue")}.`
      );
  }
  if (r.skipped?.length) out.push(`Not put back: ${r.skipped.join("; ")}.`);
  return out.join(" ");
}

/** What the switch never touches, in words, for the receipt and the preview. */
export const EXTENSION_LEFT_ALONE =
  "Its skills, capabilities, rules, links between types, and the fields it added to types it shares stay as they are.";

// ── What a switch-off leaves in place, and who needs it ─────────────────────

export const readerDb = (userId: string) =>
  scopedDb(AccessContext.operator({ userId }));

/**
 * Which of these rows the reader may see. A person who sees the space sees
 * every view, playbook and automation homed in it (one floor,
 * `userVisibleWhere`). Their KEY may see less: a grant that reads the space
 * need not read its automations. So a row is named only through here, and
 * counted otherwise. The switch itself acts on every row.
 */
async function visibleIds(
  userId: string,
  table: typeof views | typeof playbooks | typeof automations,
  ids: string[]
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const rows = await readerDb(userId).findMany<{ id: string }>(table, {
    where: inArray(table.id, ids),
    columns: { id: true },
  });
  return new Set(rows.map((r) => r.id));
}

/** Homed in the space, or shared and filed for it (`home_workspace_id`). */
export const filedInSpace = (workspaceId: string) =>
  or(
    eq(entities.workspaceId, workspaceId),
    and(isNull(entities.workspaceId), eq(entities.homeWorkspaceId, workspaceId))
  );

/**
 * The space's own records of these kinds that the reader can see: homed here,
 * or shared and filed for it (`home_workspace_id`), the rule a kind is "used"
 * by. A shared record filed for no space is not counted: nothing says it is
 * this one's.
 */
async function countRecords(
  workspaceId: string,
  userId: string,
  kindIds: string[]
): Promise<number> {
  if (kindIds.length === 0) return 0;
  const [row] = await db
    .select({ n: count() })
    .from(entities)
    .where(
      and(
        filedInSpace(workspaceId),
        inArray(entities.profileId, kindIds),
        isNull(entities.deletedAt),
        listableEntityWhere(),
        // The person's floor and their key's grant.
        readerDb(userId).predicate(entities)
      )
    );
  return Number(row?.n ?? 0);
}

/** Sessions the person can see, still open, that run one of these playbooks. */
async function countOpenSessions(
  userId: string,
  playbookIds: string[]
): Promise<number> {
  if (playbookIds.length === 0) return 0;
  const [row] = await db
    .select({ n: count() })
    .from(focusSessions)
    .where(
      and(
        inArray(focusSessions.playbookId, playbookIds),
        inArray(focusSessions.status, [...OPEN_SESSION_STATUSES]),
        readerDb(userId).predicate(focusSessions)
      )
    );
  return Number(row?.n ?? 0);
}

export interface RequiringTemplate {
  slug: string;
  name: string;
  space: { id: string; name: string };
}

const requires = (t: ResolvedWorkspaceTemplate | null, slug: string) =>
  !!t?.dependencies.some(
    (d) => d.slug === slug && (d.relation ?? "require") === "require"
  );

/**
 * The templates installed on a space the person can see that require `slugs`.
 * Reads the catalog cache and the bundle only: a warning never waits on the
 * Control Plane, so a template whose body is not cached is not seen.
 */
async function requiredBy(
  slugs: string[],
  userId: string
): Promise<Map<string, RequiringTemplate[]>> {
  const out = new Map<string, RequiringTemplate[]>(slugs.map((s) => [s, []]));
  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
    })
    .from(workspaces)
    .where(
      and(
        isNull(workspaces.archivedAt),
        userVisibleWhere(workspaces.id, userId)
      )
    );
  // A key bound to some spaces is told of those only.
  const reachable = new Set(spacesWithinRequestGrant(rows.map((w) => w.id)));
  const installed = rows.flatMap((row) => {
    if (!reachable.has(row.id)) return [];
    const { identity, packs } = extensionsOf(row);
    return [
      ...(identity ? [identity] : []),
      ...packs.filter((p) => !isPackOff(p)).map((p) => p.slug),
    ].map((slug) => ({ slug, space: { id: row.id, name: row.name } }));
  });
  const templates = new Map(
    await Promise.all(
      [...new Set(installed.map((i) => i.slug))].map(
        async (s) =>
          [s, await resolveWorkspaceTemplate(s, { fetchBody: false })] as const
      )
    )
  );
  for (const { slug, space } of installed) {
    const t = templates.get(slug) ?? null;
    for (const wanted of slugs)
      if (slug !== wanted && requires(t, wanted))
        out.get(wanted)!.push({ slug, name: nameOf(slug, t), space });
  }
  return out;
}

// ── The read ────────────────────────────────────────────────────────────────

export interface ExtensionItem {
  id: string;
  name: string;
  /** Present = an older row matched by its name, not by who installed it. */
  matchedByName?: true;
}

export interface SpaceExtension {
  slug: string;
  name: string;
  state: "on" | "off";
  offAt: string | null;
  /**
   * What it adds. On: what switching off would hide and pause (`willPause` =
   * running now). Off: what is hidden and paused.
   */
  adds: {
    types: Array<{ slug: string; name: string }>;
    views: ExtensionItem[];
    processes: Array<ExtensionItem & { willPause: boolean }>;
    automations: Array<ExtensionItem & { willPause: boolean }>;
    homeBlocks: number;
    sidebarItems: number;
    actionButtons: number;
    /** More of them that the reader's key may not name. */
    unseen: { views: number; processes: number; automations: number };
  } | null;
  /** What stays whatever the switch says. */
  stays: { records: number; note: string } | null;
  openSessions: number | null;
  /** Installed templates that require it: a warning, never a block. */
  requiredBy: RequiringTemplate[];
  /** Why the switch cannot be used now, or null. `adds` is then null. */
  refusal: string | null;
  /**
   * What its last install or update could not add; null = nothing refused, or
   * it is off. `items` only for the person who ran it: they were worded for
   * them, and may name what another member may not know.
   */
  notAdded: {
    count: number;
    items: TemplatePackNotAddedItem[] | null;
    /** The catalog has it, so its update page can run it again. */
    canRetry: boolean;
  } | null;
}

const UNREADABLE_OFF = (slug: string) =>
  `The record of what switching "${slug}" off hid and paused cannot be read, so nothing can be put back from it. It was left off.`;

async function homeViewOf(
  database: Pick<typeof db, "select">,
  workspaceId: string
) {
  const rows = await database
    .select({
      id: views.id,
      userId: views.userId,
      config: views.config,
      metadata: views.metadata,
    })
    .from(views)
    .where(eq(views.workspaceId, workspaceId));
  return rows.find((v) => bag(v.metadata).homeScope === "workspace") ?? null;
}

/** The rows the reader may name, and how many more there are. */
async function named<
  V extends { id: string },
  P extends { id: string },
  A extends { id: string },
>(
  userId: string,
  r: {
    views: V[];
    playbooks: P[];
    automations: A[];
    item: (row: V) => ExtensionItem;
    process: (row: P | A) => ExtensionItem & { willPause: boolean };
  }
) {
  const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
  const [v, p, a] = await Promise.all([
    visibleIds(userId, views, ids(r.views)),
    visibleIds(userId, playbooks, ids(r.playbooks)),
    visibleIds(userId, automations, ids(r.automations)),
  ]);
  return {
    views: r.views.filter((row) => v.has(row.id)).map(r.item),
    processes: r.playbooks.filter((row) => p.has(row.id)).map(r.process),
    automations: r.automations.filter((row) => a.has(row.id)).map(r.process),
    unseen: {
      views: r.views.length - v.size,
      processes: r.playbooks.length - p.size,
      automations: r.automations.length - a.size,
    },
  };
}

export async function readSpaceExtensions(
  workspaceId: string,
  userId: string
): Promise<SpaceExtension[]> {
  const space = await readSpace(workspaceId);
  if (space.packs.length === 0) return [];
  const [templates, needed, home, [row]] = await Promise.all([
    readTemplates(space),
    requiredBy(
      space.packs.map((p) => p.slug),
      userId
    ),
    homeViewOf(db, workspaceId),
    db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId)),
  ]);
  const settings = (row?.settings ?? {}) as WorkspaceSettings;
  const out: SpaceExtension[] = [];
  for (const pack of space.packs) {
    const head = {
      slug: pack.slug,
      name: nameOf(pack.slug, templates.get(pack.slug)),
      requiredBy: needed.get(pack.slug) ?? [],
      notAdded:
        pack.notAdded && !pack.off
          ? {
              count: pack.notAdded.items.length,
              items: pack.notAdded.by === userId ? pack.notAdded.items : null,
              canRetry: !!templates.get(pack.slug),
            }
          : null,
    };
    const cannot = (state: "on" | "off", refusal: string): SpaceExtension => ({
      ...head,
      state,
      offAt: null,
      adds: null,
      stays: null,
      openSessions: null,
      refusal,
    });
    if (pack.off) {
      if ("unreadable" in pack.off) {
        out.push(cannot("off", UNREADABLE_OFF(pack.slug)));
        continue;
      }
      const { hidden, paused, removed } = pack.off;
      const rows = await rowsOf(db, workspaceId, pack.off);
      const triggers = await playbookTriggerIds(
        "automationId",
        paused.automations
      );
      out.push({
        ...head,
        state: "off",
        offAt: pack.off.at,
        adds: {
          types: hidden.kinds.map((slug) => ({
            slug,
            name: rows.kinds.find((k) => k.slug === slug)?.name ?? slug,
          })),
          ...(await named(userId, {
            views: rows.views,
            playbooks: rows.playbooks,
            automations: rows.automations.filter((a) => !triggers.has(a.id)),
            item: ({ id, name }) => ({ id, name }),
            process: ({ id, name }) => ({ id, name, willPause: false }),
          })),
          homeBlocks: removed.homeBlocks.length,
          sidebarItems: removed.sidebarItems.length,
          actionButtons: removed.actionButtons.length,
        },
        stays: {
          records: await countRecords(
            workspaceId,
            userId,
            rows.kinds.map((k) => k.id)
          ),
          note: EXTENSION_LEFT_ALONE,
        },
        openSessions: await countOpenSessions(userId, paused.playbooks),
        refusal: null,
      });
      continue;
    }
    const read = await contentsFor(space, pack.slug, templates);
    if ("refusal" in read) {
      out.push(cannot("on", read.refusal));
      continue;
    }
    const c = read.contents;
    const item = (r: { id: string; name: string; matchedBy: string }) => ({
      id: r.id,
      name: r.name,
      ...(r.matchedBy === "name" ? { matchedByName: true as const } : {}),
    });
    out.push({
      ...head,
      state: "on",
      offAt: null,
      adds: {
        types: c.kinds.map(({ slug, name }) => ({ slug, name })),
        ...(await named(userId, {
          // What a name alone matched is listed, never touched: `willPause`
          // is false for it, and `matchedByName` says why.
          views: [...c.views, ...c.byName.views],
          playbooks: [...c.playbooks, ...c.byName.playbooks],
          // A playbook's own triggers are part of that process.
          automations: [...c.automations, ...c.byName.automations].filter(
            (a) => !a.ofPlaybook
          ),
          item,
          process: (p) => ({
            ...item(p),
            willPause: p.matchedBy === "stamp" && p.status === "active",
          }),
        })),
        homeBlocks: list(bag(home?.config).blocks).filter(c.owns.homeBlock)
          .length,
        sidebarItems: list(settings.layout?.sidebarItems).filter(
          c.owns.sidebarItem
        ).length,
        actionButtons: list(settings.actionPlacements).filter(
          c.owns.actionButton
        ).length,
      },
      stays: {
        records: await countRecords(
          workspaceId,
          userId,
          c.kinds.map((k) => k.id)
        ),
        note: EXTENSION_LEFT_ALONE,
      },
      openSessions: await countOpenSessions(
        userId,
        c.playbooks.map((p) => p.id)
      ),
      refusal: null,
    });
  }
  return out;
}

/** The rows an `off` record names that still exist. */
async function rowsOf(
  database: Pick<typeof db, "select">,
  workspaceId: string,
  off: TemplatePackOff
) {
  const { hidden, paused } = off;
  const kinds = hidden.kinds.length
    ? await database
        .select({
          id: profiles.id,
          slug: profiles.slug,
          name: profiles.displayName,
        })
        .from(profiles)
        .where(liveKindsWhere(workspaceId, hidden.kinds))
        // The space's own row first: it is the one the space reads.
        .orderBy(
          drizzleSql`(${profiles.workspaceId} is not distinct from ${workspaceId}::uuid) desc`
        )
    : [];
  const viewRows = hidden.views.length
    ? await database
        .select({ id: views.id, name: views.name })
        .from(views)
        .where(
          and(
            eq(views.workspaceId, workspaceId),
            inArray(views.id, hidden.views)
          )
        )
    : [];
  const playbookRows = paused.playbooks.length
    ? await database
        .select({
          id: playbooks.id,
          name: playbooks.name,
          status: playbooks.status,
        })
        .from(playbooks)
        .where(
          and(
            // One moved to another space since is that space's now.
            eq(playbooks.workspaceId, workspaceId),
            inArray(playbooks.id, paused.playbooks)
          )
        )
    : [];
  const automationRows = paused.automations.length
    ? await database
        .select({
          id: automations.id,
          name: automations.name,
          status: automations.status,
          triggerType: automations.triggerType,
          triggerConfig: automations.triggerConfig,
        })
        .from(automations)
        .where(
          and(
            eq(automations.workspaceId, workspaceId),
            inArray(automations.id, paused.automations)
          )
        )
    : [];
  return {
    kinds,
    views: viewRows,
    playbooks: playbookRows,
    automations: automationRows,
  };
}

// ── The switch ──────────────────────────────────────────────────────────────

export interface ExtensionSwitchInput {
  workspaceId: string;
  slug: string;
  on: boolean;
}

export interface ExtensionSwitchPlan {
  space: SpaceExtensions;
  name: string;
  /** It already stands where it was asked to be: nothing to do. */
  already: boolean;
  /** Off: what to take away. On: its contents, to hand back what it shares. */
  contents: ExtensionContents | null;
  /** What applying it will say, from the space as it is now. */
  preview: string;
  /** Templates that require it: said, never a block. */
  warnings: string[];
  /**
   * The same, for what others read later (a proposal): another space is not
   * named, since only the person asking is known to see it.
   */
  sharedWarnings: string[];
}

/**
 * Check a switch before it is governed, so a refusal is the caller's own reply
 * and never a proposal that cannot apply.
 */
export async function planExtensionSwitch(
  input: ExtensionSwitchInput,
  userId: string
): Promise<ExtensionSwitchPlan> {
  const space = await readSpace(input.workspaceId);
  if (space.archived)
    return refuse("PRECONDITION_FAILED", ARCHIVED(space.name));
  const pack = space.packs.find((p) => p.slug === input.slug);
  if (!pack)
    return refuse(
      "NOT_FOUND",
      input.slug === space.identity
        ? `"${input.slug}" is this space's own template, not an extension of it: it has no switch.`
        : `"${input.slug}" is not an extension of this space.`
    );
  const templates = await readTemplates(space);
  const name = nameOf(input.slug, templates.get(input.slug));
  const plan = {
    space,
    name,
    contents: null,
    warnings: [],
    sharedWarnings: [],
  };

  if (isPackOff(pack) !== input.on)
    return {
      ...plan,
      already: true,
      preview: `${name} is already ${input.on ? "on" : "off"} in ${space.name}. Nothing was changed.`,
    };

  if (input.on) {
    if (!pack.off || "unreadable" in pack.off)
      return refuse("PRECONDITION_FAILED", UNREADABLE_OFF(input.slug));
    const read = await contentsFor(space, input.slug, templates, {
      subtract: false,
    });
    const triggers = await playbookTriggerIds(
      "automationId",
      pack.off.paused.automations
    );
    return {
      ...plan,
      already: false,
      // Unreadable is fine here: the stored ids are enough to switch it on.
      contents: "contents" in read ? read.contents : null,
      preview: extensionReceipt({
        name,
        space: space.name,
        on: true,
        touched: {
          types: pack.off.hidden.kinds.length,
          views: pack.off.hidden.views.length,
          processes: pack.off.paused.playbooks.length,
          automations: pack.off.paused.automations.length - triggers.size,
        },
        records: 0,
        openSessions: 0,
      }),
    };
  }

  const read = await contentsFor(space, input.slug, templates);
  if ("refusal" in read) return refuse("PRECONDITION_FAILED", read.refusal);
  const { contents } = read;
  const needed = (await requiredBy([input.slug], userId)).get(input.slug)!;
  return {
    ...plan,
    already: false,
    contents,
    warnings: needed.map(
      (r) => `${r.name} (in ${r.space.name}) requires ${name}.`
    ),
    sharedWarnings: [
      ...new Set(
        needed.map(
          (r) =>
            `${r.name} (in ${r.space.id === space.id ? space.name : "another space"}) requires ${name}.`
        )
      ),
    ],
    preview: extensionReceipt({
      name,
      space: space.name,
      on: false,
      touched: {
        types: contents.kinds.length,
        views: contents.views.length,
        processes: contents.playbooks.filter((p) => p.status === "active")
          .length,
        automations: contents.automations.filter(
          (a) => a.status === "active" && !a.ofPlaybook
        ).length,
      },
      ...(await staysOf(space.id, userId, contents)),
    }),
  };
}

const staysOf = async (
  workspaceId: string,
  userId: string,
  contents: ExtensionContents
) => ({
  records: await countRecords(
    workspaceId,
    userId,
    contents.kinds.map((k) => k.id)
  ),
  openSessions: await countOpenSessions(
    userId,
    contents.playbooks.map((p) => p.id)
  ),
});

export interface ExtensionSwitchResult {
  status: "updated" | "unchanged";
  message: string;
  /** What could not be put back, in words. */
  skipped: string[];
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The space's row, locked until the transaction ends. */
async function lockSpace(tx: Tx, workspaceId: string) {
  const [row] = await tx
    .select({
      name: workspaces.name,
      settings: workspaces.settings,
      packageSlug: workspaces.packageSlug,
      archivedAt: workspaces.archivedAt,
    })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("update")
    .limit(1);
  return row ?? refuse("NOT_FOUND", "Workspace not found");
}

const oweSpaceUpdate = (tx: Tx, workspaceId: string, userId: string) =>
  oweEvent(tx, {
    subjectType: "workspace",
    action: "update",
    subjectId: workspaceId,
    userId,
    workspaceId,
    data: {},
    delivery: "full",
  });

/** The space's own lists, read under its row lock and written back once. */
async function editLists(
  tx: Tx,
  repo: ReturnType<typeof holdEchoes>["repo"],
  workspaceId: string,
  userId: string,
  settings: WorkspaceSettings,
  edit: {
    home: (blocks: unknown[], hasHome: boolean) => unknown[];
    sidebar: (items: unknown[]) => unknown[];
    buttons: (placements: unknown[]) => unknown[];
  }
): Promise<void> {
  const home = await homeViewOf(tx as unknown as typeof db, workspaceId);
  const blocks = list(bag(home?.config).blocks);
  const nextBlocks = edit.home(blocks, home !== null);
  if (home && nextBlocks.length !== blocks.length)
    // By its creator, as the reconcile writes it: a view is its creator's.
    await new ViewRepository(tx as never, repo).update(
      home.id,
      { config: { ...bag(home.config), blocks: nextBlocks } },
      home.userId
    );
  const items = list(settings.layout?.sidebarItems);
  const nextItems = edit.sidebar(items);
  const buttons = list(settings.actionPlacements);
  const nextButtons = edit.buttons(buttons);
  const patch = {
    ...(nextItems.length !== items.length
      ? { layout: { ...settings.layout, sidebarItems: nextItems } }
      : {}),
    ...(nextButtons.length !== buttons.length
      ? { actionPlacements: nextButtons }
      : {}),
  } as Partial<WorkspaceSettings>;
  if (Object.keys(patch).length > 0)
    await new WorkspaceRepository(tx as never, repo).mergeSettings(
      workspaceId,
      patch,
      userId
    );
}

/**
 * Apply a planned switch, as `userId`. The space is read again under its lock:
 * one already switched since the plan was made answers `unchanged`, and one
 * whose extensions changed is refused, since the plan was made from the others.
 */
export async function applyExtensionSwitch(
  plan: ExtensionSwitchPlan,
  input: ExtensionSwitchInput,
  userId: string
): Promise<ExtensionSwitchResult> {
  const { workspaceId, slug, on } = input;
  const unchanged = (): ExtensionSwitchResult => ({
    status: "unchanged",
    message: `${plan.name} is already ${on ? "on" : "off"} in ${plan.space.name}. Nothing was changed.`,
    skipped: [],
  });
  if (plan.already) return unchanged();
  const stays =
    !on && plan.contents
      ? await staysOf(workspaceId, userId, plan.contents)
      : { records: 0, openSessions: 0 };

  const triggers = on
    ? await playbookTriggerIds(
        "automationId",
        plan.space.packs.flatMap((p) =>
          p.off && "paused" in p.off ? p.off.paused.automations : []
        )
      )
    : new Set<string>();

  const echoes = holdEchoes(eventRepository);
  const done = await db.transaction(async (tx) => {
    const row = await lockSpace(tx, workspaceId);
    if (row.archivedAt)
      return refuse("PRECONDITION_FAILED", ARCHIVED(row.name));
    const now = extensionsOf(row);
    const { packs } = now;
    const pack = packs.find((p) => p.slug === slug);
    if (!pack)
      return refuse(
        "NOT_FOUND",
        `"${slug}" is not an extension of this space.`
      );
    if (isPackOff(pack) !== on) return null;
    if (!sameExtensions(plan.space, now))
      return refuse(
        "CONFLICT",
        `The extensions of ${row.name} changed meanwhile, so nothing was switched. Try again.`
      );
    const settings = (row.settings ?? {}) as WorkspaceSettings;
    const lists = editLists.bind(
      null,
      tx,
      echoes.repo,
      workspaceId,
      userId,
      settings
    );

    const change = on
      ? await switchOn(tx, {
          workspaceId,
          slug,
          packs,
          contents: plan.contents,
          triggers,
          lists,
          userId,
        })
      : await switchOff(tx, {
          workspaceId,
          slug,
          packs,
          contents: plan.contents!,
          userId,
          lists,
        });

    await writeTemplateState(tx, workspaceId, (current) => ({
      packs: (current?.packs ?? []).map(
        (p) => change.packs.find((c) => c.slug === p.slug) ?? p
      ),
    }));
    const owed = await oweSpaceUpdate(tx, workspaceId, userId);
    return { ...change, owed };
  });
  if (!done) return unchanged();
  await echoes.flush();
  await dispatchOwed(done.owed);

  // Repairs only (see the header); a pass that throws is logged and retried.
  for (const playbookId of done.resumedPlaybooks)
    await convergePlaybookActivatorsSafely({ playbookId, userId });

  const skipped = [
    ...done.skipped,
    ...(await leftAsTheyAre(userId, done.changed)),
  ];
  return {
    status: "updated",
    message: extensionReceipt({
      name: plan.name,
      space: plan.space.name,
      on,
      touched: done.touched,
      ...stays,
      skipped,
    }),
    skipped,
  };
}

/** What was changed while it was off, by name where the reader may see it. */
async function leftAsTheyAre(
  userId: string,
  changed: Change["changed"]
): Promise<string[]> {
  const out: string[] = [];
  for (const [rows, table, noun] of [
    [changed.playbooks, playbooks, "playbook"],
    [changed.automations, automations, "automation"],
  ] as const) {
    const seen = await visibleIds(
      userId,
      table,
      rows.map((row) => row.id)
    );
    for (const row of rows)
      if (seen.has(row.id))
        out.push(
          `"${row.name}" was changed while it was off, so it was left as it is`
        );
    const unseen = rows.length - seen.size;
    if (unseen > 0)
      out.push(
        `${countedKind(unseen, noun)} changed while it was off, left alone`
      );
  }
  return out;
}

interface Change {
  /** The pack entries to write back, by slug. */
  packs: TemplatePackEntry[];
  touched: Touched;
  skipped: string[];
  /** Not paused any more, so left alone: named only to who may see them. */
  changed: Record<"playbooks" | "automations", { id: string; name: string }[]>;
  resumedPlaybooks: string[];
}
type EditLists = (
  edit: Parameters<typeof editLists>[5]
) => ReturnType<typeof editLists>;

async function switchOff(
  tx: Tx,
  input: {
    workspaceId: string;
    slug: string;
    packs: TemplatePackEntry[];
    contents: ExtensionContents;
    userId: string;
    lists: EditLists;
  }
): Promise<Change> {
  const { workspaceId, slug, packs, contents, userId } = input;
  const removed: TemplatePackOff["removed"] = {
    homeBlocks: [],
    sidebarItems: [],
    actionButtons: [],
  };
  const takeFrom =
    (into: keyof typeof removed, owns: (v: unknown) => boolean) =>
    (values: unknown[]) => {
      const { kept, removed: taken } = takeOut(values, owns);
      removed[into] = taken;
      return kept;
    };
  await input.lists({
    home: takeFrom("homeBlocks", contents.owns.homeBlock),
    sidebar: takeFrom("sidebarItems", contents.owns.sidebarItem),
    buttons: takeFrom("actionButtons", contents.owns.actionButton),
  });

  // Only what is ACTIVE at this moment, and still in this space, moves, and only
  // what moved is listed.
  const playbookIds = contents.playbooks.map((p) => p.id);
  const pausedPlaybooks = playbookIds.length
    ? await tx
        .update(playbooks)
        .set({ status: "paused", updatedAt: new Date() })
        .where(
          and(
            eq(playbooks.workspaceId, workspaceId),
            inArray(playbooks.id, playbookIds),
            eq(playbooks.status, "active")
          )
        )
        .returning({ id: playbooks.id })
    : [];
  await owePlaybookStatusChanges(tx, {
    changes: pausedPlaybooks.map((p) => ({
      playbookId: p.id,
      from: "active",
      to: "paused",
    })),
    userId,
    workspaceId,
  });
  const automationIds = contents.automations.map((a) => a.id);
  const pausedAutomations = automationIds.length
    ? await setAutomationStatus(tx, {
        where: and(
          eq(automations.workspaceId, workspaceId),
          inArray(automations.id, automationIds)
        ),
        from: "active",
        to: "paused",
        // A due slot left on the row would be a missed run to catch up.
        set: { nextRunAt: null },
      })
    : [];

  const triggers = new Set(
    contents.automations.filter((a) => a.ofPlaybook).map((a) => a.id)
  );
  const pack = packs.find((p) => p.slug === slug)!;
  return {
    packs: [
      {
        ...pack,
        off: {
          at: new Date().toISOString(),
          by: userId,
          hidden: {
            kinds: contents.kinds.map((k) => k.slug),
            views: contents.views.map((v) => v.id),
          },
          paused: {
            playbooks: pausedPlaybooks.map((p) => p.id),
            automations: pausedAutomations.map((a) => a.id),
          },
          removed,
        },
      },
    ],
    touched: {
      types: contents.kinds.length,
      views: contents.views.length,
      processes: pausedPlaybooks.length,
      automations: pausedAutomations.filter((a) => !triggers.has(a.id)).length,
    },
    skipped: [],
    changed: { playbooks: [], automations: [] },
    resumedPlaybooks: [],
  };
}

/**
 * What another extension that is OFF hid or paused and this one also brings:
 * it is shown and running while this one is on, so it comes back and leaves the
 * other's record. The one rule for it, asked when this one is switched on and
 * when it is composed onto the space.
 */
function handBack(
  other: TemplatePackOff,
  contents: ExtensionContents
): { back: TemplatePackOff; rest: TemplatePackOff } {
  const split = <T>(values: T[], mine: (v: T) => boolean) => ({
    back: values.filter(mine),
    rest: values.filter((v) => !mine(v)),
  });
  const ids = (rows: Array<{ id: string }>) => {
    const set = new Set(rows.map((r) => r.id));
    return (id: string) => set.has(id);
  };
  const kindSlugs = new Set(contents.kinds.map((k) => k.slug));
  const kinds = split(other.hidden.kinds, (s) => kindSlugs.has(s));
  const viewIds = split(other.hidden.views, ids(contents.views));
  const pbs = split(other.paused.playbooks, ids(contents.playbooks));
  const autos = split(other.paused.automations, ids(contents.automations));
  const value = (owns: (v: unknown) => boolean) => (v: unknown) =>
    owns(isTakenOut(v) ? v.value : v);
  const blocks = split(
    other.removed.homeBlocks,
    value(contents.owns.homeBlock)
  );
  const items = split(
    other.removed.sidebarItems,
    value(contents.owns.sidebarItem)
  );
  const buttons = split(
    other.removed.actionButtons,
    value(contents.owns.actionButton)
  );
  const part = (side: "back" | "rest"): TemplatePackOff => ({
    at: other.at,
    by: other.by,
    hidden: { kinds: kinds[side], views: viewIds[side] },
    paused: { playbooks: pbs[side], automations: autos[side] },
    removed: {
      homeBlocks: blocks[side],
      sidebarItems: items[side],
      actionButtons: buttons[side],
    },
  });
  return { back: part("back"), rest: part("rest") };
}

/** {@link handBack} over every other pack that is off with a readable record. */
function handBackFrom(
  packs: TemplatePackEntry[],
  slug: string,
  contents: ExtensionContents
): { back: TemplatePackOff[]; packs: TemplatePackEntry[] } {
  const out = {
    back: [] as TemplatePackOff[],
    packs: [] as TemplatePackEntry[],
  };
  for (const other of packs) {
    if (other.slug === slug || !other.off || "unreadable" in other.off)
      continue;
    const { back, rest } = handBack(other.off, contents);
    out.back.push(back);
    out.packs.push({ ...other, off: rest });
  }
  return out;
}

async function switchOn(
  tx: Tx,
  input: {
    workspaceId: string;
    slug: string;
    packs: TemplatePackEntry[];
    contents: ExtensionContents | null;
    /** Counted with their playbook, not beside it. */
    triggers: Set<string>;
    lists: EditLists;
    userId: string;
  }
): Promise<Change> {
  const { workspaceId, slug, packs, contents } = input;
  const pack = packs.find((p) => p.slug === slug)!;
  if (!pack.off || "unreadable" in pack.off)
    return refuse("PRECONDITION_FAILED", UNREADABLE_OFF(slug));
  const { off, ...onAgain } = pack;
  const written: TemplatePackEntry[] = [onAgain];
  const toRestore = [off as TemplatePackOff];
  const skipped: string[] = [];

  const others = packs.filter((p) => p.slug !== slug && p.off);
  if (others.length > 0 && !contents)
    skipped.push(
      `anything it shares with ${others.map((p) => `"${p.slug}"`).join(", ")}, which is off too (its template cannot be read)`
    );
  if (contents) {
    const shared = handBackFrom(packs, slug, contents);
    toRestore.push(...shared.back);
    written.push(...shared.packs);
  }
  const restored = await restore(tx, {
    workspaceId,
    userId: input.userId,
    toRestore,
    triggers: input.triggers,
    lists: input.lists,
    homeKey: homeBlockKey,
  });
  return {
    ...restored,
    packs: written,
    skipped: [...skipped, ...restored.skipped],
  };
}

/** Show, resume and put back what these records list. */
async function restore(
  tx: Tx,
  input: {
    workspaceId: string;
    toRestore: TemplatePackOff[];
    userId: string;
    triggers: Set<string>;
    lists: EditLists;
    /** When a home block to put back is there already. */
    homeKey: (block: unknown) => string;
  }
): Promise<Omit<Change, "packs">> {
  const { workspaceId, toRestore } = input;
  const skipped: string[] = [];
  const all = <T>(of: (o: TemplatePackOff) => T[]) => [
    ...new Set(toRestore.flatMap(of)),
  ];
  const want: TemplatePackOff = {
    at: "",
    by: "",
    hidden: {
      kinds: all((o) => o.hidden.kinds),
      views: all((o) => o.hidden.views),
    },
    paused: {
      playbooks: all((o) => o.paused.playbooks),
      automations: all((o) => o.paused.automations),
    },
    removed: {
      homeBlocks: all((o) => o.removed.homeBlocks),
      sidebarItems: all((o) => o.removed.sidebarItems),
      actionButtons: all((o) => o.removed.actionButtons),
    },
  };
  const live = await rowsOf(tx as unknown as typeof db, workspaceId, want);

  // ── Kinds and views: nothing to write, the record going is what shows them
  const kindSlugs = new Set(live.kinds.map((k) => k.slug));
  const gone = (n: number, one: string, many: string) => {
    if (n > 0) skipped.push(`${counted(n, one, many)} deleted or moved since`);
  };
  const goneKind = (n: number, kind: string) => {
    if (n > 0) skipped.push(`${countedKind(n, kind)} deleted or moved since`);
  };
  gone(
    want.hidden.kinds.filter((s) => !kindSlugs.has(s)).length,
    "type",
    "types"
  );
  goneKind(want.hidden.views.length - live.views.length, "view");

  // ── Processes and automations: only one still paused is started again ────
  goneKind(want.paused.playbooks.length - live.playbooks.length, "playbook");
  goneKind(
    want.paused.automations.length - live.automations.length,
    "automation"
  );
  const resumed = live.playbooks.length
    ? await tx
        .update(playbooks)
        .set({ status: "active", updatedAt: new Date() })
        .where(
          and(
            eq(playbooks.workspaceId, workspaceId),
            inArray(
              playbooks.id,
              live.playbooks.map((p) => p.id)
            ),
            eq(playbooks.status, "paused")
          )
        )
        .returning({ id: playbooks.id })
    : [];
  await owePlaybookStatusChanges(tx, {
    changes: resumed.map((p) => ({
      playbookId: p.id,
      from: "paused",
      to: "active",
    })),
    userId: input.userId,
    workspaceId,
  });
  const resumedPlaybooks = new Set(resumed.map((p) => p.id));
  const resumedAutomations: string[] = [];
  const now = new Date();
  for (const a of live.automations) {
    const moved = await setAutomationStatus(tx, {
      id: a.id,
      where: eq(automations.workspaceId, workspaceId),
      from: "paused",
      to: "active",
      // The next slot from now, as `automations.activate` plans it: runs
      // missed while it was off are never caught up.
      set: {
        nextRunAt:
          a.triggerType === "cron"
            ? nextCronRunAtFor(a.triggerConfig, now)
            : null,
      },
    });
    if (moved.length > 0) resumedAutomations.push(a.id);
  }
  const changed = {
    playbooks: live.playbooks.filter((p) => !resumedPlaybooks.has(p.id)),
    automations: live.automations.filter(
      (a) => !resumedAutomations.includes(a.id)
    ),
  };

  // ── The space's lists ────────────────────────────────────────────────────
  const values = (removed: unknown[]) =>
    // A value stored without its place goes to the end.
    removed.map((v): TakenOut =>
      isTakenOut(v) ? v : { at: Number.MAX_SAFE_INTEGER, value: v }
    );
  // A block, item or button that shows a view, process or automation deleted
  // meanwhile would point at nothing.
  const liveIds = new Set(
    (
      await Promise.all([
        tx
          .select({ id: views.id })
          .from(views)
          .where(eq(views.workspaceId, workspaceId)),
        tx
          .select({ id: playbooks.id })
          .from(playbooks)
          .where(eq(playbooks.workspaceId, workspaceId)),
        tx
          .select({ id: automations.id })
          .from(automations)
          .where(eq(automations.workspaceId, workspaceId)),
      ])
    )
      .flat()
      .map((r) => r.id)
  );
  const pointsAtLive = ({ value }: TakenOut) => {
    const v = bag(value);
    if (typeof v.viewId === "string") return liveIds.has(v.viewId);
    return v.kind === "playbook" || v.kind === "automation"
      ? liveIds.has(String(v.ref))
      : true;
  };
  const back = (removed: unknown[], words: [string, string]) => {
    const found = values(removed).filter(pointsAtLive);
    const lost = removed.length - found.length;
    if (lost > 0)
      skipped.push(
        `${counted(lost, ...words)} that pointed at something deleted`
      );
    return found;
  };
  await input.lists({
    home: (blocks, hasHome) => {
      if (!hasHome) {
        gone(want.removed.homeBlocks.length, "home block", "home blocks");
        return blocks;
      }
      return putBack(
        blocks,
        back(want.removed.homeBlocks, ["home block", "home blocks"]),
        input.homeKey
      );
    },
    sidebar: (items) =>
      putBack(
        items,
        back(want.removed.sidebarItems, ["sidebar item", "sidebar items"]),
        itemKey
      ),
    buttons: (placements) =>
      putBack(
        placements,
        back(want.removed.actionButtons, ["button", "buttons"]),
        buttonKey
      ),
  });

  return {
    touched: {
      types: kindSlugs.size,
      views: live.views.length,
      processes: resumed.length,
      automations: resumedAutomations.filter((id) => !input.triggers.has(id))
        .length,
    },
    skipped,
    changed,
    resumedPlaybooks: [...resumedPlaybooks],
  };
}

// ── Composing an extension while another is off ─────────────────────────────

/** What was just composed, as the template it came from. */
const composedTemplate = async (slug: string, definition: unknown) =>
  ({
    workspaceDefinition: definition,
    // The processes and buttons are the package's, not the definition's.
    packageDefinition:
      (await resolveWorkspaceTemplate(slug))?.packageDefinition ?? {},
  }) as unknown as ResolvedWorkspaceTemplate;

/**
 * Hand a composed extension what it declares that another one, switched off,
 * hid or paused on the space, and record the compose (`record`, the compose
 * door's own pack write) in the SAME transaction under the space's row lock: a
 * switch running beside it reads either all of it or none. Called after the
 * compose's own merge, and does not place twice what that already placed on
 * the home or the sidebar. Safe to repeat. Answers the packs as recorded.
 */
export async function handBackToComposed(input: {
  workspaceId: string;
  slug: string;
  userId: string;
  /** What was just composed. */
  definition: unknown;
  record?: (packs: TemplatePackEntry[]) => TemplatePackEntry[];
}): Promise<TemplatePackEntry[]> {
  const { workspaceId, slug, userId } = input;
  const contents = await readExtensionContents({
    workspaceId,
    slug,
    extension: declaredBy(await composedTemplate(slug, input.definition)),
    others: [],
    claim: "declared",
  });

  const echoes = holdEchoes(eventRepository);
  const done = await db.transaction(async (tx) => {
    const row = await lockSpace(tx, workspaceId);
    const shared = handBackFrom(extensionsOf(row).packs, slug, contents);
    const restored = await restore(tx, {
      workspaceId,
      userId,
      toRestore: shared.back,
      triggers: new Set(),
      lists: (edit) =>
        editLists(
          tx,
          echoes.repo,
          workspaceId,
          userId,
          (row.settings ?? {}) as WorkspaceSettings,
          edit
        ),
      homeKey: homeContentKey,
    });
    const written = await writeTemplateState(tx, workspaceId, (current) => {
      const packs = (current?.packs ?? []).map(
        (p) => shared.packs.find((c) => c.slug === p.slug) ?? p
      );
      return { packs: input.record ? input.record(packs) : packs };
    });
    const owed = await oweSpaceUpdate(tx, workspaceId, userId);
    return {
      resumed: restored.resumedPlaybooks,
      packs: written?.packs ?? [],
      owed,
    };
  });
  await echoes.flush();
  await dispatchOwed(done.owed);
  for (const playbookId of done.resumed)
    await convergePlaybookActivatorsSafely({ playbookId, userId });
  return done.packs;
}

/** Two records of one switch-off, as one: the first, plus what came after. */
function joinOff(first: TemplatePackOff, more: TemplatePackOff) {
  const both = <T>(of: (o: TemplatePackOff) => T[]) => [
    ...new Set([...of(first), ...of(more)]),
  ];
  return {
    ...first,
    hidden: {
      kinds: both((o) => o.hidden.kinds),
      views: both((o) => o.hidden.views),
    },
    paused: {
      playbooks: both((o) => o.paused.playbooks),
      automations: both((o) => o.paused.automations),
    },
    removed: {
      homeBlocks: both((o) => o.removed.homeBlocks),
      sidebarItems: both((o) => o.removed.sidebarItems),
      actionButtons: both((o) => o.removed.actionButtons),
    },
  } satisfies TemplatePackOff;
}

/**
 * An extension a person switched off WHILE it was being composed: the rows the
 * compose added after the switch are hidden and paused too, and join its `off`
 * record, so switching it on brings them back with the rest. The person's
 * switch is the later act, so it stands. Answers whether it is still off.
 */
export async function keepComposedOff(input: {
  workspaceId: string;
  slug: string;
  userId: string;
  /** What was just composed. */
  definition: unknown;
}): Promise<boolean> {
  const { workspaceId, slug, userId } = input;
  const own = await composedTemplate(slug, input.definition);
  // Read outside the lock (templates may come over HTTP), so read again when
  // the space changed before it was taken.
  for (let attempt = 0; attempt < 3; attempt++) {
    const space = await readSpace(workspaceId);
    const pack = space.packs.find((p) => p.slug === slug);
    if (!pack || !isPackOff(pack)) return false;
    const templates = await readTemplates(space);
    const read = await contentsFor(space, slug, templates.set(slug, own));
    if ("refusal" in read) {
      logger.warn(
        { workspaceId, extension: slug, reason: read.refusal },
        "switched off while it was composed: what the compose added could not be told apart, so it still shows"
      );
      return true;
    }
    const echoes = holdEchoes(eventRepository);
    const done = await db.transaction(async (tx) => {
      const row = await lockSpace(tx, workspaceId);
      const now = extensionsOf(row);
      if (!sameExtensions(space, now)) return "changed" as const;
      const first = now.packs.find((p) => p.slug === slug)!.off!;
      // Nothing can be added to a record that cannot be read.
      if ("unreadable" in first) return null;
      const change = await switchOff(tx, {
        workspaceId,
        slug,
        packs: now.packs,
        contents: read.contents,
        userId,
        lists: (edit) =>
          editLists(
            tx,
            echoes.repo,
            workspaceId,
            userId,
            (row.settings ?? {}) as WorkspaceSettings,
            edit
          ),
      });
      const off = joinOff(first, change.packs[0]!.off as TemplatePackOff);
      await writeTemplateState(tx, workspaceId, (current) => ({
        packs: (current?.packs ?? []).map((p) =>
          p.slug === slug ? { ...p, off } : p
        ),
      }));
      return oweSpaceUpdate(tx, workspaceId, userId);
    });
    if (done === "changed") continue;
    if (done) {
      await echoes.flush();
      await dispatchOwed(done);
    }
    return true;
  }
  return refuse(
    "CONFLICT",
    `The extensions of this space kept changing while "${slug}" was applied. Try again.`
  );
}

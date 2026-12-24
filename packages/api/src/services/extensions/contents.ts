/**
 * What an EXTENSION (a template composed onto a space, `settings.template.
 * packs`) brought to THIS space: what its definition declares, minus what the
 * space's own template declares, minus what another extension that is ON
 * declares, found among the space's live rows.
 *
 * A row's provenance stamp wins where there is one (playbook `metadata.
 * marketSource.packageSlug`, view and automation `metadata.installedByPackage`,
 * a rule's seed). An older row has none and matches by NAME, and says so
 * (`matchedBy: "name"`). A name proves nothing: the same name may be the
 * person's own. So what is read to be SWITCHED OFF (`claim: "owned"`) holds
 * only stamped rows; a row matched by name alone is listed apart, in `byName`,
 * and stays as it is. `label-unlabelled.ts` stamps the old rows it can prove.
 * A view the person renamed that carries no stamp is not the extension's any
 * more either. Kinds carry no stamp the reader needs, so they always match by
 * slug (a slug cannot be renamed).
 *
 * Reads only. `switch.ts` is the one writer.
 */
import {
  and,
  automations,
  db,
  eq,
  homeTileKey,
  inArray,
  links,
  liveLinkWhere,
  ne,
  or,
  playbookAutomations,
  playbooks,
  profiles,
  sidebarItemKey,
  views,
} from "@synap/database";
import { ProfileScope } from "@synap/database/schema";
import { readLegacyBlock } from "@synap-core/types/blocks";
import type { ResolvedWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import {
  ACTIVATOR_ROLE,
  rulesOfSeedTemplate,
} from "../playbooks/playbook-activators.js";
import {
  FLOW_ROLE,
  LINK_ROLE,
  RETIRED_SCHEDULE_ROLE,
} from "../playbooks/playbook-automation-links.js";
import { INSTALLED_BY_PACKAGE_KEY } from "../automations/server-metadata.js";

type Bag = Record<string, unknown>;
type SidebarItem = Parameters<typeof sidebarItemKey>[0];

const lower = (s: string) => s.toLowerCase();
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const bags = (v: unknown): Bag[] => (Array.isArray(v) ? v.map(bag) : []);
const text = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

/** What one template declares, as the keys its live rows are matched on. */
export interface Declared {
  kinds: Set<string>;
  views: Set<string>;
  /** Lower-cased names. */
  playbooks: Set<string>;
  /** Lower-cased names, and `key:<templateKey>`. */
  automations: Set<string>;
  homeTiles: Set<string>;
  /** Names of the views placed on the home. */
  homeViews: Set<string>;
  sidebar: Set<string>;
  actions: Set<string>;
}

const viewNameOf = (v: Bag) => text(v.name) ?? text(v.displayName);

const actionKey = (p: Bag, ref: string) =>
  [p.profileSlug, p.surface, p.kind, lower(ref)].join("::");

export function declaredBy(template: ResolvedWorkspaceTemplate): Declared {
  const ws = template.workspaceDefinition as unknown as Bag;
  const pkg = template.packageDefinition as unknown as Bag;
  const declaredViews = bags(ws.views);
  const nameOfSlug = new Map(
    declaredViews.map((v) => [text(v.slug), viewNameOf(v)])
  );
  const names = (list: Bag[], of: (b: Bag) => string | undefined) =>
    new Set(list.map(of).filter((n): n is string => !!n));
  const autos = [...bags(ws.flowAutomations), ...bags(pkg.automations)];
  return {
    kinds: names(bags(ws.profiles), (p) => text(p.slug)),
    // A bento or flow view is never created by a compose (the reconcile
    // defers it), so a live one of that name is the person's own.
    views: names(
      declaredViews.filter((v) => v.type !== "bento" && v.type !== "flow"),
      viewNameOf
    ),
    playbooks: names(bags(pkg.playbooks), (p) => {
      const name = text(p.name);
      return name && lower(name);
    }),
    automations: new Set(
      autos.flatMap((a) => [
        ...(text(a.name) ? [lower(text(a.name)!)] : []),
        ...(text(a.key) ? [`key:${text(a.key)}`] : []),
      ])
    ),
    homeTiles: new Set(
      bags(ws.bentoLayout).map((b) => homeTileKey({ kind: "widget", ...b }))
    ),
    homeViews: names(
      bags(ws.bentoViewBlocks),
      (b) => nameOfSlug.get(text(b.viewSlug)) ?? text(b.viewName)
    ),
    sidebar: new Set(
      bags(bag(ws.layoutConfig).sidebarItems).map((i) =>
        sidebarItemKey(i as unknown as SidebarItem)
      )
    ),
    actions: new Set(
      bags(pkg.actionPlacements).map((p) => actionKey(p, String(p.ref)))
    ),
  };
}

export interface ExtensionRow {
  id: string;
  name: string;
  /** `name`: an older row with no provenance stamp, matched by its name. */
  matchedBy: "stamp" | "name";
}
export interface ExtensionProcess extends ExtensionRow {
  status: string;
}

export interface ExtensionContents {
  kinds: Array<{ slug: string; name: string; id: string }>;
  views: ExtensionRow[];
  playbooks: ExtensionProcess[];
  /** `ofPlaybook`: it starts one of the playbooks above, so it is its trigger. */
  automations: Array<ExtensionProcess & { ofPlaybook?: true }>;
  /**
   * Rows that carry no stamp and bear a name this extension declares: shown to
   * the person, never hidden or paused. Empty for `claim: "declared"`, which
   * is what a switch-on or a compose puts back, whoever installed the row.
   */
  byName: {
    views: ExtensionRow[];
    playbooks: ExtensionProcess[];
    automations: Array<ExtensionProcess & { ofPlaybook?: true }>;
  };
  /** Is this stored value one the extension put there? */
  owns: {
    homeBlock: (value: unknown) => boolean;
    sidebarItem: (value: unknown) => boolean;
    actionButton: (value: unknown) => boolean;
  };
}

/**
 * The one ownership rule for a stamped or named row. What the space's template
 * or an extension that is ON also declares is never this one's, stamp or not.
 */
function matchRow(
  claim: "owned" | "declared",
  slug: string,
  stamp: string | undefined,
  declaredHere: boolean,
  declaredElsewhere: boolean
): "stamp" | "name" | null {
  if (declaredElsewhere) return null;
  if (claim === "declared" && declaredHere) return "name";
  if (stamp) return stamp === slug ? "stamp" : null;
  return declaredHere ? "name" : null;
}

/**
 * The automations that ARE a playbook's trigger (its activators, links and
 * clock), of these playbooks or among these automations. A `starter` row is
 * not one: that automation only runs the playbook, and may be anyone's.
 */
export async function playbookTriggerIds(
  by: "playbookId" | "automationId",
  ids: string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: playbookAutomations.automationId })
    .from(playbookAutomations)
    .where(
      and(
        inArray(playbookAutomations[by], ids),
        inArray(playbookAutomations.role, [
          ACTIVATOR_ROLE,
          LINK_ROLE,
          FLOW_ROLE,
          RETIRED_SCHEDULE_ROLE,
        ])
      )
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * The live kinds of these slugs a space can hold: its own, the pod's and the
 * shared ones, never another space's own kind of the same slug. The switch
 * records slugs by this rule and reads them back by it.
 */
export const liveKindsWhere = (workspaceId: string, slugs: string[]) =>
  and(
    inArray(profiles.slug, slugs),
    eq(profiles.isActive, true),
    or(
      eq(profiles.workspaceId, workspaceId),
      inArray(profiles.scope, [ProfileScope.SYSTEM, ProfileScope.SHARED])
    )
  );

/**
 * The live rows of these declared kinds, by slug, in one read: the space's own
 * or a shared one, never the pod's system kinds.
 */
export async function readDeclaredKinds(
  workspaceId: string,
  slugs: string[]
): Promise<Map<string, ExtensionContents["kinds"][number]>> {
  const kindRows = slugs.length
    ? await db
        .select({
          id: profiles.id,
          slug: profiles.slug,
          name: profiles.displayName,
          scope: profiles.scope,
          workspaceId: profiles.workspaceId,
        })
        .from(profiles)
        .where(liveKindsWhere(workspaceId, slugs))
    : [];
  const kinds = new Map<string, ExtensionContents["kinds"][number]>();
  // The space's own row first: it is the one the space reads.
  for (const k of kindRows.sort(
    (a, b) =>
      Number(b.workspaceId === workspaceId) -
      Number(a.workspaceId === workspaceId)
  )) {
    // A system kind (company, task…) is the pod's: an extension that adds
    // fields to it did not bring it.
    if (k.scope === ProfileScope.SYSTEM || kinds.has(k.slug)) continue;
    kinds.set(k.slug, { slug: k.slug, name: k.name, id: k.id });
  }
  for (const k of kindRows)
    if (k.scope === ProfileScope.SYSTEM) kinds.delete(k.slug);
  return kinds;
}

export async function readExtensionContents(input: {
  workspaceId: string;
  slug: string;
  extension: Declared;
  /** The space's own template, base's defaults, and every other ON extension. */
  others: Declared[];
  /**
   * `owned` (default): what is this extension's to hide, so a row another one
   * stamped is not. `declared`: what it needs shown while it is on, whoever
   * installed the row first.
   */
  claim?: "owned" | "declared";
}): Promise<ExtensionContents> {
  const { workspaceId, slug, extension, others } = input;
  const claim = input.claim ?? "owned";
  const elsewhere = (of: keyof Declared, ...keys: string[]) =>
    others.some((o) => keys.some((k) => o[of].has(k)));

  // ── Kinds ───────────────────────────────────────────────────────────────
  const kinds = await readDeclaredKinds(
    workspaceId,
    [...extension.kinds].filter((k) => !elsewhere("kinds", k))
  );

  // ── Views ───────────────────────────────────────────────────────────────
  const liveViews = await db
    .select({
      id: views.id,
      name: views.name,
      type: views.type,
      metadata: views.metadata,
    })
    .from(views)
    .where(eq(views.workspaceId, workspaceId));
  const allViews = liveViews.flatMap((v): ExtensionRow[] => {
    const meta = bag(v.metadata);
    // The space's Home is the space's, whoever created it.
    if (meta.homeScope === "workspace") return [];
    const matchedBy = matchRow(
      claim,
      slug,
      text(meta[INSTALLED_BY_PACKAGE_KEY]),
      v.type !== "bento" && v.type !== "flow" && extension.views.has(v.name),
      elsewhere("views", v.name)
    );
    return matchedBy ? [{ id: v.id, name: v.name, matchedBy }] : [];
  });
  // What the switch acts on is what a stamp proves; a name alone is listed.
  const bySwitch = <T extends { matchedBy: "stamp" | "name" }>(rows: T[]) =>
    claim === "owned"
      ? {
          acts: rows.filter((r) => r.matchedBy === "stamp"),
          byName: rows.filter((r) => r.matchedBy === "name"),
        }
      : { acts: rows, byName: [] as T[] };
  const { acts: ownedViews, byName: viewsByName } = bySwitch(allViews);
  const byNameViewIds = new Set(viewsByName.map((v) => v.id));

  // ── Playbooks ───────────────────────────────────────────────────────────
  const livePlaybooks = await db
    .select({
      id: playbooks.id,
      name: playbooks.name,
      status: playbooks.status,
      metadata: playbooks.metadata,
    })
    .from(playbooks)
    .where(
      and(
        eq(playbooks.workspaceId, workspaceId),
        ne(playbooks.status, "archived")
      )
    );
  const allPlaybooks = livePlaybooks.flatMap((p): ExtensionProcess[] => {
    const name = lower(p.name);
    const matchedBy = matchRow(
      claim,
      slug,
      text(bag(bag(p.metadata).marketSource).packageSlug),
      extension.playbooks.has(name),
      elsewhere("playbooks", name)
    );
    return matchedBy
      ? [{ id: p.id, name: p.name, status: p.status, matchedBy }]
      : [];
  });
  const { acts: ownedPlaybooks, byName: playbooksByName } =
    bySwitch(allPlaybooks);
  const playbookIds = new Set(ownedPlaybooks.map((p) => p.id));

  // ── Automations: installed by it, compiled from its rules, or the triggers
  // of its playbooks ────────────────────────────────────────────────────────
  const triggerIds = await playbookTriggerIds("playbookId", [...playbookIds]);
  const ruleIds = (await rulesOfSeedTemplate(slug)).map((r) => r.id);
  const ruleAutomationIds = new Set(
    ruleIds.length
      ? (
          await db
            .select({ id: links.toId })
            .from(links)
            .where(
              and(
                eq(links.fromType, "skill"),
                inArray(links.fromId, ruleIds),
                eq(links.toType, "automation"),
                eq(links.linkType, "activates"),
                liveLinkWhere()
              )
            )
        ).map((r) => r.id)
      : []
  );
  const liveAutomations = await db
    .select({
      id: automations.id,
      name: automations.name,
      status: automations.status,
      metadata: automations.metadata,
    })
    .from(automations)
    .where(
      and(
        eq(automations.workspaceId, workspaceId),
        ne(automations.status, "archived")
      )
    );
  const allAutomations = liveAutomations.flatMap(
    (a): ExtensionContents["automations"] => {
      const row = { id: a.id, name: a.name, status: a.status };
      if (triggerIds.has(a.id))
        return [{ ...row, matchedBy: "stamp", ofPlaybook: true }];
      if (ruleAutomationIds.has(a.id)) return [{ ...row, matchedBy: "stamp" }];
      const meta = bag(a.metadata);
      const keys = [
        lower(a.name),
        ...(text(meta.templateKey) ? [`key:${text(meta.templateKey)}`] : []),
      ];
      const matchedBy = matchRow(
        claim,
        slug,
        text(meta[INSTALLED_BY_PACKAGE_KEY]),
        keys.some((k) => extension.automations.has(k)),
        elsewhere("automations", ...keys)
      );
      return matchedBy ? [{ ...row, matchedBy }] : [];
    }
  );
  const { acts: ownedAutomations, byName: automationsByName } =
    bySwitch(allAutomations);
  const automationIds = new Set(ownedAutomations.map((a) => a.id));

  // ── What it put in the space's own lists ─────────────────────────────────
  const viewIds = new Set(ownedViews.map((v) => v.id));
  const viewName = new Map(liveViews.map((v) => [v.id, v.name]));
  const refName = new Map(
    [...livePlaybooks, ...liveAutomations].map((r) => [r.id, r.name])
  );
  const declaredOnlyHere = (of: keyof Declared, key: string | undefined) =>
    !!key && extension[of].has(key) && !elsewhere(of, key);

  return {
    kinds: [...kinds.values()],
    views: ownedViews,
    playbooks: ownedPlaybooks,
    automations: ownedAutomations,
    byName: {
      views: viewsByName,
      playbooks: playbooksByName,
      automations: automationsByName,
    },
    owns: {
      homeBlock: (value) => {
        const raw = bag(value);
        const block = readLegacyBlock(raw);
        // The home merge names what it adds `overlay-…`; a tile without that
        // id was placed by the person, even when it is the same tile.
        const merged = String(raw.id ?? "").startsWith("overlay-");
        if (block?.kind === "view")
          return (
            viewIds.has(block.viewId) ||
            (merged &&
              !byNameViewIds.has(block.viewId) &&
              declaredOnlyHere("homeViews", viewName.get(block.viewId)))
          );
        return merged && declaredOnlyHere("homeTiles", homeTileKey(raw));
      },
      sidebarItem: (value) => {
        const item = bag(value) as unknown as SidebarItem;
        if (item.profileSlug && kinds.has(item.profileSlug)) return true;
        if (item.viewId && viewIds.has(item.viewId)) return true;
        // A view that stays shows in the sidebar: it may be the person's own.
        if (item.viewId && byNameViewIds.has(item.viewId)) return false;
        // A template names a view; the stored item holds the id it resolved to.
        const name = item.viewId ? viewName.get(item.viewId) : undefined;
        return declaredOnlyHere(
          "sidebar",
          name ? `viewName:${name}` : sidebarItemKey(item)
        );
      },
      actionButton: (value) => {
        const p = bag(value);
        const ref = String(p.ref ?? "");
        return (
          playbookIds.has(ref) ||
          automationIds.has(ref) ||
          declaredOnlyHere("actions", actionKey(p, refName.get(ref) ?? ref))
        );
      },
    },
  };
}

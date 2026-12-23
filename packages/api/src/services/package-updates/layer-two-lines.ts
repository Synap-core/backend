/**
 * What an accepted update writes on a space beyond its types, views,
 * automations and playbooks (each has its own rows): one line per item, by
 * name, so the person reads it before their yes.
 *
 * One reader per layer-2 kind, required by the type: a kind added to
 * `LAYER_TWO_KEYS` without one stops the build. A kind whose applier decides
 * item by item (rules, skills) is asked in its own dry run; what it would leave
 * as it is has no line.
 */
import {
  and,
  capabilities,
  cpCatalogCache,
  db,
  eq,
  inArray,
  isNull,
  or,
  widgetDefinitions,
  workspaces,
  type WorkspaceSettings,
} from "@synap/database";
import { humanizeToken, resolveObjectNoun } from "@synap-core/types/vocabulary";

import { deepEqual } from "../capabilities/market-source.js";
import { packageCellTypeKey } from "../cells/install-cell-from-definition.js";
import type { DeclaredAutomation } from "../automations/template-automation-row.js";
import type { ActionPlacement } from "../package-apply-post-workspace.js";
import {
  applyTemplateRules,
  readTemplateRules,
} from "../rules/template-rules.js";
import { applyTemplateSkills } from "../skills/template-skills.js";
import type { LayerTwoKey } from "../template-apply/layer-two-keys.js";

export interface LayerTwoLines {
  /** Added, or brought up to date where nobody's edit is at stake. */
  applied: string[];
  /** The space's own copy differs, and the template's takes its place. */
  replaced: string[];
  /** Not made: the person took away what it needs. With why. */
  leftOut?: string[];
}

interface At {
  workspaceId: string;
  userId: string;
  slug: string;
  /** The template's own, by which a button knows a deleted one. */
  automations?: readonly DeclaredAutomation[];
}
type Item = Record<string, unknown>;
type Reader = (items: unknown[], at: At) => Promise<Partial<LayerTwoLines>>;

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const itemOf = (v: unknown): Item =>
  v && typeof v === "object" ? (v as Item) : { key: v };
/** What the template calls an item, else its key as words. */
const nameOf = (v: unknown): string => {
  const i = itemOf(v);
  const name =
    text(i.label) ?? text(i.name) ?? text(itemOf(i.definition ?? {}).name);
  return name ?? humanizeToken(text(i.templateKey) ?? text(i.key) ?? "");
};
const line = (kind: string, name: string, more = ""): string =>
  `${resolveObjectNoun(kind)} "${name}"${more}`;
const UP_TO_DATE = ": brought up to date";

const READERS: Record<LayerTwoKey, Reader | "has its own rows"> = {
  automations: "has its own rows",
  playbooks: "has its own rows",

  capabilities: async (items, at) => {
    const keyOf = (v: unknown) => {
      const i = itemOf(v);
      return text(i.templateKey) ?? text(itemOf(i.definition ?? {}).key) ?? "";
    };
    const keys = items.map(keyOf);
    const [held, named] = await Promise.all([
      db
        .select({ key: capabilities.templateKey })
        .from(capabilities)
        .where(
          and(
            inArray(capabilities.templateKey, keys),
            or(
              isNull(capabilities.workspaceId),
              eq(capabilities.workspaceId, at.workspaceId)
            )
          )
        ),
      db
        .select({ slug: cpCatalogCache.slug, name: cpCatalogCache.name })
        .from(cpCatalogCache)
        .where(
          and(
            eq(cpCatalogCache.kind, "capability"),
            inArray(cpCatalogCache.slug, keys)
          )
        ),
    ]);
    return {
      applied: items.map((item, n) =>
        line(
          "capability",
          named.find((c) => c.slug === keys[n])?.name ?? nameOf(item),
          held.some((c) => c.key === keys[n]) ? UP_TO_DATE : ""
        )
      ),
    };
  },

  loops: async (items) => ({
    applied: items.map((item) => line("loop", nameOf(item))),
  }),

  cells: async (items, at) => {
    const out: LayerTwoLines = { applied: [], replaced: [] };
    const keyOf = (v: unknown) =>
      packageCellTypeKey(at.slug, text(itemOf(v).key) ?? "");
    const held = await db
      .select({
        typeKey: widgetDefinitions.typeKey,
        code: widgetDefinitions.rendererSource,
      })
      .from(widgetDefinitions)
      .where(
        and(
          eq(widgetDefinitions.workspaceId, at.workspaceId),
          inArray(widgetDefinitions.typeKey, items.map(keyOf))
        )
      );
    for (const item of items) {
      const row = held.find((c) => c.typeKey === keyOf(item));
      if (!row) out.applied.push(line("cell", nameOf(item)));
      else if (row.code !== itemOf(item).code)
        out.replaced.push(line("cell", nameOf(item)));
      else out.applied.push(line("cell", nameOf(item), UP_TO_DATE));
    }
    return out;
  },

  actionPlacements: async (items, at) => {
    // The applier pulls every layer-2 door: loaded only for a template that
    // declares one.
    const { placementKey, placementTakenAway, resolvePlacementRow } =
      await import("../package-apply-post-workspace.js");
    const out: LayerTwoLines = { applied: [], replaced: [] };
    const [ws] = await db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, at.workspaceId))
      .limit(1);
    const stored = ((ws?.settings as WorkspaceSettings | null)
      ?.actionPlacements ?? []) as ActionPlacement[];
    for (const item of items as ActionPlacement[]) {
      const row = await resolvePlacementRow(item, at.workspaceId);
      const gone =
        row === undefined
          ? await placementTakenAway(item, {
              workspaceId: at.workspaceId,
              packageSlug: at.slug,
              automations: at.automations,
            })
          : null;
      if (gone) {
        (out.leftOut ??= []).push(`Button "${nameOf(item)}": ${gone}`);
        continue;
      }
      const next = row ? { ...item, ref: row.id } : item;
      const now = stored.find((s) => placementKey(s) === placementKey(next));
      if (!now) out.applied.push(line("action", nameOf(item)));
      else if (!deepEqual(now, next))
        out.replaced.push(line("action", nameOf(item)));
    }
    return out;
  },

  rules: async (items, at) => {
    const said = new Map(
      readTemplateRules(items).map((r) => [r.key, r.intent])
    );
    const outcomes = await applyTemplateRules({
      workspaceId: at.workspaceId,
      userId: at.userId,
      templateSlug: at.slug,
      rules: items,
      dryRun: true,
    });
    return {
      applied: outcomes.flatMap((o) =>
        o.status === "created" || o.status === "updated"
          ? [
              line(
                "rule",
                said.get(o.key) ?? o.key,
                o.status === "updated" ? UP_TO_DATE : ""
              ),
            ]
          : []
      ),
    };
  },

  skills: async (items, at) => {
    const outcomes = await applyTemplateSkills({
      workspaceId: at.workspaceId,
      userId: at.userId,
      skills: items,
      dryRun: true,
    });
    return {
      applied: outcomes.flatMap((o) =>
        o.status === "linked"
          ? [line("skill", humanizeToken(o.slug.split("/").pop()!))]
          : []
      ),
    };
  },
};

export async function layerTwoLines(
  body: Record<string, unknown>,
  at: At
): Promise<LayerTwoLines> {
  const out: LayerTwoLines = { applied: [], replaced: [] };
  for (const [key, read] of Object.entries(READERS)) {
    const items = body[key];
    if (typeof read === "string" || !Array.isArray(items) || !items.length)
      continue;
    const {
      applied = [],
      replaced = [],
      leftOut = [],
    } = await read(items, {
      ...at,
      automations: body.automations as DeclaredAutomation[] | undefined,
    });
    out.applied.push(...applied);
    out.replaced.push(...replaced);
    if (leftOut.length > 0) out.leftOut = [...(out.leftOut ?? []), ...leftOut];
  }
  return out;
}

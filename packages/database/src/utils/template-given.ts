/**
 * What a template (or an extension) GAVE a space: `settings.templateGiven`,
 * one record per package slug.
 *
 * Why: an item the template declares and the space does not hold is either new
 * or removed by a person, and the two look the same. An update may bring the
 * first and never, unasked, the second.
 *
 * Written at the end of every layer-1 pass (`reconcileWorkspaceFromDefinition`)
 * and once at birth. A record only grows: an item given and no longer held
 * stays listed, and that is what says a person removed it.
 *
 * A space older than the record: its first pass lists what it holds as given,
 * and what the template has and the space lacks as `unsure`: nobody can tell,
 * so it is asked about once, never brought back in silence.
 *
 * Every key is what the TEMPLATE calls the item, never a row's id: a view
 * deleted or made again keeps its key. A view the template renames carries its
 * key over (`formerNames`).
 *
 * NOT RECORDED: a bento or flow view (`report.views.deferred`). The re-sync
 * never creates one, so none can come back; the Home bento is recorded block
 * by block.
 *
 * WRITTEN AFTER the pass's changes, not with them (they are many statements,
 * in no one transaction). A crash in between leaves items the record does not
 * list: the next pass finds them held and lists them. Only one deleted before
 * that pass is missed, and then reads as new. Written before, a crash would list items the
 * space never got: they would read as removed, and stay hidden for good.
 */
import { createHash } from "node:crypto";
import { eq, sql as drizzleSql } from "drizzle-orm";
import { workspaces, type WorkspaceSettings } from "../schema/workspaces.js";
import { stableStringify } from "./stable-stringify.js";

export type TemplateGiven = NonNullable<
  WorkspaceSettings["templateGiven"]
>[string];

/** A long text or a whole config, as the record keeps it. */
export const templateTextPrint = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The key of one item, by what identifies it in the space. */
export const templateItemKey = {
  kind: (kind: string) => `kind:${kind}`,
  field: (kind: string, field: string) => `field:${kind}.${field}`,
  state: (kind: string, field: string, state: string) =>
    `state:${kind}.${field}.${state}`,
  /**
   * One thing a state says: its category, its colour. Its label is kept on
   * `state:` itself, and has this key only as a choice the person is offered.
   */
  statePart: (part: string, kind: string, field: string, state: string) =>
    `${part}:${kind}.${field}.${state}`,
  /** What a type says about itself; its value is a `templateTextPrint`. */
  about: (kind: string) => `about:${kind}`,
  /** What a new record says in a field; its value is that value. */
  starts: (kind: string, field: string) => `starts:${kind}.${field}`,
  /** How a type is drawn; its value is a `templateTextPrint`. */
  look: (kind: string) => `look:${kind}`,
  /** What a field is for its type (its reference, its amount). */
  role: (kind: string, field: string) => `role:${kind}.${field}`,
  /** The type a field points to; its value is that type. */
  points: (kind: string, field: string) => `points:${kind}.${field}`,
  /** The kind of link a field writes; its value is that kind of link. */
  links: (kind: string, field: string) => `links:${kind}.${field}`,
  /** Is a link required: "required", or "" when it is not. */
  required: (link: string) => `required:${link}`,
  /** The field that is a type's path; its value is that field. */
  path: (kind: string) => `path:${kind}`,
  view: (name: string) => `view:${name}`,
  document: (slug: string) => `document:${slug}`,
  link: (link: string) => `link:${link}`,
  relation: (slug: string) => `relation:${slug}`,
  /**
   * A rule, and what starts a playbook, that a person changed or deleted.
   * Listed once they take the template's: the value is what they said yes to.
   */
  rule: (key: string) => `rule:${key}`,
  trigger: (playbook: string) => `trigger:${playbook}`,
  /** An automation a loop made. */
  loopTrigger: (loop: string, name: string) => `loop:${loop}.${name}`,
  /** A Home block or a menu item that shows a view, by the view's name. */
  homeView: (name: string) => `home:view:${name}`,
  menuView: (name: string) => `menu:viewName:${name}`,
  automation: (a: { key?: string; name: string }) =>
    `automation:${a.key ?? a.name}`,
  /** An automation switched off once its playbook had the schedule. */
  movedSchedule: (name: string) => `moved:${name}`,
  /** A tile's identity carries its whole config: kept as a fingerprint. */
  home: (identity: string) => `home:${templateTextPrint(identity)}`,
  menu: (identity: string) => `menu:${identity}`,
};

/**
 * Why a pass left an item the template declares and the space does not hold:
 *   removed — the template gave it, so a person removed it;
 *   unsure  — the space is older than the record: new or removed, not known;
 *   waits   — new, and only an update a person accepts brings it;
 *   access  — it exists elsewhere on the pod, and using it here would widen
 *             who reaches it;
 *   edited  — the space holds it, and a person changed it since the template
 *             wrote it;
 *   maybe-edited — held, and written before the pod kept what it wrote.
 */
export type TemplateItemLeft =
  "removed" | "unsure" | "waits" | "access" | "edited" | "maybe-edited";

/**
 * One pass's reading: what the space held before it, what the pass added
 * (would add, in a dry run) and what it left. The value is what the template
 * says there (a state's label, a description, a starting value), "" for what
 * has none and for one that is not the template's.
 */
export interface TemplateItemsSeen {
  held: Record<string, string>;
  added: Record<string, string>;
  left: Record<
    string,
    {
      why: TemplateItemLeft;
      label: string;
      /** What it says here, as the record keeps it: a yes takes the template's. */
      now?: string;
      /** What a yes writes under its key: the template's version they took. */
      answer?: string;
      /** A yes changes what other spaces read too, or may. */
      shared?: true;
    }
  >;
  /**
   * Keys the pass never weighed (their type, their view or their field is not
   * here) and the record says nothing of: they stay unknown, by name.
   */
  passedOver?: readonly string[];
  /** The template's views and the names it gave them before. */
  views: ReadonlyArray<{ name: string; formerNames: readonly string[] }>;
}

const prefixOf = (key: string) => key.slice(0, key.indexOf(":"));
/** Every prefix of `templateItemKey`; "" = a state's part, named by its own. */
const PREFIXES = new Set(
  Object.values(templateItemKey).map((make) =>
    prefixOf(
      (make as (...parts: never[]) => string)(...(["", "", "", ""] as never[]))
    )
  )
);
/** The kind of a key: `link` of `link:a->b:c`, `part` of `tone:a.b.c`. */
const keyKind = (key: string) =>
  PREFIXES.has(prefixOf(key)) ? prefixOf(key) || "part" : "part";

/**
 * Every kind of key this software records, read off `templateItemKey`: a kind
 * added there is on the next record by itself, and not known on every one
 * written before it.
 */
export const TEMPLATE_RECORD_KINDS: readonly string[] = [...PREFIXES]
  .map((prefix) => prefix || "part")
  .sort();

/** What a record kept before it said so (`knows` absent). Never add to it. */
const FIRST_KINDS = ["kind", "field", "state", "view", "home", "menu"];

/**
 * Would this record list the key if the template had given the item? Then one
 * it does not list was never given; else nobody knows.
 */
export const recordKnows = (record: TemplateGiven, key: string): boolean => {
  const knows = record.knows ?? FIRST_KINDS;
  return knows.includes(keyKind(key)) || knows.includes(key);
};

/**
 * What the template gave under a key: "" = not known (no record, or one that
 * says nothing of it), undefined = it never gave one.
 */
export const givenBy = (
  record: TemplateGiven | undefined,
  key: string
): string | undefined =>
  record && !record.unsure.includes(key)
    ? (record.given[key] ?? (recordKnows(record, key) ? undefined : ""))
    : "";

/** The record under the template's names of today. Pure. */
export function carryFormerNames(
  record: TemplateGiven,
  views: TemplateItemsSeen["views"]
): TemplateGiven {
  const given = { ...record.given };
  const unsure = new Set(record.unsure);
  for (const { name, formerNames } of views)
    for (const former of formerNames)
      for (const key of [
        templateItemKey.view,
        templateItemKey.homeView,
        templateItemKey.menuView,
      ]) {
        const [was, is] = [key(former), key(name)];
        if (was in given) {
          given[is] ??= given[was]!;
          delete given[was];
        }
        if (unsure.delete(was) && !(is in given)) unsure.add(is);
      }
  return { ...record, given, unsure: [...unsure].sort() };
}

/** Did this package's template ever record on the space? */
export function hasTemplateRecord(
  settings: unknown,
  packageSlug: string | undefined
): boolean {
  return (
    !!packageSlug &&
    !!(settings as WorkspaceSettings | null)?.templateGiven?.[packageSlug]
  );
}

/**
 * On the record once it lists the template's automations (layer 2 brings them,
 * after the re-sync wrote the rest). Without it a missing one is unsure.
 */
export const AUTOMATIONS_LISTED = "automations:";

/** The mark a yes to a kind's `access` leaves on the record until it is used. */
export const accessKey = (kindKey: string) => `access:${kindKey}`;

/** The id of the tick box of one left item, on one space. */
export function templateItemChoiceId(workspaceId: string, key: string): string {
  const print = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return `item:${workspaceId}:${print}`;
}

/** The record after a pass. Pure. */
export function nextTemplateGiven(
  stored: TemplateGiven | undefined,
  seen: TemplateItemsSeen
): TemplateGiven {
  const before = stored && carryFormerNames(stored, seen.views);
  const given = { ...before?.given };
  for (const [key, label] of [
    ...Object.entries(seen.held),
    ...Object.entries(seen.added),
  ])
    given[key] = label || given[key] || "";
  // Left as unsure, or in another space: neither was given here. Nor a Home
  // tile a person may have changed: its key is the template's new one.
  const unsure = new Set([
    ...(before?.unsure ?? []),
    ...(seen.passedOver ?? []),
    ...Object.keys(seen.left).filter(
      (k) =>
        ["unsure", "access"].includes(seen.left[k]!.why) ||
        (seen.left[k]!.why === "maybe-edited" && k.startsWith("home:"))
    ),
  ]);
  for (const key of Object.keys(given)) {
    unsure.delete(key);
    // The kind is here: the yes to its access is used.
    if (key.startsWith("kind:")) delete given[accessKey(key)];
  }
  // What it could not tell is among the unsure now: from here on it knows.
  return {
    given,
    unsure: [...unsure].sort(),
    knows: [...TEMPLATE_RECORD_KINDS],
  };
}

/**
 * What a person answered about the left items, kept on the record before the
 * accepted pass reads it: a ticked item is forgotten (so it counts as new) or
 * its access allowed; an unsure one left unticked counts as removed.
 */
export async function answerTemplateItems(
  db: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    left: TemplateItemsSeen["left"];
    ticked: (key: string) => boolean;
  }
): Promise<void> {
  await changeRecord(db, input, (before) => {
    const given = { ...before?.given };
    const unsure = new Set(before?.unsure);
    // Every missing automation is among the answered ones: from here on, one
    // the record does not list is new.
    if (Object.keys(input.left).some((k) => k.startsWith("automation:")))
      given[AUTOMATIONS_LISTED] = "";
    // Nothing recorded yet: nothing is known but what they answer here.
    const knows = new Set(before ? (before.knows ?? FIRST_KINDS) : []);
    for (const [key, { why, now, answer }] of Object.entries(input.left)) {
      const yes = input.ticked(key);
      // From here on it reads as what the template gave: the pass takes the new.
      if (yes && now) given[key.replace(/^label:/, "state:")] = now;
      if (yes && answer) given[key] = answer;
      // Taken off the record below: missing, it must read as new.
      if (yes) knows.add(key);
      if (why === "access" && yes) given[accessKey(key)] = "";
      if (why === "removed" && yes) delete given[key];
      if (why === "unsure") {
        unsure.delete(key);
        // A yes makes it new: the pass brings it.
        if (yes) delete given[key];
        else given[key] = "";
      }
    }
    return { given, unsure: [...unsure].sort(), knows: [...knows] };
  });
}

/**
 * What still waits for a person after a pass, one line each: while there is
 * any, the pass did not reach the template's version. An item a person removed
 * is settled, and so is one they were asked about and left (`declined`).
 */
export function templateWaits(
  report: {
    workspaceId: string;
    items?: TemplateItemsSeen;
    waiting?: readonly string[];
  },
  declined: readonly string[] = []
): string[] {
  const left = Object.entries(report.items?.left ?? {})
    .filter(
      ([key, { why }]) =>
        why !== "removed" &&
        why !== "edited" &&
        !declined.includes(templateItemChoiceId(report.workspaceId, key))
    )
    .map(([, { label }]) => label);
  return [...(report.waiting ?? []), ...left];
}

/** Store what one pass saw. Writes only when the record changes. */
export const recordTemplateGiven = (
  db: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    seen: TemplateItemsSeen;
    /** The template's first time here: its automations are all new. */
    install?: boolean;
  }
): Promise<void> =>
  changeRecord(db, input, (before) => {
    const next = nextTemplateGiven(before, input.seen);
    if (input.install) next.given[AUTOMATIONS_LISTED] = "";
    return next;
  });

/** Add items another layer brought (`listed`: all of its kind are known now). */
export const addTemplateGiven = (
  db: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    keys: readonly string[];
    listed: boolean;
  }
): Promise<void> =>
  changeRecord(db, input, (before) => ({
    given: {
      ...before?.given,
      ...Object.fromEntries(input.keys.map((k) => [k, ""])),
      ...(input.listed ? { [AUTOMATIONS_LISTED]: "" } : {}),
    },
    unsure: before?.unsure ?? [],
    // No pass has read this space yet: of the rest nothing is known.
    ...(before ? (before.knows ? { knows: before.knows } : {}) : { knows: [] }),
  }));

async function changeRecord(
  db: any,
  { workspaceId, packageSlug }: { workspaceId: string; packageSlug: string },
  change: (before: TemplateGiven | undefined) => TemplateGiven
): Promise<void> {
  await (
    db as { transaction: (fn: (tx: any) => Promise<void>) => Promise<void> }
  ).transaction(async (tx) => {
    const [row] = await tx
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .for("update")
      .limit(1);
    if (!row) return;
    const before = (row.settings as WorkspaceSettings | null)?.templateGiven?.[
      packageSlug
    ];
    const next = change(before);
    if (before && stableStringify(before) === stableStringify(next)) return;
    await tx
      .update(workspaces)
      .set({
        settings: drizzleSql`jsonb_set(
          coalesce(${workspaces.settings}, '{}'::jsonb),
          '{templateGiven}',
          coalesce(${workspaces.settings} -> 'templateGiven', '{}'::jsonb)
            || jsonb_build_object(${packageSlug}::text, ${JSON.stringify(next)}::jsonb),
          true
        )`,
      })
      .where(eq(workspaces.id, workspaceId));
  });
}

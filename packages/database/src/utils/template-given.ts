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
 * A space older than the record: when the version it last received whole can be
 * read again, the record is written from that version (`seenOfInstalled`).
 * Else its first pass lists what it holds as given, and what the template has
 * and the space lacks as `unsure`: nobody can tell, so it is asked about once,
 * never brought back in silence.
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
  /**
   * A field's label: its value is the label the template last gave it, in
   * the pod's content language (`decideFieldLabel`).
   */
  fieldLabel: (kind: string, field: string) => `fieldLabel:${kind}.${field}`,
  /** What a new record says in a field; its value is that value. */
  starts: (kind: string, field: string) => `starts:${kind}.${field}`,
  /** How a type is drawn; its value is a `templateTextPrint`. */
  look: (kind: string) => `look:${kind}`,
  /** What a field is for its type (its reference, its amount). */
  role: (kind: string, field: string) => `role:${kind}.${field}`,
  /** The type a field points to; its value is that type. */
  points: (kind: string, field: string) => `points:${kind}.${field}`,
  /**
   * The other types a field points to, beside the first (`points:`); its value
   * is those types in the template's order, comma-joined.
   */
  alsoPoints: (kind: string, field: string) => `also:${kind}.${field}`,
  /** The kind of link a field writes; its value is that kind of link. */
  links: (kind: string, field: string) => `links:${kind}.${field}`,
  /** Is a link required: "required", or "" when it is not. */
  required: (link: string) => `required:${link}`,
  /** The field that is a type's path; its value is that field. */
  path: (kind: string) => `path:${kind}`,
  view: (name: string) => `view:${name}`,
  document: (slug: string) => `document:${slug}`,
  /**
   * A template document's body, while it is the template's; its value is
   * `documentBodyPrint` of the body as the installer stores it.
   */
  body: (slug: string) => `body:${slug}`,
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
  /** A starting record, by the title the template gives it. */
  seed: (s: { profileSlug: string; title: string }) =>
    `seed:${s.profileSlug}:${s.title}`,
};

/**
 * Why a pass left an item the template declares and the space does not hold:
 *   removed — the template gave it, so a person removed it;
 *   unsure  — the space is older than the record: new or removed, not known;
 *   deleted — a type of the pod a person deleted, never given here: a yes
 *             restores it, also in the spaces that used it;
 *   waits   — new, and only an update a person accepts brings it;
 *   access  — it exists elsewhere on the pod, and using it here would widen
 *             who reaches it;
 *   edited  — the space holds it, and a person changed it since the template
 *             wrote it;
 *   maybe-edited — held, and written before the pod kept what it wrote.
 */
export type TemplateItemLeft =
  | "removed"
  | "unsure"
  | "deleted"
  | "waits"
  | "access"
  | "edited"
  | "maybe-edited";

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
      /** "access": this space used it before and gave it up, or may have. */
      was?: "removed" | "unsure";
      /** What the template says there: a no holds until it changes. */
      says?: string;
      /** The line in the template's words alone, when `label` has a person's. */
      plain?: string;
    }
  >;
  /**
   * Keys the pass never weighed (their type, their view or their field is not
   * here) and the record says nothing of: they stay unknown, by name.
   */
  passedOver?: readonly string[];
  /** Items only a version newer than the installed one has (`seenOfInstalled`). */
  onlyLater?: readonly string[];
  /** The template's views and the names it gave them before. */
  views: ReadonlyArray<{ name: string; formerNames: readonly string[] }>;
  /** Keys an earlier software spelled otherwise: as it wrote them, as now. */
  formerKeys?: ReadonlyArray<readonly [was: string, is: string]>;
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
  views: TemplateItemsSeen["views"],
  formerKeys: TemplateItemsSeen["formerKeys"] = []
): TemplateGiven {
  const given = { ...record.given };
  const unsure = new Set(record.unsure);
  const carry = (was: string, is: string) => {
    if (was === is) return;
    if (was in given) {
      given[is] ??= given[was]!;
      delete given[was];
    }
    if (unsure.delete(was) && !(is in given)) unsure.add(is);
  };
  for (const [was, is] of formerKeys) carry(was, is);
  for (const { name, formerNames } of views)
    for (const former of formerNames)
      for (const key of [
        templateItemKey.view,
        templateItemKey.homeView,
        templateItemKey.menuView,
      ])
        carry(key(former), key(name));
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

/**
 * Its value from a first install until its automations have come: the record is
 * written before them, so "is there a record" cannot say it is an install.
 */
export const AUTOMATIONS_TO_COME = "to-come";

/** The mark a yes to a kind's `access` leaves on the record until it is used. */
export const accessKey = (kindKey: string) => `access:${kindKey}`;

/**
 * The mark a yes to a deleted kind leaves until the kind is restored. It opens
 * it to no other space: one this space never used asks for its own yes
 * (`accessKey`).
 */
export const bringBackKey = (kindKey: string) => `back:${kindKey}`;

/** The id of the tick box of one left item, on one space. */
export function templateItemChoiceId(workspaceId: string, key: string): string {
  const print = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return `item:${workspaceId}:${print}`;
}

/** What the template says of an item, short: a no is said to that, and no more. */
export const saysPrint = (...says: ReadonlyArray<string | undefined>): string =>
  templateTextPrint(JSON.stringify(says));

/** The same for a left item, by the template's words alone. */
export const leftSays = (
  l: Pick<
    TemplateItemsSeen["left"][string],
    "label" | "plain" | "says" | "answer"
  >
): string => saysPrint(l.plain ?? l.label, l.says, l.answer);

const datedNo = (id: string) => `${id}=`;

/**
 * Did the person say no to what the template says NOW? Their no is kept as the
 * item's id, and beside it what the template said then (`<id>=<print>`). One
 * from before that was kept counts for today's value (`dateOldNos` gives it one
 * at the next start).
 */
export function saidNoTo(
  declined: readonly string[],
  id: string,
  says: string
): boolean {
  if (!declined.includes(id)) return false;
  const dated = declined.filter((d) => d.startsWith(datedNo(id)));
  return dated.length === 0 || dated.includes(datedNo(id) + says);
}

/** The items a no was said to with no value beside it. */
export const undatedNos = (declined: readonly string[]): string[] =>
  declined.filter(
    (d) => !d.includes("=") && !declined.some((o) => o.startsWith(datedNo(d)))
  );

/** The list after an answer: the last no only, and none for a yes. Pure. */
export function nextDeclined(
  before: readonly string[],
  offered: ReadonlyArray<{ id: string; says: string }>,
  ticked: ReadonlySet<string>
): string[] {
  const next = new Set(before);
  for (const { id, says } of offered) {
    for (const d of before)
      if (d === id || d.startsWith(datedNo(id))) next.delete(d);
    if (!ticked.has(id)) next.add(id).add(datedNo(id) + says);
  }
  return [...next];
}

/** The record after a pass. Pure. */
export function nextTemplateGiven(
  stored: TemplateGiven | undefined,
  seen: TemplateItemsSeen
): TemplateGiven {
  const before =
    stored && carryFormerNames(stored, seen.views, seen.formerKeys);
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
        ["unsure", "deleted", "access"].includes(seen.left[k]!.why) ||
        (seen.left[k]!.why === "maybe-edited" && k.startsWith("home:"))
    ),
  ]);
  // It is on the pod again, for other spaces: the yes to it is used.
  for (const [key, { why }] of Object.entries(seen.left))
    if (why === "access") delete given[bringBackKey(key)];
  for (const key of Object.keys(given)) {
    unsure.delete(key);
    // The kind is here: a yes to it is used.
    if (key.startsWith("kind:")) {
      delete given[accessKey(key)];
      delete given[bringBackKey(key)];
    }
  }
  // What it could not tell is among the unsure now: from here on it knows.
  return {
    given,
    unsure: [...unsure].sort(),
    knows: [...TEMPLATE_RECORD_KINDS],
  };
}

/** Items a pass adds, by their key; the rest of the keys say something of one. */
const ITEM =
  /^(kind|field|state|view|document|link|relation|home|menu|automation|seed):/;

/**
 * What a space older than the record was given, from the version it last
 * received whole, as one pass read it on a space given nothing. Pure.
 *
 * `installed` lists what is here: that was given. A value of theirs is
 * recorded as what the TEMPLATE said, which is what shows it was changed.
 *
 * What is NOT here is unsure, unless `onceHere` proves it was. The recorded
 * version does not: until 14 October 2026 (80b62f29df) a start wrote it before
 * it made anything, and never looked at the automations. An item it failed to
 * make would read as removed, and never be offered: a loss nobody sees.
 *
 * `later` is the version the space did not finish: what it alone has, and the
 * space lacks, may have been brought by a start and removed since. Unsure.
 */
export function seenOfInstalled(
  installed: TemplateItemsSeen,
  later: TemplateItemsSeen | undefined,
  automations: { here: readonly string[]; missing: readonly string[] },
  onceHere: ReadonlySet<string>
): TemplateItemsSeen {
  const held: Record<string, string> = { ...installed.held };
  const left: TemplateItemsSeen["left"] = {};
  for (const [key, item] of Object.entries(installed.left)) {
    if (item.why === "access" || item.why === "unsure") left[key] = item;
    // A state's label is kept on the state itself (`templateItemKey`).
    else held[key.replace(/^label:/, "state:")] = item.says ?? "";
  }
  for (const key of automations.here) held[key] = "";
  const added: Record<string, string> = {};
  for (const [key, says] of Object.entries(installed.added))
    if (!ITEM.test(key) || onceHere.has(key)) added[key] = says;
    else {
      left[key] = { why: "unsure", label: key };
      // A state such a pass adds is listed as held too, with its label.
      delete held[key];
    }
  const onlyLater = Object.keys(later?.added ?? {}).filter(
    (key) =>
      ITEM.test(key) &&
      !(key in held) &&
      !(key in installed.added) &&
      !(key in installed.left)
  );
  for (const key of [...automations.missing, ...onlyLater])
    if (!(key in held) && !(key in added))
      left[key] = { why: "unsure", label: key };
  // One value only that version says something of: new, or a start wrote it and
  // a person cleared it since. Listed as not known: it is neither new for sure
  // nor removed for sure. One that is here is known again by this same start.
  for (const key of Object.keys({ ...later?.added, ...later?.held }))
    if (!ITEM.test(key) && !(key in held) && !(key in added)) held[key] = "";
  const { views, formerKeys } = installed;
  const passedOver = [
    ...(installed.passedOver ?? []),
    ...(later?.passedOver ?? []),
  ];
  return { held, added, left, views, formerKeys, passedOver, onlyLater };
}

/** Does the record tell new from cleared for every kind of key there is? */
export const recordIsWhole = (record: TemplateGiven | undefined): boolean =>
  !!record &&
  TEMPLATE_RECORD_KINDS.every((kind) => record.knows?.includes(kind));

/**
 * A record an earlier software wrote, with what it does not list, taken from
 * the installed version (`filled`). A key it lists stays as it is. Any other is
 * filled, also of a kind it kept: it passed over the items of a type that was
 * not here without a word, and the version it has is known to hold them.
 *
 * But not one that only the newer version has (`onlyLater`), of a kind it kept:
 * a start on that version would have listed it, so it is really new. Pure.
 */
export function completeTemplateGiven(
  before: TemplateGiven | undefined,
  filled: TemplateGiven,
  onlyLater: readonly string[] = []
): TemplateGiven {
  if (!before) return filled;
  const listed = new Set([...Object.keys(before.given), ...before.unsure]);
  const isNew = new Set(onlyLater.filter((key) => recordKnows(before, key)));
  const missing = (key: string) => !listed.has(key) && !isNew.has(key);
  return {
    ...before,
    given: {
      ...Object.fromEntries(
        Object.entries(filled.given).filter(([key]) => missing(key))
      ),
      ...before.given,
    },
    unsure: [...before.unsure, ...filled.unsure.filter(missing)].sort(),
    knows: filled.knows,
  };
}

/** What such a reading says of the person: what they changed and removed. */
export function countOfInstalled(
  installed: TemplateItemsSeen,
  onceHere: ReadonlySet<string>
): {
  edited: number;
  removed: number;
} {
  return {
    edited: Object.values(installed.left).filter(
      (i) => i.why !== "access" && i.why !== "unsure"
    ).length,
    removed: Object.keys(installed.added).filter((key) => onceHere.has(key))
      .length,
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
      if (why === "deleted" && yes) given[bringBackKey(key)] = "";
      if (why === "removed" && yes) delete given[key];
      if (why === "unsure" || why === "deleted") {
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
      ([key, item]) =>
        item.why !== "removed" &&
        item.why !== "edited" &&
        !saidNoTo(
          declined,
          templateItemChoiceId(report.workspaceId, key),
          leftSays(item)
        )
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
    if (input.install) next.given[AUTOMATIONS_LISTED] ??= AUTOMATIONS_TO_COME;
    return next;
  });

/** Write what the installed version gave, over no record or a partial one. */
export async function fillTemplateGiven(
  db: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    seen: TemplateItemsSeen;
    /** `seen` lists every automation of the template. */
    listed: boolean;
  }
): Promise<TemplateGiven | undefined> {
  let written: TemplateGiven | undefined;
  await changeRecord(db, input, (before) => {
    const filled = nextTemplateGiven(undefined, input.seen);
    before &&= carryFormerNames(
      before,
      input.seen.views,
      input.seen.formerKeys
    );
    if (input.listed) filled.given[AUTOMATIONS_LISTED] = "";
    written = completeTemplateGiven(before, filled, input.seen.onlyLater);
    return written;
  });
  return written;
}

/**
 * The key under which a template's Home is recorded: the identity of the Home
 * it last GAVE a space (`view:<id>`, `cell:<key>`, `document:<id>`). Its prefix
 * is none of `templateItemKey`'s, so it adds no kind of key to the record: a
 * record written before this one lists none, which reads as "never gave one".
 */
export const START_HOME_KEY = "starthome:space";

/**
 * The key under which a template's page for one of its kinds is recorded: the
 * identity (`cell:<typeKey>`) of the page it last GAVE that kind in a space.
 * Like the Home's, a key none of `templateItemKey`'s prefixes starts: a record
 * written before it lists none, which reads as "never gave one".
 */
export const KIND_PAGE_PREFIX = "kindpage:";
export const kindPageKey = (kind: string): string =>
  `${KIND_PAGE_PREFIX}${kind}`;

/**
 * Record one value under one key, leaving the rest of the record as it is
 * (what the record `knows` included). A cleared Home keeps its old value here,
 * which is what says it was cleared.
 */
export const setTemplateGivenValue = (
  db: any,
  input: {
    workspaceId: string;
    packageSlug: string;
    key: string;
    value: string;
  }
): Promise<void> =>
  changeRecord(db, input, (before) => ({
    given: { ...before?.given, [input.key]: input.value },
    unsure: before?.unsure ?? [],
    // No pass has read this space yet: of the rest nothing is known.
    ...(before ? (before.knows ? { knows: before.knows } : {}) : { knows: [] }),
  }));

/** Forget one key of the record (a page the template no longer gives). */
export const removeTemplateGivenValue = (
  db: any,
  input: { workspaceId: string; packageSlug: string; key: string }
): Promise<void> =>
  changeRecord(db, input, (before) => {
    const given = { ...before?.given };
    delete given[input.key];
    return {
      given,
      unsure: before?.unsure ?? [],
      ...(before
        ? before.knows
          ? { knows: before.knows }
          : {}
        : { knows: [] }),
    };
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

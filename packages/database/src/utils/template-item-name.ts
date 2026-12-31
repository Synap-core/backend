/**
 * THE one rule for the NAME of something a template installed: a space, a
 * kind, a view, a playbook. It answers two questions.
 *
 * WHICH ROW is this template item? The one the template last named so (the
 * STAMP kept on the row), else the one holding its name, else the one holding
 * a name it used to have (`formerNames`, declared by the template). So a
 * rename in the template finds the installed row and never makes a second
 * one, and a row the person renamed is still recognised.
 *
 * MAY THE UPDATE RENAME IT? Only when the template says it used to have the
 * row's name, and the person has not chosen a name since. A person's own name
 * always wins.
 *
 * Where the stamp lives: a space `settings.template.nameFromTemplate`, a kind
 * `ui_hints.nameFromCatalog`, a view `metadata.nameFromTemplate`, a playbook
 * `metadata.marketSource.baseline.name`.
 *
 * A LABEL (the item in the pod's content language, `template-labels.ts`) is a
 * name the template gives too. A space's and a kind's stamp holds it like any
 * name. A view's and a playbook's stamp is how the template FINDS its row, so
 * it keeps the template's own word, and the label it last gave is kept beside
 * it (a view `metadata.labelFromTemplate`, a playbook
 * `metadata.marketSource.label`): the live name is compared with that one.
 *
 * Pure.
 */

/** The most former names one item declares. */
export const FORMER_NAMES_MAX = 10;

/** The longest one, and the most items of one list read for their names. */
export const TEMPLATE_NAME_MAX = 500;
export const TEMPLATE_ITEMS_MAX = 500;

/** `ui_hints` / `metadata` key holding the name the template last gave. */
export const KIND_NAME_STAMP_KEY = "nameFromCatalog";
export const VIEW_NAME_STAMP_KEY = "nameFromTemplate";
/** `metadata` key holding the LABEL the template last gave a view. */
export const VIEW_LABEL_STAMP_KEY = "labelFromTemplate";

/** The name the template last gave a view, off its metadata. */
export function viewNameStamp(metadata: unknown): string | null {
  const s = (metadata as Record<string, unknown> | null)?.[VIEW_NAME_STAMP_KEY];
  return typeof s === "string" ? s : null;
}

/** The label the template last gave a view, off its metadata. */
export function viewLabelStamp(metadata: unknown): string | null {
  const s = (metadata as Record<string, unknown> | null)?.[
    VIEW_LABEL_STAMP_KEY
  ];
  return typeof s === "string" ? s : null;
}

/** The label the template last gave a playbook, off its `marketSource`. */
export function playbookLabelStamp(metadata: unknown): string | null {
  const source = (metadata as Record<string, unknown> | null)?.marketSource;
  const s = (source as Record<string, unknown> | null | undefined)?.label;
  return typeof s === "string" ? s : null;
}

/** `ui_hints` key naming the package whose template made the kind. */
export const KIND_PACKAGE_STAMP_KEY = "nameFromPackage";

/** Names compare as the pod's own unique name indexes do. */
export const templateNameKey = (name: string): string =>
  name.trim().toLowerCase();

/** `formerNames` as a definition carries it (untyped wire). */
export function readFormerNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (n): n is string =>
        typeof n === "string" && n.length <= TEMPLATE_NAME_MAX && !!n.trim()
    )
    .slice(0, FORMER_NAMES_MAX);
}

const NAMES_LISTED = 5;

/**
 * The items of a template whose former names are not all read (`readFormerNames`,
 * and the first `TEMPLATE_ITEMS_MAX` of a list): a rename or a move among them is
 * not offered, so whoever applies the template is told. Their names, quoted short;
 * null when there are none.
 */
export function unreadFormerNames(
  lists: ReadonlyArray<readonly unknown[] | undefined>
): string | null {
  const names: string[] = [];
  let unlisted = 0;
  for (const list of lists)
    (list ?? []).forEach((el, at) => {
      const e = (el ?? {}) as Record<string, unknown>;
      const former = Array.isArray(e.formerNames) ? e.formerNames : [];
      // A `movedFrom` past the limit is not read either.
      if (former.length === 0 && (!e.movedFrom || at < TEMPLATE_ITEMS_MAX))
        return;
      if (
        at < TEMPLATE_ITEMS_MAX &&
        former.length <= FORMER_NAMES_MAX &&
        former.every(
          (n) => typeof n === "string" && n.length <= TEMPLATE_NAME_MAX
        )
      )
        return;
      const name = e.name ?? e.displayName;
      if (names.length >= NAMES_LISTED) unlisted++;
      else
        names.push(
          typeof name === "string" ? `"${name.slice(0, 60)}"` : "(no name)"
        );
    });
  if (names.length === 0) return null;
  return names.join(", ") + (unlisted > 0 ? ` and ${unlisted} more` : "");
}

type NamedItem = { name: string; formerNames: readonly string[] };

/** How many items of the list each name leads to, now or as a former name. */
function nameUses(items: readonly NamedItem[]): Map<string, number> {
  const uses = new Map<string, number>();
  for (const i of items)
    for (const key of new Set([i.name, ...i.formerNames].map(templateNameKey)))
      uses.set(key, (uses.get(key) ?? 0) + 1);
  return uses;
}

/**
 * Each item's key, or null when it could land on another item's row: a key two
 * items claim, or an item one of whose names, its own included, another item
 * claims (A to B while B becomes C: a row called B is really C). A key stays on
 * its row for good, so an unsure one is not written.
 */
export function sureKeys(
  items: ReadonlyArray<NamedItem & { key: string | null }>
): Array<string | null> {
  const uses = nameUses(items);
  const keys = new Map<string, number>();
  for (const { key } of items) if (key) keys.set(key, (keys.get(key) ?? 0) + 1);
  return items.map((i) =>
    i.key &&
    keys.get(i.key) === 1 &&
    [i.name, ...i.formerNames].every((n) => uses.get(templateNameKey(n)) === 1)
      ? i.key
      : null
  );
}

/**
 * The former names that name ONE item of their list. A former name that is
 * also another item's name, or another item's former name (a chain A to B and
 * B to C, a swap), says nothing sure about a row called so: it is dropped, and
 * no row is matched or renamed by it. Publishing refuses it too.
 */
export function sureFormerNames(
  items: ReadonlyArray<{ name: string; formerNames: readonly string[] }>
): string[][] {
  const uses = nameUses(items);
  return items.map((i) =>
    i.formerNames.filter((n) => uses.get(templateNameKey(n)) === 1)
  );
}

export type TemplateNameDecision =
  /** The row already has the template's name. */
  | "same"
  /** The row has a name the template gave it before: the update renames it. */
  | "rename"
  /** The person chose this name: kept. */
  | "yours"
  /** The template asks for no rename (no former names declared). */
  | "unasked";

export function decideTemplateName(input: {
  live: string;
  declared: string;
  formerNames: readonly string[];
  /** The name the template last wrote on this row, when it is known. */
  stamp?: string | null;
  /**
   * The LABEL the template last gave a view or a playbook (whose `stamp` keeps
   * the template's own word): when there is one, the live name is compared
   * with it, so a row that shows the label is still the template's.
   */
  label?: string | null;
}): TemplateNameDecision {
  const { live, declared, formerNames } = input;
  const stamp = input.label ?? input.stamp;
  if (live.trim() === declared.trim()) return "same";
  if (formerNames.length === 0) return "unasked";
  if (stamp && templateNameKey(stamp) !== templateNameKey(live)) return "yours";
  const key = templateNameKey(live);
  // The new name in another letter case is the template's own name too.
  return key === templateNameKey(declared) ||
    formerNames.some((n) => templateNameKey(n) === key)
    ? "rename"
    : "yours";
}

/**
 * Which of `rows` is the template's item: by its key when both have one (then
 * nothing else counts), else by stamp, then by name, then by a former name.
 * A row said NOT to be this package's (`made: false`) is never matched by a
 * former name: that name alone would hand the template a person's own item. `rows` is in the caller's order of preference (oldest first).
 * An unstamped row that shows one of the item's `labels` (its words in other
 * languages) is the item too, like one with a former name.
 */
export function pickTemplateItemRow<R>(
  all: readonly R[],
  item: {
    name: string;
    formerNames: readonly string[];
    key?: string | null;
    labels?: readonly string[];
  },
  read: (row: R) => {
    name: string;
    stamp?: string | null;
    key?: string | null;
    made?: boolean;
  }
): R | undefined {
  if (item.key) {
    const keyed = all.find((r) => read(r).key === item.key);
    if (keyed) return keyed;
  }
  // A row with another key is another item, whatever it is called.
  const rows = item.key ? all.filter((r) => !read(r).key) : all;
  const own = templateNameKey(item.name);
  const former = new Set(
    [...item.formerNames, ...(item.labels ?? [])].map(templateNameKey)
  );
  const stampOf = (r: R) => {
    const s = read(r).stamp;
    return s ? templateNameKey(s) : null;
  };
  const nameOf = (r: R) => templateNameKey(read(r).name);
  return (
    rows.find((r) => stampOf(r) === own) ??
    // A row stamped as ANOTHER item is that item's, whatever it is called now.
    rows.find((r) => nameOf(r) === own && stampOf(r) === null) ??
    rows.find((r) => {
      const s = stampOf(r);
      return s !== null && former.has(s);
    }) ??
    rows.find(
      (r) =>
        stampOf(r) === null && former.has(nameOf(r)) && read(r).made !== false
    ) ??
    rows.find((r) => nameOf(r) === own)
  );
}

/** One name the template changed: a choice for the person, or theirs, kept. */
export interface TemplateNameChange {
  /** `name:<what>:<row id>`: what the person ticks. */
  id: string;
  rowId: string;
  what: "space" | "kind" | "view" | "playbook";
  /** The kind's slug; the view's or playbook's template name; the space's id. */
  key: string;
  from: string;
  to: string;
  /**
   *   offered — the person may take it. Nothing writes it untaken;
   *   yours   — the person's own name, kept;
   *   taken   — something else here already has the new name, kept.
   */
  outcome: "offered" | "yours" | "taken";
  /**
   * The template CREATED the row (or, as an overlay, overrides its name), nobody
   * changed its name since and nobody said no before: the page may offer it
   * ticked, and an overlay's first install gives it. False when that cannot be
   * told (a row older than the stamps, one the template only adopted), or when
   * other spaces use the kind, or the space has another of that name.
   */
  suggested: boolean;
  /** The person left this unticked in an earlier update. */
  declined?: true;
  /** A view: the space's menu or opening board names it, and moves with it. */
  menuFollows?: true;
  /**
   * A view or a playbook: the template's own word for it, which its stamp
   * keeps (`to` is a LABEL when it differs, recorded beside the stamp).
   */
  templateName?: string;
  /**
   * A view: what its menu item's own label and its Home block's title take
   * with it (label keys `menu.<view>`, `home.views.<view>`). Each changes only
   * where it still shows one of `words`, the template's: a label the person
   * wrote stays theirs. `null`: the block shows the view's name again.
   */
  follows?: {
    menu?: { to: string; words: string[] };
    homeTitle?: { to: string | null; words: string[] };
  };
  /** A kind other spaces use too: how many. */
  otherSpaces?: number;
  /** A kind: the space already has another one with the new name. */
  sameName?: true;
}

/**
 * The renames that wait for the person: the version stamp must not claim them
 * (backend-rules: a marker asserts only what was checked), or the update that
 * carries them would never be offered.
 */
export function templateNamesOffered(
  report:
    | {
        names?: readonly TemplateNameChange[];
        views?: { awaiting?: readonly string[] };
      }
    | null
    | undefined
): string[] {
  return [
    ...(report?.names ?? [])
      .filter((n) => n.outcome === "offered")
      .map((n) => `${n.what}: ${n.from} → ${n.to}`),
    // A view that comes from another template (`movedFrom`), same wait.
    ...(report?.views?.awaiting ?? []).map((v) => `view: ${v}`),
  ];
}

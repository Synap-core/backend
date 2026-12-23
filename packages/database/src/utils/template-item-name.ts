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
 * Pure.
 */

/** The most former names one item declares. */
export const FORMER_NAMES_MAX = 10;

/** `ui_hints` / `metadata` key holding the name the template last gave. */
export const KIND_NAME_STAMP_KEY = "nameFromCatalog";
export const VIEW_NAME_STAMP_KEY = "nameFromTemplate";

/** The name the template last gave a view, off its metadata. */
export function viewNameStamp(metadata: unknown): string | null {
  const s = (metadata as Record<string, unknown> | null)?.[VIEW_NAME_STAMP_KEY];
  return typeof s === "string" ? s : null;
}

/** Names compare as the pod's own unique name indexes do. */
export const templateNameKey = (name: string): string =>
  name.trim().toLowerCase();

/** `formerNames` as a definition carries it (untyped wire). */
export function readFormerNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((n): n is string => typeof n === "string" && n.trim() !== "")
    .slice(0, FORMER_NAMES_MAX);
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
}): TemplateNameDecision {
  const { live, declared, formerNames, stamp } = input;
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
 * Which of `rows` is the template's item: by stamp, then by name, then by a
 * former name. `rows` is in the caller's order of preference (oldest first).
 */
export function pickTemplateItemRow<R>(
  rows: readonly R[],
  item: { name: string; formerNames: readonly string[] },
  read: (row: R) => { name: string; stamp?: string | null }
): R | undefined {
  const own = templateNameKey(item.name);
  const former = new Set(item.formerNames.map(templateNameKey));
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
    rows.find((r) => stampOf(r) === null && former.has(nameOf(r))) ??
    rows.find((r) => nameOf(r) === own)
  );
}

/** One name an update changes, would change, or leaves as the person's. */
export interface TemplateNameChange {
  what: "space" | "kind" | "view" | "playbook";
  /** The kind's slug; the view's or playbook's template name; the space's id. */
  key: string;
  from: string;
  to: string;
  /**
   *   renamed — written by this pass;
   *   offered — waits for an accepted update (a preview, or a pass nobody
   *             accepted: the start-up sync);
   *   yours   — the person's own name, kept;
   *   taken   — another active space already has the new name, kept.
   */
  outcome: "renamed" | "offered" | "yours" | "taken";
}

/**
 * The renames a pass left waiting: the version stamp must not claim them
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

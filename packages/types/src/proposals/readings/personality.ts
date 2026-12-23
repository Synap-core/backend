/**
 * The reading of an agent's ask to make, change or archive a PERSONALITY
 * (`personality/create`, `personality/update`, `personality/archive`, filed
 * by the pod's `services/personalities/propose-personality.ts`; founder
 * decision 689e87e9, 22 Dec 2026: an agent only proposes, a person always
 * decides). A personality's instructions are prompt text every agent that
 * wears it follows, so what the person approves is that text WHOLE, and for
 * an edit what it was before (the pod stores the fields as they stood when
 * the edit was filed, `__before`; the approval refuses if they changed
 * since). Read from the payload the pod stored, never guessed. Pure.
 */

/** The fields of a personality a request writes, as a reader sees them. */
export interface PersonalityFields {
  name: string;
  icon: string | null;
  description: string | null;
  /** The text agents wear, whole. */
  instructions: string;
  skills: string[];
  toolEmphasis: string[];
  modelTier: string | null;
}

export interface PersonalityRequestView {
  act: "create" | "update" | "archive";
  slug: string;
  /** `person`: the person's own; `pod`: every person on the pod wears it. */
  scope: "person" | "pod";
  /** What it holds after approval (for an archive: what is archived). */
  fields: PersonalityFields;
  /** An edit: the fields as they stood when it was filed; null otherwise. */
  before: PersonalityFields | null;
  /** An edit: the fields whose value it changes, in reading order. */
  changed: (keyof PersonalityFields)[];
}

const FIELD_ORDER = [
  "name",
  "icon",
  "description",
  "instructions",
  "skills",
  "toolEmphasis",
  "modelTier",
] as const satisfies readonly (keyof PersonalityFields)[];

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

function fieldsOf(raw: Record<string, unknown>): PersonalityFields | null {
  const name = text(raw.name);
  if (!name) return null;
  return {
    name,
    icon: text(raw.icon),
    description: text(raw.description),
    instructions: typeof raw.instructions === "string" ? raw.instructions : "",
    skills: strings(raw.skills),
    toolEmphasis: strings(raw.toolEmphasis),
    modelTier: text(raw.modelTier),
  };
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * The request, or null when the payload carries none. `proposalType` is the
 * row's (`create` | `update` | `archive`, or the dotted `personality.<act>`).
 */
export function personalityRequestView(
  payload: unknown,
  proposalType: string | null | undefined
): PersonalityRequestView | null {
  const top = rec(payload);
  const data = rec(top?.data) ?? top;
  if (!data) return null;
  const type = (proposalType ?? "").replace(/^personality\./, "");
  const act =
    type === "create" || type === "update" || type === "archive" ? type : null;
  const slug = text(data.slug);
  const scope =
    data.scope === "pod" ? "pod" : data.scope === "person" ? "person" : null;
  // An archive carries what it takes away as `__before`: that is its text.
  const stored = rec(data.__before);
  const fields = fieldsOf(act === "archive" && stored ? stored : data);
  if (!act || !slug || !scope || !fields) return null;
  const before = act === "update" && stored ? fieldsOf(stored) : null;
  return {
    act,
    slug,
    scope,
    fields,
    before,
    changed: before
      ? FIELD_ORDER.filter((k) => !same(before[k], fields[k]))
      : [],
  };
}

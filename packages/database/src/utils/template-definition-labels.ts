/**
 * A template's definition in the pod's content language (language packs,
 * part 2): its fields' labels, its states' and select options' labels, and
 * its playbooks' criteria statements, each by the word `template-labels.ts`
 * resolves for its key (the most specific layer, then a labels-only
 * extension's, then the template's own word).
 *
 * The labelled definition is what every pass reads, so nothing downstream
 * learns a second rule:
 *   - a state's label goes through `mergeTemplateStates` unchanged, under its
 *     record key `state:<kind>.<field>.<state>`: a state still holding what
 *     the template last gave follows, a person's own stays;
 *   - a field's label is recorded under `fieldLabel:<kind>.<field>` and
 *     follows by `decideFieldLabel`;
 *   - a criterion's statement enters the playbook's projection, so its
 *     baseline holds the labelled text and the three-way merge keeps an
 *     owner's edit (`playbook-market-source.ts`).
 *
 * A goal already started holds its own copy of its criteria
 * (`goalContentFromTemplate`): nothing here reaches it.
 */
import { eq } from "drizzle-orm";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { workspaces } from "../schema/workspaces.js";
import { readPodContentLanguage } from "./pod-content-language.js";
import {
  isLabelsOnly,
  labelLayers,
  labelWords,
  readLabels,
  resolveLabel,
  type LabelLayer,
} from "./template-labels.js";
import { templateNameKey } from "./template-item-name.js";
import { readTemplateState } from "./template-state.js";
import { templateItemKey } from "./template-given.js";
import type { WorkspaceSettings } from "../schema/workspaces.js";

// Either the pod's client or a transaction of it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
type Executor = any;
type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The words of one space's layers, in the pod's content language. */
export interface TemplateLabelsHere {
  language: string;
  /** The label of the first of `keys` a layer labels; null: none does. */
  labelOf: (...keys: string[]) => string | null;
  /** Every word any layer gives `key`, in any language. */
  wordsOf: (key: string) => string[];
  /**
   * What this space's record says the template last gave under a record key
   * (`template-given.ts`); undefined: not recorded.
   */
  gave: (recordKey: string) => string | undefined;
}

/** Labels from layers already read (pure). */
export function labelsHere(
  layers: readonly LabelLayer[],
  language: string,
  /** The space's record for the applied package (`templateGiven[slug].given`). */
  given: Readonly<Record<string, string>> = {}
): TemplateLabelsHere {
  return {
    language,
    gave: (recordKey) =>
      Object.prototype.hasOwnProperty.call(given, recordKey)
        ? given[recordKey]
        : undefined,
    labelOf: (...keys) => {
      for (const key of keys) {
        const label = resolveLabel(layers, language, key);
        if (label) return label.word;
      }
      return null;
    },
    wordsOf: (key) => labelWords(layers, key),
  };
}

/**
 * The labels a template applied to a space takes there: the space's recorded
 * layers (its own template's, its extensions'), with `labels` standing for
 * the applied template's when it brings them.
 */
export async function readTemplateLabelsHere(
  db: Executor,
  input: {
    /** null: a pack's pod-wide items, or a space not built yet. */
    workspaceId: string | null;
    packageSlug: string | null | undefined;
    /** The applied template's labels; absent: what the space recorded. */
    labels?: unknown;
    /** What it declares, to tell a labels-only extension. */
    definition?: Parameters<typeof isLabelsOnly>[0];
  }
): Promise<TemplateLabelsHere> {
  const language = await readPodContentLanguage(db);
  const [space] = input.workspaceId
    ? await db
        .select({
          id: workspaces.id,
          name: workspaces.name,
          settings: workspaces.settings,
          packageSlug: workspaces.packageSlug,
          provisioningStatus: workspaces.provisioningStatus,
        })
        .from(workspaces)
        .where(eq(workspaces.id, input.workspaceId))
        .limit(1)
    : [];
  const state = space ? readTemplateState(space.settings, space) : null;
  const slug = input.packageSlug ?? null;
  /** No space or no template on it yet: the applied one is its own. */
  const own = !state?.slug || state.slug === slug;
  const layers = labelLayers({
    own: state ? { slug: state.slug, labels: state.labels } : null,
    packs: state?.packs,
    applying: slug
      ? {
          slug,
          labels: input.labels,
          own,
          labelsOnly:
            !own && input.labels !== undefined && input.definition
              ? isLabelsOnly(input.definition)
              : undefined,
        }
      : undefined,
  });
  // No package: the definition's own labels are the most specific layer.
  if (!slug && input.labels !== undefined)
    layers.unshift({ slug: null, labels: readLabels(input.labels) });
  const record = slug
    ? (space?.settings as WorkspaceSettings | null | undefined)
        ?.templateGiven?.[slug]?.given
    : undefined;
  return labelsHere(layers, language, record ?? {});
}

/** A field's key in the contract. */
export const fieldLabelKey = (kind: string, field: string): string =>
  `profiles.${kind}.properties.${field}`;

/** An option's (a state's) key in the contract. */
export const optionLabelKey = (
  kind: string,
  field: string,
  option: string
): string => `${fieldLabelKey(kind, field)}.options.${option}`;

/**
 * The word an item takes in the pod's language: its label there, else its own
 * word. An item with no word of its own stays as it is (no label), EXCEPT
 * where this space's record says the template last gave it one of its labels
 * (`recordKey`): then it takes its humanized key, so switching back moves it
 * off the other language's word (a merge never takes away a label the
 * template stops giving, `mergeTemplateStates`). A pod that never had the
 * label gets nothing new: a template that ships labels changes no English
 * pod's unlabelled option.
 */
function wordHere(
  here: TemplateLabelsHere,
  key: string,
  token: string,
  ownWord: unknown,
  recordKey: string
): string | null {
  const label = here.labelOf(key);
  if (label) return label;
  if (typeof ownWord === "string" && ownWord.trim()) return null;
  const gave = here.gave(recordKey)?.trim();
  if (!gave) return null;
  const words = here.wordsOf(key).map(templateNameKey);
  return words.includes(templateNameKey(gave)) ? humanizeToken(token) : null;
}

/** An option list with each option's label in the pod's language. */
function labelOptions(
  options: unknown,
  labelOf: (option: string, ownWord: unknown) => string | null
): { options: unknown; changed: boolean } {
  if (!Array.isArray(options)) return { options, changed: false };
  let changed = false;
  const out = options.map((o) => {
    const key =
      typeof o === "string"
        ? o
        : isBag(o) && typeof o.key === "string"
          ? o.key
          : null;
    const label = key ? labelOf(key, isBag(o) ? o.label : undefined) : null;
    if (!key || !label) return o;
    if (isBag(o) && o.label === label) return o;
    changed = true;
    return typeof o === "string" ? { key, label } : { ...o, label };
  });
  return { options: changed ? out : options, changed };
}

/** A definition as a pass reads it, before labels. */
interface LabelledSource {
  profiles?: readonly unknown[];
}

/**
 * The definition with its fields' and options' labels in the pod's language,
 * and every word the template gives each field (`<kind>.<field>`): its own
 * label, its labels in every language. Pure; an unlabelled item is kept as
 * it is, the same object.
 */
export function definitionInLanguage<D extends LabelledSource>(
  definition: D,
  here: TemplateLabelsHere
): { definition: D; fieldWords: Map<string, string[]> } {
  const fieldWords = new Map<string, string[]>();
  /** Its own word; with none, what a field with no label shows. */
  const words = (kind: string, field: string, own: unknown) => {
    const all = [
      ...(typeof own === "string" && own.trim()
        ? [own.trim()]
        : [humanizeToken(field), field]),
      ...here.wordsOf(fieldLabelKey(kind, field)),
    ];
    fieldWords.set(`${kind}.${field}`, [...new Set(all)]);
  };
  const profiles = definition.profiles?.map((raw) => {
    if (!isBag(raw) || typeof raw.slug !== "string") return raw;
    const kind = raw.slug;
    const out: Bag = { ...raw };
    if (Array.isArray(raw.properties))
      out.properties = raw.properties.map((p) => {
        if (!isBag(p) || typeof p.slug !== "string") return p;
        const field = p.slug;
        const label = wordHere(
          here,
          fieldLabelKey(kind, field),
          field,
          p.label,
          templateItemKey.fieldLabel(kind, field)
        );
        words(kind, field, p.label);
        const next: Bag = { ...p, ...(label ? { label } : {}) };
        const option = (o: string, own: unknown) =>
          wordHere(
            here,
            optionLabelKey(kind, field, o),
            o,
            own,
            templateItemKey.state(kind, field, o)
          );
        if (p.enumOptions !== undefined) {
          next.enumOptions = labelOptions(p.enumOptions, option).options;
        } else if (Array.isArray(p.enumValues)) {
          // A plain list of keys: an option a label names becomes one that
          // says it, the rest stay as they are.
          const labelled = labelOptions(p.enumValues, option);
          if (labelled.changed) next.enumOptions = labelled.options;
        }
        return next;
      });
    if (Array.isArray(raw.propertyDefs))
      out.propertyDefs = raw.propertyDefs.map((pd) => {
        if (!isBag(pd) || typeof pd.slug !== "string") return pd;
        const hints = isBag(pd.uiHints) ? pd.uiHints : {};
        const label = wordHere(
          here,
          fieldLabelKey(kind, pd.slug),
          pd.slug,
          hints.label,
          templateItemKey.fieldLabel(kind, pd.slug)
        );
        words(kind, pd.slug, hints.label);
        return label ? { ...pd, uiHints: { ...hints, label } } : pd;
      });
    // A path's states are authored once, on the kind: labelled under its
    // field's key.
    if (isBag(raw.lifecycle) && typeof raw.lifecycle.property === "string") {
      const field = raw.lifecycle.property;
      out.lifecycle = {
        ...raw.lifecycle,
        options: labelOptions(raw.lifecycle.options, (o, own) =>
          wordHere(
            here,
            optionLabelKey(kind, field, o),
            o,
            own,
            templateItemKey.state(kind, field, o)
          )
        ).options,
      };
    }
    return out;
  });
  return {
    definition: profiles ? ({ ...definition, profiles } as D) : definition,
    fieldWords,
  };
}

/**
 * A playbook with its top-level criteria's statements in the pod's language
 * (`playbooks.<key|name>.criteria.<criterionKey>`). Pure; the same object
 * when nothing is labelled.
 */
export function playbookInLanguage<P>(
  playbook: P,
  here: TemplateLabelsHere
): P {
  if (!isBag(playbook) || !Array.isArray(playbook.criteria)) return playbook;
  const ids = [
    ...(typeof playbook.key === "string" && playbook.key ? [playbook.key] : []),
    ...(typeof playbook.name === "string" && playbook.name
      ? [playbook.name]
      : []),
  ];
  if (ids.length === 0) return playbook;
  let changed = false;
  const criteria = playbook.criteria.map((c) => {
    if (!isBag(c) || typeof c.key !== "string") return c;
    const ck = c.key;
    const label = here.labelOf(
      ...ids.map((id) => `playbooks.${id}.criteria.${ck}`)
    );
    if (!label || label === c.statement) return c;
    changed = true;
    return { ...c, statement: label };
  });
  return changed ? ({ ...playbook, criteria } as P) : playbook;
}

export type FieldLabelDecision =
  /** The field already shows the template's label. */
  | "same"
  /** It shows a word the template gave it: the update moves it. */
  | "rename"
  /** The person chose it: kept. */
  | "yours"
  /** The template gives the field no other word: nothing to move. */
  | "unasked";

/**
 * May a pass move a field's label to the one the template gives it now?
 * Only while it shows a word the template gives the field (its own label, a
 * label in any language, a former name) AND, when the record knows it, the
 * very label the template last gave there (`fieldLabel:` key): a person who
 * wrote one of the template's words themselves keeps it. Pure.
 */
export function decideFieldLabel(input: {
  shown: string;
  declared: string;
  /** The label the template last gave here; "" or undefined: not known. */
  given: string | undefined;
  /** Its own label, its labels in every language, its former names. */
  words: readonly string[];
}): FieldLabelDecision {
  const { shown, declared, given } = input;
  if (shown.trim() === declared.trim()) return "same";
  const others = new Set(
    input.words
      .map(templateNameKey)
      .filter((w) => w !== templateNameKey(declared))
  );
  if (others.size === 0) return "unasked";
  if (given && templateNameKey(given) !== templateNameKey(shown))
    return "yours";
  const key = templateNameKey(shown);
  return key === templateNameKey(declared) || others.has(key)
    ? "rename"
    : "yours";
}

/**
 * A template's LABELS, read in ONE place: the words its items take in the
 * pod's content language (language packs, contract "labels:", names only in
 * v1). A label never renames a slug, and it is not an override
 * (`template-overrides.ts`): it says the same item in another language.
 *
 * A space records each layer's labels: its own template's on the state
 * (`TemplateState.labels`), each extension's on its pack entry
 * (`TemplatePackEntry.labels`, `labelsOnly`). Per key, for one language:
 *
 *   1. the most specific layer's label: the extensions, the last recorded
 *      first, then the space's own template;
 *   2. a labels-only extension's (one that adds no kind, view or playbook),
 *      only for a key no other layer labels;
 *   3. nothing: the caller keeps the template's own word.
 *
 * The person's own name beats all of them; that is the caller's to tell
 * (`template-item-name.ts`). Pure.
 */
import type {
  TemplateKindLabel,
  TemplateLabels,
  TemplateLabelValue,
} from "@synap-core/types/workspaces";
import type { TemplatePackEntry } from "@synap-core/types/workspaces/settings";

/** Bounds, the same as the control plane's and the catalog validator's. */
export const LABEL_LANGUAGES_MAX = 10;
export const LABEL_KEYS_MAX = 2000;
export const LABEL_KEY_MAX = 300;
export const LABEL_WORD_MAX = 200;

/** A kind's key: `profiles.<slug>` exactly. Only it takes a kind label. */
const KIND_KEY = /^profiles\.[^.\s]+$/;

const isMap = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** A word as a label holds it: trimmed, 1..200 characters, else none. */
function word(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const w = v.trim();
  return w.length > 0 && w.length <= LABEL_WORD_MAX ? w : undefined;
}

function readValue(key: string, v: unknown): TemplateLabelValue | undefined {
  if (!KIND_KEY.test(key) || !isMap(v)) return word(v);
  const one = word(v.one);
  if (!one) return undefined;
  const other = word(v.other);
  const kind: TemplateKindLabel = { one };
  if (other) kind.other = other;
  if (v.gender === "m" || v.gender === "f") kind.gender = v.gender;
  if (typeof v.elides === "boolean") kind.elides = v.elides;
  return kind;
}

/**
 * Labels as stored or sent (untyped JSON), read within the contract's bounds:
 * a value that is not a label, a key too long and what is past a limit are
 * left out. `undefined` when nothing is left.
 */
export function readLabels(raw: unknown): TemplateLabels | undefined {
  if (!isMap(raw)) return undefined;
  const out: TemplateLabels = {};
  let any = false;
  for (const [language, map] of Object.entries(raw).slice(
    0,
    LABEL_LANGUAGES_MAX
  )) {
    if (!isMap(map)) continue;
    const keys: Record<string, TemplateLabelValue> = {};
    let n = 0;
    for (const [key, v] of Object.entries(map).slice(0, LABEL_KEYS_MAX)) {
      if (!key || key.length > LABEL_KEY_MAX) continue;
      const value = readValue(key, v);
      if (value === undefined) continue;
      keys[key] = value;
      n++;
    }
    if (n > 0) {
      out[language] = keys;
      any = true;
    }
  }
  return any ? out : undefined;
}

/** The same labels, whatever order the keys were stored in (JSONB reorders). */
export function sameLabels(
  a: TemplateLabels | undefined,
  b: TemplateLabels | undefined
): boolean {
  const stable = (v: unknown): unknown =>
    isMap(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, stable(v[k])])
        )
      : v;
  return (
    JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null))
  );
}

/** One layer's labels, as the reader weighs them. */
export interface LabelLayer {
  /** The package whose labels these are. */
  slug: string | null;
  labels: TemplateLabels | undefined;
  /** Adds no kind, view or playbook: fills only a key no other layer labels. */
  labelsOnly?: boolean;
}

/**
 * A space's layers, most specific first: its extensions (the last recorded
 * first), then its own template. `applying` is the template an apply reads
 * now: its labels stand for what the space recorded of it, when it has some.
 */
export function labelLayers(input: {
  /** The space's own template and its recorded labels. */
  own?: { slug: string | null; labels?: unknown } | null;
  packs?: readonly TemplatePackEntry[];
  applying?: {
    slug: string;
    labels?: unknown;
    /** It is the space's own template, not an extension. */
    own: boolean;
    labelsOnly?: boolean;
  };
}): LabelLayer[] {
  const { own, applying } = input;
  const fresh = applying ? readLabels(applying.labels) : undefined;
  const layers: LabelLayer[] = [];
  const packs = [...(input.packs ?? [])].reverse();
  let applied = !applying || applying.own;
  for (const p of packs) {
    if (applying && !applying.own && p.slug === applying.slug) {
      applied = true;
      layers.push({
        slug: p.slug,
        labels: fresh ?? readLabels(p.labels),
        labelsOnly: applying.labelsOnly ?? p.labelsOnly === true,
      });
    } else
      layers.push({
        slug: p.slug,
        labels: readLabels(p.labels),
        labelsOnly: p.labelsOnly === true,
      });
  }
  // An extension not recorded yet (its first install) is the newest layer.
  if (!applied && applying)
    layers.unshift({
      slug: applying.slug,
      labels: fresh,
      labelsOnly: applying.labelsOnly === true,
    });
  layers.push({
    slug: own?.slug ?? null,
    labels:
      (applying?.own ? fresh : undefined) ?? readLabels(own?.labels ?? null),
  });
  return layers;
}

/** The word a key takes in one language, and where it comes from. */
export interface ResolvedLabel {
  word: string;
  /** The package that gave it. */
  source: string | null;
  /** A kind's label: its singular (`word`), plural and grammar. */
  kind?: { one: string; other?: string; gender?: "m" | "f"; elides?: boolean };
}

const wordOf = (v: TemplateLabelValue): string =>
  typeof v === "string" ? v : v.one;

function resolved(layer: LabelLayer, v: TemplateLabelValue): ResolvedLabel {
  return {
    word: wordOf(v),
    source: layer.slug,
    ...(typeof v === "string" ? {} : { kind: { ...v } }),
  };
}

/**
 * The label of `key` in `language`, by the precedence above; null when no
 * layer labels it (the template's own word stays).
 */
export function resolveLabel(
  layers: readonly LabelLayer[],
  language: string,
  key: string
): ResolvedLabel | null {
  const at = (l: LabelLayer) => l.labels?.[language]?.[key];
  const layer =
    layers.find((l) => !l.labelsOnly && at(l) !== undefined) ??
    layers.find((l) => l.labelsOnly && at(l) !== undefined);
  return layer ? resolved(layer, at(layer)!) : null;
}

/** Every key a layer labels in `language`, each with its word. */
export function resolveLabels(
  layers: readonly LabelLayer[],
  language: string
): Map<string, ResolvedLabel> {
  const out = new Map<string, ResolvedLabel>();
  const keys = new Set(
    layers.flatMap((l) => Object.keys(l.labels?.[language] ?? {}))
  );
  for (const key of keys) {
    const label = resolveLabel(layers, language, key);
    if (label) out.set(key, label);
  }
  return out;
}

/**
 * Every word any layer gives `key`, in any language: names the template gave
 * the item, so a row that still shows one of them is the template's, not the
 * person's (`template-item-name.ts`).
 */
export function labelWords(
  layers: readonly LabelLayer[],
  key: string
): string[] {
  const words = new Set<string>();
  for (const l of layers)
    for (const map of Object.values(l.labels ?? {})) {
      const v = map?.[key];
      if (v !== undefined) words.add(wordOf(v));
    }
  return [...words];
}

/** The keys `slug`'s own layer labels in `language`. */
export function keysLabelledBy(
  layers: readonly LabelLayer[],
  slug: string,
  language: string
): string[] {
  return layers
    .filter((l) => l.slug === slug)
    .flatMap((l) => Object.keys(l.labels?.[language] ?? {}));
}

/**
 * A definition that adds no kind, view or playbook: a labels-only extension
 * (catalog rule `labels-only-adds`). Read off what it declares.
 */
export function isLabelsOnly(definition: {
  labels?: unknown;
  profiles?: readonly unknown[];
  views?: readonly unknown[];
  playbooks?: readonly unknown[];
}): boolean {
  return (
    readLabels(definition.labels) !== undefined &&
    !definition.profiles?.length &&
    !definition.views?.length &&
    !definition.playbooks?.length
  );
}

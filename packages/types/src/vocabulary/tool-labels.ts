/**
 * Tool labels — THE door from an AI tool's machine name to the words a person
 * reads ("search_unified" → "Searching your pod").
 *
 * WHY. Four hand tables answered this independently and disagreed: chat-ui's
 * `StreamStatus` and `StreamingPartsList` (two copies of one `TOOL_VERBS`,
 * "Searching your notes…"), ai-chat's `AIStepsPanel` ("Searched entities"), and
 * the IS's own `TOOL_DISPLAY_NAMES` ("Searching your workspace"). Every tool none
 * of them listed leaked its snake_case name. This file merges them.
 *
 * THREE MOODS, not two — a tool is watched WHILE it runs, which an action
 * proposal never is:
 *   - `progressive` — what the agent is doing now: the live status line.
 *   - `past`        — what it did: the settled trace, receipts.
 *   - `imperative`  — what it would do: an approval prompt, a button.
 *
 * HOW. Most IS tools are `<verb>_<object>` (`create_document`, `list_views`), so
 * a label is COMPOSED: the verb from {@link TOOL_VERB_MOODS}, the object from the
 * ONE noun door ({@link resolveObjectNoun}) — so `create_automation` reads
 * "Creating rule" because the glossary calls an automation a rule, and a rename
 * there reaches the tool label for free. Names whose composition reads badly,
 * or that are not `<verb>_<object>`, take a whole-name row in
 * {@link TOOL_LABEL_OVERRIDES}.
 *
 * UNKNOWN tools humanize (`frobnicate_thing` → "Frobnicate thing", every mood):
 * safe, never a raw token, and deliberately mood-less — a guess at tense for a
 * verb nobody curated is how "Complete capture" once rendered as history.
 * {@link isKnownToolName} lets a caller prefer a producer-authored title instead.
 */

import type { Locale } from "../i18n/locale.js";
import { OBJECT_KINDS, OBJECT_KIND_ALIASES } from "./object-kinds.js";
import {
  humanizeToken,
  nounInSentence,
  nounParams,
  resolveNoun,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "./index.js";
import {
  TOOL_LABEL_ROWS,
  TOOL_VERB_ROWS,
  type ToolLabelMood,
  type ToolLabelMoods,
} from "./tool-label-rows.js";
import { catalogLocaleOf, sentences, translatedWord } from "./translate.js";

export type { ToolLabelMood, ToolLabelMoods } from "./tool-label-rows.js";

/**
 * The leading verb of a `<verb>_<object>` tool name, in all three moods.
 * `get` reads as "Read": the person cares that the agent looked, not how.
 * (The rows live in `tool-label-rows.ts`, so the catalog can key them.)
 */
export const TOOL_VERB_MOODS: Readonly<Record<string, ToolLabelMoods>> =
  TOOL_VERB_ROWS;

/**
 * Whole-name rows: tools that are not `<verb>_<object>`, or whose composed
 * label would mislead ("Searching unified"). Seeded from the four merged tables.
 */
export const TOOL_LABEL_OVERRIDES: Readonly<Record<string, ToolLabelMoods>> =
  TOOL_LABEL_ROWS;

/**
 * Words for a tool nobody named: it reads "Working on it" ("Je m'en occupe"),
 * never the technical name. English keeps its humanized fallback in
 * {@link resolveToolLabel}; this is what a surface that speaks for the person
 * (the working line) and the French rows use.
 */
export function resolveUnnamedToolLabel(
  mood: ToolLabelMood = "progressive",
  locale?: Locale
): string {
  return (
    sentences(catalogLocaleOf(locale)) as unknown as (key: string) => string
  )(`vocabulary.workingOnIt.${mood}`);
}

/** The states of the working line that are words of their own (a tool's are its label). */
export type WorkingLineWordKey =
  "starting" | "reading" | "thinking" | "writing";

/**
 * The working line's words ("Getting ready", "Je lis vos fiches") in `locale`
 * (else the ambient catalog locale), through `vocabulary.working.<key>`.
 */
export function workingLineWord(
  key: WorkingLineWordKey,
  locale?: Locale
): string {
  return (
    sentences(catalogLocaleOf(locale)) as unknown as (key: string) => string
  )(`vocabulary.working.${key}`);
}

/** A tool's object segment as a kind key, singular — `views` → `view`. */
function singularKind(object: string): string | null {
  const known = (k: string) => k in OBJECT_KINDS || k in OBJECT_KIND_ALIASES;
  if (known(object)) return OBJECT_KIND_ALIASES[object] ?? object;
  if (object.endsWith("s") && known(object.slice(0, -1))) {
    const k = object.slice(0, -1);
    return OBJECT_KIND_ALIASES[k] ?? k;
  }
  return null;
}

const VERB_MOODS: readonly ToolLabelMood[] = [
  "progressive",
  "past",
  "imperative",
];

/**
 * A `<verb>_<kind>` tool in a locale other than English: the verb's message
 * (`toolVerb.<verb>.<mood>`) read through the kind's noun with its grammar
 * ("Je crée une tâche"). A name whose object is not one kind (a phrase, a
 * word nobody curated) cannot agree, so it says it is working on it.
 */
function composeIn(toolName: string, locale: Locale): ToolLabelMoods | null {
  const cut = toolName.indexOf("_");
  if (cut <= 0) return null;
  const verbKey = toolName.slice(0, cut);
  if (!Object.hasOwn(TOOL_VERB_ROWS, verbKey)) return null;
  const kind = singularKind(toolName.slice(cut + 1));
  const t = sentences(locale) as unknown as (
    key: string,
    params: Record<string, string>
  ) => string;
  const out = {} as Record<ToolLabelMood, string>;
  for (const mood of VERB_MOODS) {
    const key = `toolVerb.${verbKey}.${mood}`;
    out[mood] =
      kind && translatedWord(key, locale) !== undefined
        ? t(key, { ...nounParams(resolveNoun(kind, locale)) })
        : resolveUnnamedToolLabel(mood, locale);
  }
  return out;
}

function compose(toolName: string): ToolLabelMoods | null {
  const cut = toolName.indexOf("_");
  if (cut <= 0) return null;
  const verb = TOOL_VERB_MOODS[toolName.slice(0, cut)];
  const object = toolName.slice(cut + 1);
  if (!verb || !object) return null;
  const kind = singularKind(object);
  const tail = kind
    ? nounInSentence(
        toolName.startsWith("list_")
          ? resolveObjectNounPlural(kind)
          : resolveObjectNoun(kind)
      )
    : object.includes("_")
      ? // A phrase (`session_to_playbook`, `workspace_template`): each word
        // that names a kind goes through the noun door, so the phrase uses the
        // glossary's words ("session to template", "space template").
        object
          .split("_")
          .filter(Boolean)
          .map((word) => {
            const k = singularKind(word);
            return k ? nounInSentence(resolveObjectNoun(k)) : word;
          })
          .join(" ")
      : nounInSentence(resolveObjectNoun(object));
  return {
    progressive: `${verb.progressive} ${tail}`,
    past: `${verb.past} ${tail}`,
    imperative: `${verb.imperative} ${tail}`,
  };
}

function normalize(toolName: string): string {
  return toolName.trim().toLowerCase();
}

/**
 * True when this door has curated words for the tool (an override or a known
 * verb). False means {@link resolveToolLabel} will only humanize — a caller
 * holding a producer-authored title should prefer that title then.
 */
export function isKnownToolName(toolName: string | null | undefined): boolean {
  if (!toolName) return false;
  const key = normalize(toolName);
  return key in TOOL_LABEL_OVERRIDES || compose(key) !== null;
}

/**
 * The human label for an AI tool, in the requested mood. Never a raw token:
 * an unknown tool humanizes (the same words in every mood — see the header).
 */
export function resolveToolLabel(
  toolName: string | null | undefined,
  mood: ToolLabelMood = "progressive",
  /** The catalog locale; the ambient catalog locale when absent. */
  locale?: Locale
): string {
  if (!toolName) return "";
  const key = normalize(toolName);
  const loc = catalogLocaleOf(locale);
  if (loc !== "en") {
    if (Object.hasOwn(TOOL_LABEL_OVERRIDES, key)) {
      const word = translatedWord(`toolLabel.${key}.${mood}`, loc);
      if (word !== undefined) return word;
    } else {
      const composed = composeIn(key, loc);
      if (composed) return composed[mood];
    }
    // A tool nobody named: never its technical name.
    if (!isKnownToolName(toolName)) return resolveUnnamedToolLabel(mood, loc);
  }
  const row = TOOL_LABEL_OVERRIDES[key] ?? compose(key);
  return row ? row[mood] : humanizeToken(toolName);
}

/**
 * A capability verb as an automation step reads it: "apify.run_actor" →
 * "Run actor (Apify)". The provider prefix stays, in words, because it says
 * what the step reaches. Every surface that names a step reads it here.
 */
export function resolveVerbStepLabel(verbId: string): string {
  const dot = verbId.indexOf(".");
  const label = resolveToolLabel(verbId, "imperative");
  return dot > 0 ? `${label} (${humanizeToken(verbId.slice(0, dot))})` : label;
}

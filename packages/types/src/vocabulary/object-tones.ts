/**
 * Object TONES — the ONE answer to "which tone does this kind of document or
 * view wear?", shared by pod admin's cards and the palette's kind marks so a
 * kind shows in the same colour everywhere (founder, 20 Dec 2026).
 *
 * A tone is one of the unit-state tone pairs of the design tokens
 * (`--synap-tone-<tone>-fill` / `-ink`): the FILL is a mark (glyph, edge,
 * wash), text on a tint stays the main text colour or the tone's ink.
 *
 * Keyed by the SAME words the rest of the vocabulary uses: a document's
 * format (`DOCUMENT_FORMATS`: markdown, text, code, html, pdf, docx), a view's
 * lens (the keys of `VIEW_LENS_ICONS`: table, kanban, calendar, whiteboard,
 * …) and the generic kind words `document`, `file`, `page`, `slides`, `view`.
 *
 *   text document (document, markdown, text)        primary
 *   file (file, code, pdf, docx)                    text-muted
 *   page (page, html)                               success
 *   slides                                          warning
 *   view layouts (view and every lens but whiteboard) info
 *   whiteboard                                      text-muted
 *   anything else                                   text-muted (NEUTRAL, never throws)
 *
 * NOT covered: a record's own kind (person, finding, deal, …). Those read
 * their colour from their profile's declared identity (`resolveObjectIdentity`,
 * `uiHints.color`), never from here.
 *
 * Pure + dependency-free (the vocabulary contract): no React, no copy.
 */

import { VIEW_LENS_ICONS } from "./object-kinds.js";

/** The tones a kind can wear: the `--synap-tone-*` pairs by name. */
export type ObjectTone =
  "primary" | "info" | "success" | "warning" | "text-muted";

/** The tone of a kind nothing here names. */
export const NEUTRAL_OBJECT_TONE: ObjectTone = "text-muted";

/** The non-lens kind words, and their tones. */
const GENERIC_TONES = {
  document: "primary",
  markdown: "primary",
  text: "primary",
  file: "text-muted",
  code: "text-muted",
  pdf: "text-muted",
  docx: "text-muted",
  page: "success",
  html: "success",
  slides: "warning",
  view: "info",
} as const satisfies Record<string, ObjectTone>;

/** Every view lens is a view (info) except the whiteboard, which is text-muted. */
const LENS_TONES: Readonly<Record<string, ObjectTone>> = Object.fromEntries(
  Object.keys(VIEW_LENS_ICONS).map((lens) => [
    lens,
    lens === "whiteboard" ? "text-muted" : "info",
  ])
);

/** The kind words that have a tone (generic words and every view lens). */
export const OBJECT_TONE_KEYS: readonly string[] = [
  ...Object.keys(GENERIC_TONES),
  ...Object.keys(LENS_TONES),
];

/**
 * The tone of a kind word (a document format, a view lens, `file`, `page`,
 * `slides`, …). An unknown or empty word returns the neutral tone.
 */
export function resolveObjectTone(kind: string | null | undefined): ObjectTone {
  const key = (kind ?? "").trim();
  if (Object.hasOwn(GENERIC_TONES, key))
    return GENERIC_TONES[key as keyof typeof GENERIC_TONES];
  if (Object.hasOwn(LENS_TONES, key)) return LENS_TONES[key]!;
  return NEUTRAL_OBJECT_TONE;
}

/** The tone's fill and ink as CSS custom-property references (`synap-tokens.css`). */
export function objectToneVars(tone: ObjectTone): {
  fill: string;
  ink: string;
} {
  return {
    fill: `var(--synap-tone-${tone}-fill)`,
    ink: `var(--synap-tone-${tone}-ink)`,
  };
}

/**
 * How a host presents a renderer-bundle cell it places (founder, 13 Dec 2026:
 * pod admin must not wrap every cell in a default card). Opt-in and pure (no
 * imports: the renderables leaf reads it too).
 *
 *   content  the default: a cell that draws content (a board, a map, a
 *            record) keeps the host's card chrome (ring, Full size row).
 *   control  a cell that IS a control (an icon picker, a menu, a form): the
 *            host places it (position, size) and adds no layout UI of its
 *            own: no ring, no Full size row, no reserved empty height.
 *
 * It is a declaration of the cell (`RendererBundleCell.presentation`, checked
 * by `validateRendererBundleDefinition`), kept in the installed cell's config
 * (`CELL_PRESENTATION_CONFIG_KEY`, beside its `inputs`), and read ONCE by the
 * host that runs the cell (`cellPresentation`). No frame-contract bump: it
 * changes the host's chrome only, never what a cell asks or is told. A pod
 * that does not know the field never stores it and draws the cell as before
 * (content), so an older host degrades to today's look.
 */

/** The presentations a renderer cell may declare. */
export const CELL_PRESENTATIONS = ["content", "control"] as const;
export type CellPresentation = (typeof CELL_PRESENTATIONS)[number];

/** Where the pod keeps a cell's declared presentation: its `defaultConfig`. */
export const CELL_PRESENTATION_CONFIG_KEY = "presentation" as const;

/** A declared presentation, checked. */
export function parseCellPresentation(
  value: unknown
): { ok: true; value: CellPresentation } | { ok: false; error: string } {
  if ((CELL_PRESENTATIONS as readonly unknown[]).includes(value))
    return { ok: true, value: value as CellPresentation };
  return {
    ok: false,
    error: `"${String(value)}" is not a presentation (${CELL_PRESENTATIONS.join(", ")}).`,
  };
}

/**
 * The presentation an installed cell (its definition as the pod answers it,
 * with its `defaultConfig`) declared. Anything unreadable or undeclared is
 * `content`: a host never drops a cell's chrome on a guess.
 */
export function cellPresentation(definition: unknown): CellPresentation {
  if (!definition || typeof definition !== "object") return "content";
  const config = (definition as { defaultConfig?: unknown }).defaultConfig;
  if (!config || typeof config !== "object") return "content";
  const parsed = parseCellPresentation(
    (config as Record<string, unknown>)[CELL_PRESENTATION_CONFIG_KEY]
  );
  return parsed.ok ? parsed.value : "content";
}

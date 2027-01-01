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
 *   page     a cell that IS the page of the object it is placed for (founder,
 *            16 Dec 2026, the channel wave, plan b70cb81c: the room). A cell
 *            CHOSEN for an object gets the whole view whatever it declares
 *            (founder, 30 Dec 2026); it declares `page` only to be told where
 *            it sits and to keep the window controls. The host draws NO object
 *            page around it (no header, no facts, no Advanced, no linked
 *            object chip, no fixed-height box). The cell gets the whole region
 *            and owns its scroll; the host keeps only its WINDOW controls
 *            (Close, Full screen, Side panel, Share, Home, Back), overlaid on
 *            the cell's header row, and tells the frame where it placed it and
 *            how much room those controls take (`placement`, `hostInset` in
 *            the init, `CellFrameInitContext`). Open to any bundle, like
 *            `control`: the host's window controls never move, so a page cell
 *            cannot hide Close or Home.
 *
 * It is a declaration of the cell (`RendererBundleCell.presentation`, checked
 * by `validateRendererBundleDefinition`), kept in the installed cell's config
 * (`CELL_PRESENTATION_CONFIG_KEY`, beside its `inputs`), and read ONCE by the
 * host that runs the cell (`cellPresentation`). `content` and `control`
 * change the host's chrome only, never what a cell asks or is told; `page`
 * also adds what the init tells a page cell (frame contract 37,
 * `CELL_FRAME_PAGE_INIT_FIELDS`). A pod that does not know the field never
 * stores it and draws the cell as before (content). A pod on 36 or older
 * knows the field but not `page`: it would refuse the bundle as invalid, so
 * a bundle that declares `page` needs frame contract 37 and an older pod
 * holds it (never draws it as content).
 */

/** The presentations a renderer cell may declare. */
export const CELL_PRESENTATIONS = ["content", "control", "page"] as const;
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

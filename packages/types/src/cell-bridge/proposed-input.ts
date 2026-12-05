/**
 * The PROPOSED input (frame contract v9, wave 7 design fe9803a4 §2.2, founder
 * decision F1): a renderer cell may draw an object as a pending request would
 * leave it, inside the host's request frame, instead of the host's own field
 * list. Opt-in, and pure (no imports: the renderables leaf reads it too).
 *
 *   declare  a renderer bundle's cell names the inputs it draws
 *            (`RendererBundleCell.inputs`, checked by
 *            `validateRendererBundleDefinition` and `parseCellFrameInputs`);
 *            the pod keeps the declaration in the installed cell's config
 *            (`CELL_FRAME_INPUTS_CONFIG_KEY`, beside its `editorSchema`).
 *   pass     a host hands `proposed` (`CellFrameInitContext.proposed`) ONLY
 *            to a cell that declared it (`cellDeclaresInput`): a cell that
 *            did not would draw the request's values as the object's real
 *            ones. Without the declaration the host keeps its own drawing.
 *   carry    only the fields the request sets, each with its value now
 *            (`before`, only when the viewer may read the object) and its
 *            value once approved (`after`): raw values, read by the cell
 *            against its own property definitions.
 *   write    while a frame draws a proposed state every `synap:mutate` from
 *            it is answered denied (`CELL_FRAME_PROPOSED_WRITE_REFUSED`,
 *            `createCellFrameHost`): a layer is read-only, deciding is the
 *            host's bar, never a second write path.
 */

/** The inputs a renderer cell may declare it draws. */
export const CELL_FRAME_INPUTS = ["proposed"] as const;
export type CellFrameInput = (typeof CELL_FRAME_INPUTS)[number];

/** Where the pod keeps a cell's declared inputs: its stored `defaultConfig`. */
export const CELL_FRAME_INPUTS_CONFIG_KEY = "inputs" as const;

/** What a request does to the object the frame draws. */
export const CELL_FRAME_PROPOSED_OPS = [
  "create",
  "update",
  "delete",
  "move",
] as const;
export type CellFrameProposedOp = (typeof CELL_FRAME_PROPOSED_OPS)[number];

/** One field the request sets. */
export interface CellFrameProposedField {
  /** The object's field: `title`, `description`, `properties.<slug>`. */
  path: string;
  /** `add` a value it did not have, `change` a value, `remove` it. */
  op: "add" | "change" | "remove";
  /**
   * Its value now. Absent for a create, an add, and whenever the viewer may
   * not read the object (only what the request sets is shown, design F7).
   */
  before?: unknown;
  /** Its value once approved. Absent for a remove. */
  after?: unknown;
  /** It changed after the request was made (`changed_since`). */
  drift: "unchanged" | "changed_since" | "unknown";
}

/** The object as the pending request would leave it (`synap:init` `proposed`). */
export interface CellFrameProposed {
  op: CellFrameProposedOp;
  /** Only the fields the request sets, in the pod's order. */
  fields: CellFrameProposedField[];
  /** A status move: the lifecycle keys, from (null: none before) and to. */
  move?: { from: string | null; to: string; final: boolean };
}

/** What a frame drawing a proposed state reads when it asks to write. */
export const CELL_FRAME_PROPOSED_WRITE_REFUSED =
  "This shows a change that waits for a decision: decide it first, then edit.";

/**
 * A cell's declared inputs, checked: a list of known inputs, each once. The
 * one parser the bundle check and the pod's install use.
 */
export function parseCellFrameInputs(
  value: unknown
): { ok: true; value: CellFrameInput[] } | { ok: false; error: string } {
  if (!Array.isArray(value))
    return { ok: false, error: "inputs must be a list of input names." };
  const seen = new Set<string>();
  for (const input of value) {
    if (
      typeof input !== "string" ||
      !(CELL_FRAME_INPUTS as readonly string[]).includes(input)
    )
      return {
        ok: false,
        error: `"${String(input)}" is not an input a cell can draw (${CELL_FRAME_INPUTS.join(", ")}).`,
      };
    if (seen.has(input))
      return { ok: false, error: `"${input}" is named twice.` };
    seen.add(input);
  }
  return { ok: true, value: [...seen] as CellFrameInput[] };
}

/**
 * Whether an installed cell (its definition as the pod answers it, with its
 * `defaultConfig`) declared it draws `input`. Anything unreadable is "no":
 * a host never passes an input on a guess.
 */
export function cellDeclaresInput(
  definition: unknown,
  input: CellFrameInput
): boolean {
  if (!definition || typeof definition !== "object") return false;
  const config = (definition as { defaultConfig?: unknown }).defaultConfig;
  if (!config || typeof config !== "object") return false;
  const declared = (config as Record<string, unknown>)[
    CELL_FRAME_INPUTS_CONFIG_KEY
  ];
  const parsed = parseCellFrameInputs(declared);
  return parsed.ok && parsed.value.includes(input);
}

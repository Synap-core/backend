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
 *            against its own property definitions. A document a request
 *            would CREATE also carries its whole body (`content`, contract
 *            10): it has no id yet, so the cell draws that text, read-only,
 *            and opens no room.
 *   write   while a frame draws a proposed state every `synap:mutate` from
 *            it is answered denied (`CELL_FRAME_PROPOSED_WRITE_REFUSED`,
 *            `createCellFrameHost`): a layer is read-only, deciding is the
 *            host's bar, never a second write path.
 *   several an object several requests wait on at once (a whiteboard: the
 *            founder, 15 Dec 2026, "a board shows all its pending proposals
 *            at once") carries every waiting request's fields, each named by
 *            its request (`requestId`), and the request the host's bar
 *            decides (`CellFrameProposed.requestId`): the cell draws the
 *            others as other requests, never as the one being decided.
 *            Optional and additive (no contract bump): a host that sends one
 *            request names none, and a cell that reads neither draws every
 *            field as the request.
 *   edit     a document a request would CHANGE (contract 53, plan 8516bc85,
 *            slice 1): the cell that declares `proposed-edit` is handed the
 *            body now (`content.before`), the body once approved
 *            (`content.after`) and, when the host can split the change, its
 *            hunks (`content.hunks`: `{ id, old, new }` each). It draws the
 *            stored text read-only, with each hunk as a suggestion, joins no
 *            room and writes nothing. It tells the host what the person
 *            staged with `updateContext` (`proposedDecisionsMeta`, read by
 *            `parseProposedDecisions`); the host's bar decides. A NEW input
 *            name, not a widening of `proposed`: a document cell that
 *            declared only `proposed` would draw the live editor read-only
 *            with no marks, a silent wrong drawing, so it never gets an edit.
 */

/** The inputs a renderer cell may declare it draws. */
export const CELL_FRAME_INPUTS = ["proposed", "proposed-edit"] as const;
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
  /**
   * The request that sets it, when the host draws several at once. Absent:
   * the one request the host's bar decides.
   */
  requestId?: string;
}

/** The object as the pending request would leave it (`synap:init` `proposed`). */
export interface CellFrameProposed {
  op: CellFrameProposedOp;
  /** Only the fields the request sets, in the pod's order. */
  fields: CellFrameProposedField[];
  /** A status move: the lifecycle keys, from (null: none before) and to. */
  move?: { from: string | null; to: string; final: boolean };
  /** A document's body as the request would leave it (contract 11). */
  content?: CellFrameProposedContent;
  /**
   * The request the host's bar decides, when the fields come from several
   * (`CellFrameProposedField.requestId`). Absent: every field is its.
   */
  requestId?: string;
}

/** The text forms a proposed body may carry (contract 11). */
export const CELL_FRAME_PROPOSED_CONTENT_FORMATS = ["markdown"] as const;
export type CellFrameProposedContentFormat =
  (typeof CELL_FRAME_PROPOSED_CONTENT_FORMATS)[number];

/**
 * A document's body as the request would leave it (contract 11): for a
 * create, the whole text the document will hold. A stored HTML page is never
 * carried here: an unapproved page reads nothing and runs in no cell (the
 * host keeps it on its own preview).
 */
export interface CellFrameProposedContent {
  format: CellFrameProposedContentFormat;
  /** The whole body once approved. */
  after: string;
  /**
   * The stored body the change was computed on (contract 53, an edit of an
   * existing document): the text a cell draws, with the hunks over it.
   * Absent for a create.
   */
  before?: string;
  /**
   * The change split into parts a person decides one by one (contract 53).
   * Absent: the host decides the change whole, and the cell draws it as one.
   */
  hunks?: CellFrameProposedHunk[];
}

/** One part of a document change: the text it replaces and its replacement. */
export interface CellFrameProposedHunk {
  /** The host's id for it, unique in the change; echoed in the decisions. */
  id: string;
  /** The text now (in `content.before`). */
  old: string;
  /** The text once approved. */
  new: string;
}

/**
 * The proposed state of a document a request would CREATE: its title (a
 * `title` field the request sets) and its whole markdown body. The one
 * builder, so every host hands a document cell the same shape.
 */
export function proposedDocumentCreate(input: {
  title: string | null;
  markdown: string;
}): CellFrameProposed {
  const title = input.title?.trim() ?? "";
  return {
    op: "create",
    fields: title
      ? [{ path: "title", op: "add", after: title, drift: "unchanged" }]
      : [],
    content: { format: "markdown", after: input.markdown },
  };
}

/**
 * The proposed state of an EXISTING document a request would change (contract
 * 53, input `proposed-edit`): the body now, the body once approved and, when
 * the host can split the change, its hunks. `hunks: null` (or an empty list)
 * sends none: the change is decided whole. The one builder, so every host
 * hands a document cell the same shape.
 */
export function proposedDocumentEdit(input: {
  before: string;
  after: string;
  hunks: readonly CellFrameProposedHunk[] | null;
}): CellFrameProposed {
  const content: CellFrameProposedContent = {
    format: "markdown",
    before: input.before,
    after: input.after,
  };
  if (input.hunks && input.hunks.length > 0)
    content.hunks = input.hunks.map((h) => ({
      id: h.id,
      old: h.old,
      new: h.new,
    }));
  return { op: "update", fields: [], content };
}

const FIELD_OPS: ReadonlySet<string> = new Set(["add", "change", "remove"]);

/**
 * What a frame reads from its init's `proposed` (raw JSON from the host):
 * the proposed state when it is well formed, else null. A cell never draws
 * a value it could not read as a proposed state as if it were one.
 */
export function readCellFrameProposed(
  value: unknown
): CellFrameProposed | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.op !== "string" ||
    !(CELL_FRAME_PROPOSED_OPS as readonly string[]).includes(v.op) ||
    !Array.isArray(v.fields)
  )
    return null;
  const fields = v.fields.filter(
    (f): f is CellFrameProposedField =>
      !!f &&
      typeof f === "object" &&
      typeof (f as { path?: unknown }).path === "string" &&
      FIELD_OPS.has(String((f as { op?: unknown }).op)) &&
      ((f as { requestId?: unknown }).requestId === undefined ||
        typeof (f as { requestId?: unknown }).requestId === "string")
  );
  if (fields.length !== v.fields.length) return null;
  const out: CellFrameProposed = {
    op: v.op as CellFrameProposedOp,
    fields,
  };
  if (v.requestId !== undefined) {
    if (typeof v.requestId !== "string" || !v.requestId) return null;
    out.requestId = v.requestId;
  }
  if (v.move !== undefined) {
    const move = v.move as CellFrameProposed["move"] | null;
    if (!move || typeof move !== "object" || typeof move.to !== "string")
      return null;
    out.move = move;
  }
  if (v.content !== undefined) {
    const c = v.content as {
      format?: unknown;
      after?: unknown;
      before?: unknown;
      hunks?: unknown;
    } | null;
    if (
      !c ||
      typeof c !== "object" ||
      !(CELL_FRAME_PROPOSED_CONTENT_FORMATS as readonly string[]).includes(
        String(c.format)
      ) ||
      typeof c.after !== "string"
    )
      return null;
    const content: CellFrameProposedContent = {
      format: c.format as CellFrameProposedContentFormat,
      after: c.after,
    };
    if (c.before !== undefined) {
      if (typeof c.before !== "string") return null;
      content.before = c.before;
    }
    if (c.hunks !== undefined) {
      // Hunks are an edit's: they are parts of `before`, so they need it.
      if (typeof c.before !== "string" || !Array.isArray(c.hunks)) return null;
      const ids = new Set<string>();
      const hunks: CellFrameProposedHunk[] = [];
      for (const h of c.hunks as unknown[]) {
        const r = h as { id?: unknown; old?: unknown; new?: unknown } | null;
        if (
          !r ||
          typeof r !== "object" ||
          typeof r.id !== "string" ||
          !r.id ||
          ids.has(r.id) ||
          typeof r.old !== "string" ||
          typeof r.new !== "string"
        )
          return null;
        ids.add(r.id);
        hunks.push({ id: r.id, old: r.old, new: r.new });
      }
      content.hunks = hunks;
    }
    out.content = content;
  }
  return out;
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

// ── What an edit's frame tells the host (contract 53) ──────────────────────

/** What the person staged for one hunk. */
export const CELL_FRAME_PROPOSED_DECISIONS = ["accept", "reject"] as const;
export type CellFrameProposedDecision =
  (typeof CELL_FRAME_PROPOSED_DECISIONS)[number];

/** The `updateContext` meta keys an edit's frame posts. */
export const PROPOSED_DECISIONS_META_KEY = "proposedDecisions" as const;
export const PROPOSED_UNPLACED_META_KEY = "proposedUnplaced" as const;

/** The most hunk ids one decisions meta may name (a bound on a frame's post). */
export const PROPOSED_DECISIONS_MAX = 500;
/** The longest hunk id a decisions meta may name. */
export const PROPOSED_DECISION_ID_MAX = 200;

/** What the host reads from an edit frame's `synap:context-update`. */
export interface ProposedDecisions {
  /** Hunk id → what the person staged. A hunk not named is undecided. */
  decisions: Record<string, CellFrameProposedDecision>;
  /** Hunks the frame could not place in the text (the host shows the diff). */
  unplaced: string[];
}

/**
 * The context-update meta an edit frame posts: the FULL map of what is staged
 * and the hunks it could not place, every time (idempotent, so it cannot
 * drift: the host replaces its state, never merges).
 */
export function proposedDecisionsMeta(
  decisions: Readonly<Record<string, CellFrameProposedDecision>>,
  unplaced: readonly string[] = []
): Record<string, unknown> {
  return {
    [PROPOSED_DECISIONS_META_KEY]: { ...decisions },
    [PROPOSED_UNPLACED_META_KEY]: [...unplaced],
  };
}

/**
 * A context-update's meta → the decisions it carries, or `undefined` when the
 * meta says nothing about them (another key) or says it malformed: a
 * malformed post is ignored whole, never read as "nothing staged" (which
 * would drop what the person staged). `proposedUnplaced` is optional, a list
 * of short strings, else the post is malformed.
 */
export function parseProposedDecisions(
  meta: unknown
): ProposedDecisions | undefined {
  if (!meta || typeof meta !== "object" || Array.isArray(meta))
    return undefined;
  const m = meta as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(m, PROPOSED_DECISIONS_META_KEY))
    return undefined;
  const raw = m[PROPOSED_DECISIONS_META_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > PROPOSED_DECISIONS_MAX) return undefined;
  const decisions: Record<string, CellFrameProposedDecision> = {};
  for (const [id, value] of entries) {
    if (
      !id ||
      id.length > PROPOSED_DECISION_ID_MAX ||
      !(CELL_FRAME_PROPOSED_DECISIONS as readonly unknown[]).includes(value)
    )
      return undefined;
    decisions[id] = value as CellFrameProposedDecision;
  }
  const unplaced: string[] = [];
  const rawUnplaced = m[PROPOSED_UNPLACED_META_KEY];
  if (rawUnplaced !== undefined) {
    if (
      !Array.isArray(rawUnplaced) ||
      rawUnplaced.length > PROPOSED_DECISIONS_MAX
    )
      return undefined;
    for (const id of rawUnplaced) {
      if (typeof id !== "string" || !id || id.length > PROPOSED_DECISION_ID_MAX)
        return undefined;
      unplaced.push(id);
    }
  }
  return { decisions, unplaced };
}

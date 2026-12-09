/**
 * "Use it for…", PURE (design f1979d03 §3, slice 1): the ONE sheet that
 * places a cell on a kind's part, opened from either end.
 *
 *   • From a cell (`from: "cell"`): the cell and its part are known; the
 *     person picks the kind.
 *   • From a kind's look (`from: "kind"`): the kind is known; the person
 *     picks the part, then the cell.
 *
 * Then who sees it (just me, a space, the whole pod: nothing chosen for
 * them), then the confirm step: what it replaces, who keeps a nearer
 * choice, and ONE button. The write is the look's one write
 * (`useLookWrite`, `profiles.setProfileRendererOverride`), never a second
 * path. Only the parts the look write and the look read both carry are
 * offered: a kind's card and its detail (`LOOK_PARTS`); its list and its
 * dashboard are written by the same door but `profiles.kindLooks` does not
 * read them, so what they would replace cannot be said yet.
 */
import {
  CHOSEN_BY_ORDER,
  isDefaultPart,
  pickableCells,
  type CellMetaLike,
  type ChosenBy,
  type KindLookRow,
  type LookPart,
  type LookScope,
  type PartLook,
} from "./kind-looks-model";
import type { LookWrite, LookWriteState } from "./use-look-write";

/** Where the sheet was opened from: what is already known. */
export type UseItForEntry =
  | { from: "cell"; cellKey: string; cellName: string; part: LookPart }
  | { from: "kind"; kind: KindLookRow; part?: LookPart | null };

/** The person's answers so far. Nothing is chosen for them. */
export interface UseItForAnswers {
  kindSlug: string | null;
  part: LookPart | null;
  cellKey: string | null;
  who: LookScope | null;
  spaceId: string | null;
}

export function initialAnswers(
  entry: UseItForEntry,
  /** The space chosen for them when it is the only valid one. */
  onlySpace: string | null = null
): UseItForAnswers {
  return entry.from === "cell"
    ? {
        kindSlug: null,
        part: entry.part,
        cellKey: entry.cellKey,
        who: null,
        spaceId: onlySpace,
      }
    : {
        kindSlug: entry.kind.slug,
        part: entry.part ?? null,
        cellKey: null,
        who: null,
        spaceId: onlySpace,
      };
}

/** The step the sheet shows: one at a time, a step not reached not drawn. */
export type UseItForStep = "where" | "who" | "confirm";

export function stepOf(a: UseItForAnswers): UseItForStep {
  if (!a.kindSlug || !a.part || !a.cellKey) return "where";
  if (!a.who || (a.who === "workspace" && !a.spaceId)) return "who";
  return "confirm";
}

/**
 * What a place shows now, before anything is chosen for whom: `adds` when
 * Synap's default draws it (nothing is displaced), `replaces` with the look
 * there now and who chose it, `same` when this cell already draws it (it is
 * in Used in, not offered), `unknown` while it is read or when it could not
 * be read (never guessed as `adds`).
 */
export type PlaceMark =
  | { kind: "adds" }
  | { kind: "replaces"; look: PartLook }
  | { kind: "same" }
  | { kind: "unknown"; failed: boolean };

export function placeMark(
  look: KindLookRow["look"],
  part: LookPart,
  cellKey: string | null
): PlaceMark {
  if (look === null) return { kind: "unknown", failed: false };
  if (look === "failed") return { kind: "unknown", failed: true };
  const now = look[part];
  if (cellKey !== null && now.cellKey === cellKey && !isDefaultPart(now)) {
    return { kind: "same" };
  }
  return isDefaultPart(now)
    ? { kind: "adds" }
    : { kind: "replaces", look: now };
}

/** The rung a write lands on, as "who chose it" says it. */
export const RUNG_OF: Record<LookScope, ChosenBy> = {
  user: "you",
  workspace: "space",
  pod: "pod",
};

/**
 * What the write does to the look a person sees now, once who sees it is
 * chosen (nearest wins: you › space › pod):
 *   • `adds`: Synap's default drew it; nothing is replaced;
 *   • `replaces`: the new choice is as near as, or nearer than, the one that
 *     answers now: that one is struck through;
 *   • `keeps`: the one that answers now is NEARER (e.g. their own choice
 *     under a pod-wide one): it keeps drawing for them.
 */
export type ScopeOutcome =
  | { kind: "adds" }
  | { kind: "replaces"; look: PartLook }
  | { kind: "keeps"; look: PartLook };

export function scopeOutcome(now: PartLook, scope: LookScope): ScopeOutcome {
  if (isDefaultPart(now) || now.chosenBy === null || now.chosenBy === "builtIn")
    return { kind: "adds" };
  const mine = CHOSEN_BY_ORDER.indexOf(RUNG_OF[scope]);
  const theirs = CHOSEN_BY_ORDER.indexOf(now.chosenBy);
  return mine <= theirs
    ? { kind: "replaces", look: now }
    : { kind: "keeps", look: now };
}

/** The profile slugs a cell's declared reads name (`params.profileSlug`). */
export function readSlugsOf(reads: unknown): string[] {
  if (!Array.isArray(reads)) return [];
  const out: string[] = [];
  for (const entry of reads) {
    const slug =
      entry && typeof entry === "object"
        ? (entry as { params?: { profileSlug?: unknown } }).params?.profileSlug
        : undefined;
    if (typeof slug === "string" && slug && slug !== "*" && !out.includes(slug))
      out.push(slug);
  }
  return out;
}

export interface KindChoice {
  row: KindLookRow;
  mark: PlaceMark;
  /** A change of this kind's look already waits for review. */
  pending: boolean;
  /** That request, when the pod named it: the row opens it. */
  pendingProposalId: string | null;
  /** The cell reads this kind: it is listed first. */
  reads: boolean;
}

/** How many places step 1 lists before "Show all". */
export const PLACES_SHOWN = 8;

/**
 * The kinds a cell may be used for (step 1, from a cell): every kind whose
 * part this cell does not already draw, the kinds it reads first, then by
 * name; the search narrows by name or slug.
 */
export function kindChoices(input: {
  rows: readonly KindLookRow[];
  part: LookPart;
  cellKey: string;
  readSlugs: readonly string[];
  needle: string;
  states: ReadonlyMap<string, LookWriteState>;
}): KindChoice[] {
  const needle = input.needle.trim().toLowerCase();
  const out: KindChoice[] = [];
  for (const row of input.rows) {
    const mark = placeMark(row.look, input.part, input.cellKey);
    if (mark.kind === "same") continue;
    if (
      needle &&
      !row.name.toLowerCase().includes(needle) &&
      !row.slug.includes(needle)
    )
      continue;
    const state = input.states.get(row.slug);
    out.push({
      row,
      mark,
      pending: state?.kind === "proposed",
      pendingProposalId: state?.kind === "proposed" ? state.proposalId : null,
      reads: input.readSlugs.includes(row.slug),
    });
  }
  // A stable sort: the rows arrive sorted by name.
  return out.sort((a, b) => Number(b.reads) - Number(a.reads));
}

/**
 * The cells a kind's part may be drawn by (step 1, from a kind): those made
 * for the part, except the one drawing it now; the search narrows by name.
 */
export function cellChoices(input: {
  cells: readonly CellMetaLike[];
  part: LookPart;
  now: PartLook | null;
  needle: string;
}): CellMetaLike[] {
  const needle = input.needle.trim().toLowerCase();
  return pickableCells(input.cells, input.part).filter(
    (c) =>
      c.typeKey !== input.now?.cellKey &&
      (!needle || c.name.toLowerCase().includes(needle))
  );
}

export interface SpaceLike {
  id: string;
  name: string;
}

/**
 * The spaces "A space" may name: the viewer's own (the write is sent in one
 * they are a member of); a kind that lives in one space can only be shown
 * there, so that space alone (and none when the viewer is not in it).
 */
export function spaceChoices(
  kindWorkspaceId: string | null,
  mySpaces: readonly SpaceLike[]
): SpaceLike[] {
  return kindWorkspaceId
    ? mySpaces.filter((s) => s.id === kindWorkspaceId)
    : [...mySpaces];
}

/** The one write the confirm button sends, or null while an answer is missing. */
export function writeOf(
  a: UseItForAnswers,
  kind: Pick<KindLookRow, "slug" | "name" | "workspaceId"> | null
): LookWrite | null {
  if (stepOf(a) !== "confirm" || !kind || kind.slug !== a.kindSlug) return null;
  return {
    kind: { slug: kind.slug, name: kind.name, workspaceId: kind.workspaceId },
    part: a.part!,
    cellKey: a.cellKey!,
    scope: a.who!,
    spaceId: a.who === "workspace" ? a.spaceId : null,
  };
}

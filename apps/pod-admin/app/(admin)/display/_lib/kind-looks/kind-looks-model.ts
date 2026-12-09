/**
 * Display › How kinds look — PURE: the page's reads in, rows out.
 *
 *   • `profiles.list` — every kind the viewer can see (one row per slug).
 *   • `profiles.kindLooks` — per page of kinds, the card and detail renderer
 *     and WHERE that choice comes from, through the pod's one resolution
 *     (`user` › `workspace` › `pod` › `profile` › `default`).
 *   • `widgetDefinitions.listMeta` — a cell's name, and the slot it is made
 *     for (`contentKind`): the picker offers only the cells made for the part
 *     it changes.
 *
 * "Who chose it" reads the source as a person would: You (`user`), the space
 * (`workspace`), the pod (`pod`, and `profile`: the kind's own default lives
 * in the pod-wide store, so `scope: "pod"` is what resets it), or nobody
 * (`default`: the built-in look, nothing to reset).
 */

import { humanizeToken } from "@synap-core/types/vocabulary";

/** The two parts of a kind's look this page changes. */
export const LOOK_PARTS = ["card", "detail"] as const;
export type LookPart = (typeof LOOK_PARTS)[number];

/** The pod's content kind for each part (`setProfileRendererOverride`). */
export const PART_CONTENT_KIND = {
  card: "entity-card",
  detail: "entity-detail",
} as const satisfies Record<LookPart, string>;

/** The pod's sources (`ProfileRendererSource`). */
export type LookSource = "user" | "workspace" | "pod" | "profile" | "default";

/** Who chose a look, as the page says it; `builtIn` = nobody chose. */
export type ChosenBy = "you" | "space" | "pod" | "builtIn";

export const CHOSEN_BY_ORDER: readonly ChosenBy[] = [
  "you",
  "space",
  "pod",
  "builtIn",
];

/**
 * The "Chosen by" filter's values: who chose a look of its own. Synap's
 * default is not a value: its kinds are one line under the list, not items.
 */
export const LOOK_FILTER_CHOOSERS: readonly ChosenBy[] = CHOSEN_BY_ORDER.filter(
  (c) => c !== "builtIn"
);

export function chosenByOf(source: LookSource | null): ChosenBy | null {
  switch (source) {
    case "user":
      return "you";
    case "workspace":
      return "space";
    case "pod":
    case "profile":
      return "pod";
    case "default":
      return "builtIn";
    default:
      // A source this page does not know: say nothing rather than guess.
      return null;
  }
}

/** Where a binding is written (`RENDERER_SCOPES`). */
export type LookScope = "user" | "workspace" | "pod";

/**
 * The scope a RESET must clear: the one that ANSWERED, never the one a
 * control happens to show (a reset at the wrong scope reports success and
 * changes nothing). `default` has nothing to clear: no reset is offered.
 */
export function resetScopeOf(source: LookSource | null): LookScope | null {
  switch (source) {
    case "user":
      return "user";
    case "workspace":
      return "workspace";
    case "pod":
    case "profile":
      return "pod";
    default:
      return null;
  }
}

/**
 * Whether a part's look can be reset from here: only a choice the pod can
 * clear. A look chosen for the whole pod (`pod`, or the kind's own
 * `profile` default) has no "cleared" state: the server refuses it
 * ("Pod-scoped profile renderer defaults cannot be cleared",
 * `services/profiles/set-profile-renderer.ts`), so no Reset is offered for
 * it (side-effects review FX-9); it is changed to another cell instead.
 */
export function canResetFrom(source: LookSource | null): boolean {
  const scope = resetScopeOf(source);
  return scope === "user" || scope === "workspace";
}

export interface RendererRefLike {
  kind?: string;
  cellKey?: string;
  viewId?: string;
}

export interface CellMetaLike {
  typeKey: string;
  name: string;
  contentKind?: string | null;
  isActive?: boolean;
}

/**
 * The name a look reads as. A cell: its registered name, else its key made
 * readable. Nothing chosen: the built-in look ("Built-in card"). Any other
 * renderer (a view, a declarative spec, an app): its kind made readable.
 */
export function lookName(
  ref: RendererRefLike | null,
  source: LookSource | null,
  part: LookPart,
  cellNames: ReadonlyMap<string, string>,
  words: { builtInCard: string; builtInPage: string }
): string {
  if (source === "default" || !ref) {
    return part === "card" ? words.builtInCard : words.builtInPage;
  }
  if (ref.kind === "cell" && ref.cellKey) {
    return cellNames.get(ref.cellKey) ?? humanizeToken(ref.cellKey);
  }
  return humanizeToken(ref.kind ?? "renderer");
}

export interface ProfileLike {
  id: string;
  slug: string;
  displayName: string;
  workspaceId: string | null;
  profileKind?: string | null;
}

/** One kind's answer from `profiles.kindLooks`. */
export type KindLookAnswer =
  | {
      profileSlug: string;
      status: "ok";
      card: { ref: unknown; source: string };
      detail: { ref: unknown; source: string };
    }
  | { profileSlug: string; status: "failed" };

export interface PartLook {
  name: string;
  source: LookSource | null;
  chosenBy: ChosenBy | null;
  cellKey: string | null;
}

export interface KindLookRow {
  slug: string;
  name: string;
  /** The kind's own space (null = pod-wide kind). */
  workspaceId: string | null;
  /** null while its page is loading; "failed" when its page failed. */
  look: { card: PartLook; detail: PartLook } | null | "failed";
  /** Who chose it: the nearest part's chooser (card or detail). */
  chosenBy: ChosenBy | null;
}

const SOURCES: readonly LookSource[] = [
  "user",
  "workspace",
  "pod",
  "profile",
  "default",
];
function asSource(v: unknown): LookSource | null {
  return SOURCES.includes(v as LookSource) ? (v as LookSource) : null;
}
function asRef(v: unknown): RendererRefLike | null {
  return v && typeof v === "object" ? (v as RendererRefLike) : null;
}

/** The nearer of two choosers (you › space › pod › built-in). */
function nearer(a: ChosenBy | null, b: ChosenBy | null): ChosenBy | null {
  if (a === null) return b;
  if (b === null) return a;
  return CHOSEN_BY_ORDER.indexOf(a) <= CHOSEN_BY_ORDER.indexOf(b) ? a : b;
}

/** One part of a kind's answer from `profiles.kindLooks`, as the page reads it. */
export function partLookOf(
  answer: { ref: unknown; source: string },
  which: LookPart,
  cellNames: ReadonlyMap<string, string>,
  words: { builtInCard: string; builtInPage: string }
): PartLook {
  const source = asSource(answer.source);
  const ref = asRef(answer.ref);
  return {
    name: lookName(ref, source, which, cellNames, words),
    source,
    chosenBy: chosenByOf(source),
    cellKey: ref?.kind === "cell" ? (ref.cellKey ?? null) : null,
  };
}

/**
 * One row per kind (a role is not a kind and has no look; twins on one slug
 * are one row, since a look is bound by slug), sorted by name.
 */
export function kindLookRows(
  profiles: readonly ProfileLike[],
  answers: ReadonlyMap<string, KindLookAnswer | "failed">,
  cellNames: ReadonlyMap<string, string>,
  words: { builtInCard: string; builtInPage: string }
): KindLookRow[] {
  const bySlug = new Map<string, ProfileLike>();
  for (const p of profiles) {
    if (p.profileKind === "role") continue;
    if (!bySlug.has(p.slug)) bySlug.set(p.slug, p);
  }
  const part = (answer: { ref: unknown; source: string }, which: LookPart) =>
    partLookOf(answer, which, cellNames, words);
  return [...bySlug.values()]
    .map((p): KindLookRow => {
      const answer = answers.get(p.slug);
      const look =
        answer === undefined
          ? null
          : answer === "failed" || answer.status === "failed"
            ? ("failed" as const)
            : {
                card: part(answer.card, "card"),
                detail: part(answer.detail, "detail"),
              };
      return {
        slug: p.slug,
        name: p.displayName || humanizeToken(p.slug),
        workspaceId: p.workspaceId,
        look,
        chosenBy:
          look && look !== "failed"
            ? nearer(look.card.chosenBy, look.detail.chosenBy)
            : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether Synap's default draws this part: nobody chose a renderer for it
 * (`default`), or the pod answered a source this page does not know (said
 * as the default rather than guessed as a choice).
 */
export function isDefaultPart(part: Pick<PartLook, "source">): boolean {
  return part.source === "default" || part.source === null;
}

/**
 * Whether a kind has a look of its OWN: someone (you, a space, the pod)
 * chose a cell for its card or its detail. A kind nobody chose for is drawn
 * by Synap's default look everywhere (founder, 7 Dec 2026: a default look
 * shows nothing, so it is not listed as an item of its own).
 */
export function hasChosenLook(row: Pick<KindLookRow, "look" | "chosenBy">) {
  return (
    row.look !== null &&
    row.look !== "failed" &&
    row.chosenBy !== null &&
    row.chosenBy !== "builtIn"
  );
}

/**
 * The Looks list, split (founder, 7 Dec 2026): `listed` are the items (a
 * chosen look, and a look that could not be read: it is never folded into
 * the default), `defaults` the kinds Synap's default draws (one quiet line),
 * `pending` the kinds whose look is still being read. Order is kept.
 */
export function splitLooks<R extends Pick<KindLookRow, "look" | "chosenBy">>(
  rows: readonly R[]
): { listed: R[]; defaults: R[]; pending: R[] } {
  const listed: R[] = [];
  const defaults: R[] = [];
  const pending: R[] = [];
  for (const row of rows) {
    if (row.look === null) pending.push(row);
    else if (row.look === "failed" || hasChosenLook(row)) listed.push(row);
    else defaults.push(row);
  }
  return { listed, defaults, pending };
}

/**
 * Each kind's answer from its page of `profiles.kindLooks`, PURE: a page
 * that failed fails its kinds; a kind its page answered without is failed
 * too (never "reading" forever); a page still in flight leaves its kinds
 * unanswered (loading).
 */
export function lookAnswersOf(
  pages: readonly (readonly string[])[],
  results: readonly (
    { isError?: boolean; data?: { looks?: unknown } } | undefined
  )[]
): Map<string, KindLookAnswer | "failed"> {
  const out = new Map<string, KindLookAnswer | "failed">();
  pages.forEach((page, i) => {
    const res = results[i];
    if (res?.isError) {
      for (const slug of page) out.set(slug, "failed");
      return;
    }
    if (!res?.data) return;
    const looks = Array.isArray(res.data.looks)
      ? (res.data.looks as KindLookAnswer[])
      : [];
    for (const look of looks) out.set(look.profileSlug, look);
    for (const slug of page) if (!out.has(slug)) out.set(slug, "failed");
  });
  return out;
}

/** The slugs `kindLooks` resolves, in pages of `size` (the door's maximum). */
export function slugPages(slugs: readonly string[], size = 50): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < slugs.length; i += size) {
    out.push(slugs.slice(i, i + size));
  }
  return out;
}

/** The cells a part may be drawn by: those made for it, by name. */
export function pickableCells(
  cells: readonly CellMetaLike[],
  part: LookPart
): CellMetaLike[] {
  const want = PART_CONTENT_KIND[part];
  return cells
    .filter((c) => c.isActive !== false && c.contentKind === want)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The space a write is SENT in (`workspaceProcedure` needs one the viewer is
 * a member of). A space-scoped write goes in that space; otherwise the kind's
 * own space when the viewer is in it, else the viewer's first space. null =
 * the viewer is in no space: the write cannot be sent.
 */
export function writeSpaceFor(input: {
  scope: LookScope;
  lens: string | null;
  kindWorkspaceId: string | null;
  mySpaceIds: readonly string[];
}): string | null {
  if (input.scope === "workspace") return input.lens;
  if (input.lens && input.mySpaceIds.includes(input.lens)) return input.lens;
  if (input.kindWorkspaceId && input.mySpaceIds.includes(input.kindWorkspaceId))
    return input.kindWorkspaceId;
  return input.mySpaceIds[0] ?? null;
}

/** What a change came back as: applied now, or sent for review. */
export function lookWriteOutcome(res: {
  status?: string;
  proposalId?: string | null;
}): { kind: "applied" } | { kind: "proposed"; proposalId: string | null } {
  return res.status === "proposed"
    ? { kind: "proposed", proposalId: res.proposalId ?? null }
    : { kind: "applied" };
}

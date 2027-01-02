/**
 * The review's marks — pure, so each is tested apart from the markup.
 *
 *   `reasonMark` — WHY the write waits, as ONE mark, and only when the reason
 *                  is particular to this change: its short label ("Possible
 *                  duplicate"), its sentence behind it (on press), toned by
 *                  the ladder's ONE table (`GOVERNANCE_REASON_RULE_REACH`).
 *                  "Asks by default" / "Always asks a person" are gone: a
 *                  pending proposal already waits on the person.
 *   `undoMark`   — what approving cannot take back, read through the ONE
 *                  shared risk rule (`needsYouRisk`): an undoable change
 *                  draws NOTHING (founder, 2026-10-23: "Can be undone … we
 *                  will not need to showcase that"); `revertable: false` AND
 *                  an unmeasured one are marked (founder default D6, 16 Nov
 *                  2026: nobody checked, so nobody can promise an undo).
 *   `changeBadge` — the header's corner mark: what approving does to the
 *                  object whose glyph it sits on (adds, edits, removes,
 *                  archives, merges, moves, runs), warning-toned when the
 *                  pod's destructive floor names the verb (founder, 29 Nov
 *                  2026: the object's icon carries the kind, the badge the
 *                  change, so neither is written twice).
 *   `aboutObject` / `madeRows` — the objects the request names: what it is
 *                  about until it applies (`proposalObjectsOf`), then each
 *                  object the pod's landed read names, with its next step.
 *
 * The change itself is `proposal-record-model.ts`.
 */

import {
  LANDED_ROLE_VERB,
  isProposalApplied,
  proposalObjectsOf,
  type ProposalLandedRole,
  type ProposalLandedRow,
  type ProposalObject,
} from "@synap-core/types/proposals/landed";
import type { ObjectNext, UnitTone } from "@synap-core/types/units";
import {
  resolveActionLabel,
  resolveObjectNoun,
  resolveRecordKind,
} from "@synap-core/types/vocabulary";
import { nextStepOf, type NextStep } from "../../_lib/object/next-step-model";
import { objectReadsWide } from "../../_lib/object/object-width";
import { governanceReasonMark } from "@synap-core/types/proposals";
import { GOVERNANCE_REASON_RULE_REACH } from "@synap-core/types/trust-ladder";
import { needsYouRisk } from "@synap-core/types/needs-you";
import { isDestructiveAction } from "@synap/governance-policy";
import { proposalPageT } from "./copy";
import { isApplied } from "@synap-core/types/proposals/readings";

/** The change a header badge draws: one glyph per shape of change. */
export type ChangeBadgeShape =
  "add" | "edit" | "remove" | "archive" | "merge" | "move" | "run";

/**
 * The verbs read as each SHAPE of change. A verb in none is an edit: the badge
 * never claims more than "this changes it". It only picks a glyph: the verb's
 * words are the title's (`resolveActionLabel`, through the title door).
 */
const BADGE_SHAPES: ReadonlyArray<[ChangeBadgeShape, readonly string[]]> = [
  ["add", ["create", "add", "define", "install", "attach", "import"]],
  ["remove", ["delete", "purge", "detach", "remove", "revoke"]],
  ["archive", ["archive", "retire"]],
  ["merge", ["merge"]],
  ["move", ["move", "transition"]],
  ["run", ["run", "execute", "send", "trigger"]],
];

export interface ChangeBadge {
  shape: ChangeBadgeShape;
  tone: ReviewTone;
}

/**
 * The header badge for a proposal's verb (`resolveProposalAction`). Its tone
 * is the pod's ONE destructive predicate (`isDestructiveAction`: delete,
 * archive, purge, merge, and compounds of them), never a second list; a verb
 * the floor does not name stays quiet.
 */
export function changeBadge(action: string): ChangeBadge {
  const tokens = action.toLowerCase().split(/[_.]/);
  const shape =
    BADGE_SHAPES.find(([, verbs]) =>
      tokens.some((t) => verbs.includes(t))
    )?.[0] ?? "edit";
  return {
    shape,
    tone: isDestructiveAction(action) ? "warning" : "textSecondary",
  };
}

/** One field of the pod's diff, read structurally. */
export interface ProposalChangeInput {
  path: string;
  label: string;
  operation: "create" | "update" | "delete" | "set";
  before?: unknown;
  after?: unknown;
  drift?: "unchanged" | "changed_since" | "unknown";
}

/** A mark's tone: the shared token (`UnitTone`), drawn by `app/_lib/tone.ts`. */
export type ReviewTone = UnitTone;

/** A state, said as a short label; its sentence is disclosed on press. */
export interface ReviewMark {
  tone: ReviewTone;
  label: string;
  sentence: string;
}

/**
 * The reason a person decides, as one mark — only when it says something
 * particular about THIS change. A reason that only restates "this waits for
 * you" (the default, a rule of yours that asks, a human gate) has no label at
 * its one home (`GOVERNANCE_REASON_SHORT_LABELS`), and no mark is drawn: a
 * pending proposal is already waiting on the person. A stored sentence with no
 * code cannot be told apart either way, so it draws nothing.
 *
 * Tone: a floor the ladder never lets a rule widen (or an ambiguous code,
 * failing closed) is a warning; anything else is quiet.
 */
export function reasonMark(
  code: string | null | undefined,
  targetType?: string | null,
  /** The pod's words for this request: used when they add to the sentence. */
  podSays?: string | null
): ReviewMark | null {
  const named = governanceReasonMark(code, { targetType });
  if (!named) return null;
  const reach = Object.hasOwn(GOVERNANCE_REASON_RULE_REACH, named.code)
    ? GOVERNANCE_REASON_RULE_REACH[
        named.code as keyof typeof GOVERNANCE_REASON_RULE_REACH
      ]
    : undefined;
  const tone: ReviewTone =
    reach === "rule" || reach === "below" ? "textSecondary" : "warning";
  const sentence = podSays?.startsWith(named.sentence)
    ? podSays
    : named.sentence;
  return { tone, label: named.label, sentence };
}

/**
 * The one consequence worth a mark: approving cannot be undone. `revertable`
 * is the pod's answer for this proposal (`revertableForRow`); the rule is the
 * shared `needsYouRisk` (D6): `true` draws nothing, `false` AND unknown are
 * marked, because an unmeasured undo is not one anybody can promise.
 */
export function undoMark(
  revertable: boolean | null | undefined
): ReviewMark | null {
  const risk = needsYouRisk({ kind: "proposal", revertable });
  if (!risk) return null;
  const t = proposalPageT();
  return {
    tone: risk.tone,
    label: risk.label,
    // Unmeasured is said as unmeasured: nobody checked (S12).
    sentence: revertable === false ? t("undo.cannot") : t("undo.unknown"),
  };
}

/**
 * Whether the review reads at a document's width. First, as wide as the
 * object it creates or changes: the proposal's subject, or a record it draws,
 * is of a kind whose own page reads wide (`objectReadsWide`, the rule the
 * object page reads too), so a proposed document opens at its document's
 * width (founder, 2026-11-03). Then, what it draws: a document's change, or
 * a tool argument or record field that is prose, code or a text diff (each
 * one's `wide`, set by its own model). A review of short values (a status
 * move, an app asking for a key, a few names) stays at the receiver's
 * default width. The page reads this as `READS_WIDE_ATTR`.
 */
export function reviewReadsWide(drawn: {
  /** The kind the proposal is about (`proposalSubjectKind`). */
  subjectKind: string | null;
  documentChanges: boolean;
  toolArguments: readonly { wide: boolean }[];
  records: readonly {
    kind: string | null;
    fields: readonly { wide: boolean }[];
  }[];
}): boolean {
  return (
    objectReadsWide(drawn.subjectKind) ||
    drawn.records.some((r) => objectReadsWide(r.kind)) ||
    drawn.documentChanges ||
    drawn.toolArguments.some((a) => a.wide) ||
    drawn.records.some((r) => r.fields.some((f) => f.wide))
  );
}

/**
 * What the request is ABOUT until it applies (a pending update's object, a
 * merge's survivor, a facet's entity): one door, at every status. Once
 * applied, what it names comes only from the pod's landed read (`madeRows`),
 * never from its target.
 */
export function aboutObject(row: ProposalLandedRow): ProposalObject | null {
  if (isProposalApplied(row)) return null;
  return proposalObjectsOf(row).find((o) => o.role === null) ?? null;
}

/** One object a proposal landed, as the read row carries it (`landed`). */
export interface LandedInput {
  id: string;
  kind: string;
  name: string | null;
  role: ProposalLandedRole;
  profileSlug?: string;
  next?: ObjectNext | null;
}

export interface MadeRow {
  /** What it is: an entity's profile slug, else its object kind. */
  kind: string;
  /** The route kind it opens under. */
  openKind: string;
  id: string;
  title: string;
  /** What approving did to it, in the past mood ("Created"). */
  done: string;
  step: NextStep | null;
}

/** The "Made" rows: each landed object, the ones that need the person first. */
export function madeRows(
  landed: readonly LandedInput[] | undefined
): MadeRow[] {
  const rows = (landed ?? []).map((o) => ({
    kind: o.profileSlug || o.kind,
    openKind: o.kind,
    id: o.id,
    title:
      o.name?.trim() ||
      (o.profileSlug
        ? resolveRecordKind(o.profileSlug)
        : resolveObjectNoun(o.kind)),
    done: resolveActionLabel(LANDED_ROLE_VERB[o.role], "past"),
    step: nextStepOf(o, o.next, "row"),
  }));
  const first = (r: MadeRow) => (r.step?.measured ? 0 : 1);
  return [...rows].sort((a, b) => first(a) - first(b));
}

/**
 * The one landed row that only repeats the object the header already names
 * (founder, 29 Nov 2026: "What it made" listed "lab/dev-flow-lab#7 … ·
 * Updated · Open" under a title naming it). Returned when what the proposal
 * landed is exactly its own subject and that row asks nothing of the person
 * (no step to take, no measured state): the outcome then carries its one door, and no
 * "What it made" section is drawn. Anything else (another object, several,
 * a next step to turn on) keeps the section. Null otherwise.
 */
export function landedOnlySubject(
  landed: readonly LandedInput[] | undefined,
  subjectId: string | null | undefined
): MadeRow | null {
  if (!subjectId) return null;
  const rows = madeRows(landed);
  if (rows.length !== 1) return null;
  const only = rows[0]!;
  if (only.id !== subjectId) return null;
  // Its row says something the outcome would not: a step to take, or a
  // state the pod measured. An unmeasured mark ("Not checked") says nothing.
  if (only.step?.act || only.step?.measured) return null;
  return only;
}

/**
 * The entity an approved request landed on, drawn live in its place (founder,
 * 1 Dec 2026: "after we validate, this page should transform into the entity
 * itself"): the ONE object the pod's landed read names, when it is an entity
 * (a create, an update, a status move). Only from the landed read, never from
 * the target: a removal lands nothing, so nothing is drawn. Null while it has
 * not applied, or when it landed several objects or another kind (they stay
 * "What it made" rows).
 */
export function landedEntityOf(
  status: string,
  landed: readonly LandedInput[] | undefined
): { id: string; profileSlug: string | null; name: string | null } | null {
  if (!isApplied(status)) return null;
  if (landed?.length !== 1) return null;
  const only = landed[0]!;
  if (only.kind !== "entity") return null;
  return {
    id: only.id,
    profileSlug: only.profileSlug?.trim() || null,
    name: only.name?.trim() || null,
  };
}

/** The stored payload's capture-graph operations, when it is a graph. */
export function isGraphPayload(payload: unknown): boolean {
  return (
    !!payload &&
    typeof payload === "object" &&
    Array.isArray((payload as { operations?: unknown }).operations)
  );
}

/**
 * OUTCOMES and INPUTS of a session — ONE read-time projection over today's
 * storage, so every surface (pod read doors, browser room, Relay) shows the
 * same two lists.
 *
 * A session stores what it must yield in three places that never knew about
 * each other: `focus_sessions.expected_outputs` (declared slots), `criteria`
 * (graded facts, verdicts in `session_evaluations`), and what it PRODUCED
 * (`artifacts` rows + `produced` links, joined by the pod's
 * `listSessionOutputs`). This module re-reads them as:
 *
 *   OUTCOME — a thing the work must yield. A deliverable slot (the agent's, or
 *     a person's own real deliverable) or a criterion (an outcome whose thing
 *     is a FACT). Each carries a stable `key`, how it is checked (`verify`),
 *     its state mark (`resolveUnitState`, never a sentence) and the produced
 *     items that are its `evidence`.
 *   INPUT — what the work needs FROM THE PERSON: a playbook param slot, a
 *     criterion's grade, a slot the agent handed over on a blocker
 *     (`owner: 'human'` + `blockedReason`/`ask`) and an asked-and-answered
 *     question. An input POINTS AT the outcome it blocks (`blocksOutcomeKey`)
 *     — it is never a second outcome.
 *   UNATTACHED — produced items that serve no outcome.
 *
 * NO STORAGE MOVES. Inputs stay physically in `expected_outputs`, because every
 * "needs you" count (the pod's `owedSlotWhere` SQL, partial index 0250, the
 * notifications, Relay's tray, the browser's signals) reads human-owned slots
 * out of that one array. Splitting it at READ time keeps all of them true.
 *
 * ── THE RULES, EACH WITH A FIXTURE ROW THAT RULES OUT ITS RIVAL ────────────
 *  1. A param slot (`PARAM_SLOT_KIND`) is an input ONLY — it asks for a value,
 *     it yields nothing.
 *  2. A criterion's grade slot (`CRITERION_SLOT_KIND`) is an input ONLY,
 *     pointing at its criterion's outcome through `criterionKey` (never by
 *     matching its prose label back).
 *  3. Every other slot is an outcome — including one the person owns. A
 *     person's own deliverable (no blocker, no ask) is an outcome checked by
 *     `human`, and NOT an input: it is something the work yields, not something
 *     the agent is waiting on.
 *  4. A slot handed to the person on a blocker (or with an ask) is BOTH: the
 *     outcome stays on the list (the work still owes it) and an input points
 *     at it. Rival "blocked ⇒ input instead" would make "50 qualified leads"
 *     vanish from the outcome list the moment the agent asks a question.
 *  5. RETIRED is never met, never owed: the outcome shows done-stopped, and no
 *     input is raised for a retired human slot.
 *  6. `claimedDone` is not met — it reads `needs_review` until a door stamps
 *     `done` (the agent grading its own homework is not a verdict). Since A3
 *     the agent brings EVIDENCE and a door decides: approval, attestation, or
 *     the pod's evidence verdict (a claim + a produced object attributed to
 *     the slot, or its `ref`). `metBy` names which one — a `done` with no
 *     lineage is `unverified` (stamped by the pre-A3 agent mark).
 *  6b. A confirm / choose the person ANSWERED, whose decision the pod filed,
 *     is MET by that answer (`isDecidedByAnswer`, founder 2 Nov 2026: "an
 *     answer that filed its decision IS the proof"): `metBy: "answer"`, owned
 *     and checked by the person, the decision its evidence. Read-time, through
 *     the same floor the close gate reads, so the two cannot disagree.
 *  7. A criterion's state is its CURRENT verdict (`latestEvaluationPerCriterion`
 *     — a human row beats any later non-human row). A criterion that names a
 *     slot by `outputKey` CHECKS that slot ({@link criteriaByOutput}, the one
 *     pairing): the slot and its criteria are ONE outcome, listed under it
 *     (`criteria`). With a REQUIRED criterion, the outcome is met only when
 *     every required one passes, delivered or not (D4 a: both must pass, as
 *     `computeSessionVerdict` reads them); with none required, delivery or
 *     every criterion passing meets it. Sharing a key pairs nothing: a
 *     criterion with no `outputKey`, or one naming no slot, is its own
 *     outcome.
 *  8. Evidence joins by KEY first, then by the normalised label; a produced
 *     item that names no outcome is UNATTACHED. (Known edge: two LEGACY slots
 *     sharing one label, neither keyed yet — label evidence lands on the
 *     first. The first write through any slot door keys them, A2.)
 *
 * KEYS. A slot's identity is its stored `key` (server-stamped since A2). A
 * slot stored before keys existed gets one DERIVED here by the SAME function
 * the pod stamps with ({@link deriveSlotKeys}): a slug of its label, suffixed
 * `-2`, `-3`… on collision, in array order. So the key a reader sees today is
 * the key the next write stamps.
 *
 * PURE and dependency-free, like `deliverable.ts`: shapes are structural so a
 * stored jsonb array, a wire payload and a fixture all fit.
 */

import { CRITERION_SLOT_KIND } from "../focus-sessions/criterion-slot.js";
import { PARAM_SLOT_KIND } from "../focus-sessions/param-slot.js";
import {
  latestEvaluationPerCriterion,
  type EvaluationRowLike,
  type EvaluationVerdict,
  type EvaluatorKind,
} from "../focus-sessions/verdict.js";
import { humanizeToken } from "../vocabulary/index.js";
import {
  deliverableOwedBy,
  deliverableUnitInput,
  isDecidedByAnswer,
  isDeliverableDelivered,
  isDeliverableOutstanding,
  isOpenKeptCheck,
  type DeliverableFacts,
} from "./deliverable.js";
import type {
  ThingBlockerBlocks,
  ThingBlockerClearedBy,
} from "./thing-blocker.js";
import {
  resolveUnitState,
  type UnitStateInput,
  type UnitStateView,
} from "./state.js";

// ─── Slot shape (structural; three template shapes accepted) ───────────────

/**
 * One stored slot, read leniently. Three shapes reach `expected_outputs`:
 * `{kind, label}` (every door that declares one), `{type, description}`
 * (CP pack templates, e.g. deep-research) and `{kind, profileSlug,
 * description}` (capability templates). A slot with no `label` is NOT
 * malformed — it is a template slot, and it still gets a name and a key.
 */
export interface SlotFacts extends DeliverableFacts {
  key?: string | null;
  kind?: string | null;
  label?: string | null;
  /** Template shape: `{type, description}`. */
  type?: string | null;
  description?: string | null;
  /** Template shape: `{kind, profileSlug, description}`. */
  profileSlug?: string | null;
  blockedReason?: string | null;
  why?: string | null;
  owedSince?: string | null;
  /** Present ⇒ the person has a typed way to answer (opaque here). */
  ask?: unknown;
  /** Present ⇒ the person answered (opaque here). */
  answer?: unknown;
  criterionKey?: string | null;
  paramName?: string | null;
  icon?: string | null;
  ref?: unknown;
  /** Receipts behind a `done` — which door earned it (see `OutcomeMetBy`). */
  satisfiedByProposalId?: string | null;
  attestedBy?: string | null;
  satisfiedByEvidence?: unknown;
  /**
   * The thing this slot holds up and the status it cannot reach yet, its
   * domain name and what clears it (plan e7f753db §9; `SlotBlocks`,
   * `SlotClearedBy` in `@synap/playbooks`). Read by `deriveThingBlocker`
   * through THE waiting-on collector, never by the outcome projection.
   */
  blocks?: ThingBlockerBlocks | null;
  blockerKey?: string | null;
  clearedBy?: ThingBlockerClearedBy | null;
}

function text(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asSlot(raw: unknown): SlotFacts | null {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as SlotFacts)
    : null;
}

/** The slot's kind across the three shapes; `"output"` when none is named. */
export function slotKindOf(slot: SlotFacts): string {
  return text(slot.kind) ?? text(slot.type) ?? "output";
}

/**
 * The slot's NAME across the three shapes: its `label`, else the template's
 * `description`, else its kind in words (`humanizeToken`). Never empty.
 */
export function slotLabelOf(slot: SlotFacts): string {
  return (
    text(slot.label) ??
    text(slot.description) ??
    humanizeToken(text(slot.profileSlug) ?? slotKindOf(slot))
  );
}

/**
 * Trim + casefold — the label comparison every pod slot door uses
 * (`normalizeExpectedLabel`). Restated here, not imported: the pod's copy
 * lives in `@synap/api`, which no client can resolve. Same two operations.
 */
export function normalizeSlotLabel(
  label: string | null | undefined
): string | undefined {
  if (typeof label !== "string") return undefined;
  const t = label.trim().toLowerCase();
  return t || undefined;
}

/** Longest derived key, before a collision suffix. */
export const SLOT_KEY_MAX_CHARS = 48;

/** A label as a key: ascii, lowercase, `-` separated, never empty. */
export function slotKeyBase(label: string): string {
  const slug = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLOT_KEY_MAX_CHARS)
    .replace(/-+$/g, "");
  return slug || "output";
}

/**
 * The key of every slot, by index — the STORED key when the slot carries a
 * usable one (first holder wins on a duplicate), else one derived from its
 * name, unique within the array. Deterministic in array order, so a reader and
 * the stamping write agree on a legacy slot's key. Non-object entries get
 * `null`.
 */
export function deriveSlotKeys(
  slots: readonly unknown[]
): Array<string | null> {
  const taken = new Set<string>();
  const stored: Array<string | undefined> = slots.map((raw) => {
    const key = text(asSlot(raw)?.key);
    if (!key || taken.has(key)) return undefined;
    taken.add(key);
    return key;
  });
  return slots.map((raw, i) => {
    const slot = asSlot(raw);
    if (!slot) return null;
    const own = stored[i];
    if (own) return own;
    const base = slotKeyBase(slotLabelOf(slot));
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
    taken.add(key);
    return key;
  });
}

/**
 * Every slot with its key STAMPED — the write-side twin of
 * {@link deriveSlotKeys}. Slots that already carry their key are returned as
 * the same object; a non-array is returned untouched (a reader of a corrupt
 * bag must not have it "repaired" into a different shape on write).
 */
export function stampSlotKeys<T>(slots: T): T {
  if (!Array.isArray(slots)) return slots;
  const keys = deriveSlotKeys(slots);
  let changed = false;
  const out = slots.map((raw, i) => {
    const key = keys[i];
    const slot = asSlot(raw);
    if (!slot || !key || slot.key === key) return raw;
    changed = true;
    return { ...slot, key };
  });
  return (changed ? out : slots) as T;
}

// ─── Criteria + produced items (structural) ────────────────────────────────

/** The fields of a `SessionCriterion` (already read by `readCriteria`). */
export interface OutcomeCriterionLike {
  key: string;
  statement: string;
  required?: boolean;
  check: {
    kind: EvaluatorKind;
    capability?: string;
    evidenceKey?: string;
    hint?: string;
    /** kind=capability: the verb's arguments (a measure: op, params, threshold, comparator). */
    params?: Record<string, unknown>;
  };
  stageKey?: string;
  /** The key of the slot this criterion checks (rule 7). */
  outputKey?: string;
}

/**
 * THE pairing of criteria with the outputs they check: each criterion's
 * `outputKey`, grouped by that key, in declared order. Every reader that asks
 * "is this slot checked by a criterion" reads this map (the projection, the
 * evidence closers, the close check, a capability's outcome parameter). A
 * key the session holds no slot for is still a key here; the projection pairs
 * only with slots it has.
 */
export function criteriaByOutput<C extends { outputKey?: string | null }>(
  criteria: readonly C[]
): Map<string, C[]> {
  const out = new Map<string, C[]>();
  for (const c of criteria) {
    const key = text(c.outputKey);
    if (!key) continue;
    out.set(key, [...(out.get(key) ?? []), c]);
  }
  return out;
}

/**
 * The keys of the slots a REQUIRED criterion checks: the slots the evidence
 * closers and the close check leave to their criteria. An optional criterion
 * never holds its slot.
 */
export function checkedOutputKeys(
  criteria: readonly { outputKey?: string | null; required?: boolean }[]
): Set<string> {
  return new Set(
    criteriaByOutput(criteria.filter((c) => c.required !== false)).keys()
  );
}

/**
 * The slots that are OUTCOMES (rule 3: not a param, not an escalated
 * criterion), with their index and key, in stored order. Non-object entries
 * are skipped. The one answer to "which slots can a criterion check".
 */
export function outcomeSlotKeys(
  raw: unknown
): Array<{ index: number; key: string }> {
  const slots = Array.isArray(raw) ? raw : [];
  const keys = deriveSlotKeys(slots);
  const out: Array<{ index: number; key: string }> = [];
  slots.forEach((entry, index) => {
    const slot = asSlot(entry);
    const key = keys[index];
    if (!slot || !key) return;
    const kind = slotKindOf(slot);
    if (kind === PARAM_SLOT_KIND || kind === CRITERION_SLOT_KIND) return;
    out.push({ index, key });
  });
  return out;
}

/**
 * INPUT normalisation at the criteria write doors (W4): a criterion that
 * shares its key with an outcome slot of the same session and names no output
 * gets `outputKey = key`, the rule migration 0433 applied to stored rows, for
 * what old-style callers still send (the deprecated `criteria` and
 * `expectedOutputs` under one key, proposals filed before the switch).
 * Readers stay `outputKey`-only. A criterion about the method names no
 * output and is left alone. Returns the same array when nothing changes.
 */
export function nameSharedKeyOutputs<C>(
  criteria: readonly C[],
  slots: unknown
): readonly C[] {
  const keys = new Set(outcomeSlotKeys(slots).map((s) => s.key));
  let changed = false;
  const out = criteria.map((entry) => {
    // A stored bag is read leniently: a malformed entry is left as it is.
    const c = asSlot(entry) as {
      key?: unknown;
      outputKey?: unknown;
      about?: unknown;
    } | null;
    const key = typeof c?.key === "string" ? c.key : undefined;
    if (!c || !key || text(c.outputKey) || c.about === "method") return entry;
    if (!keys.has(key)) return entry;
    changed = true;
    return { ...c, outputKey: key } as C;
  });
  return changed ? out : criteria;
}

/**
 * The keys of the criteria whose `outputKey` names no outcome slot of the
 * session: they check nothing until such a slot exists. Said back to the
 * caller, never refused (a stage's output arrives when its stage is entered).
 */
export function criteriaNamingNoOutput(
  criteria: readonly { key: string; outputKey?: string | null }[],
  slots: unknown
): string[] {
  const keys = new Set(outcomeSlotKeys(slots).map((s) => s.key));
  return criteria
    .filter((c) => {
      const named = text(c.outputKey);
      return !!named && !keys.has(named);
    })
    .map((c) => c.key);
}

/**
 * One produced item (`SessionOutput` from the pod's three-ledger join).
 * `expected` is the slot the join matched it to, if any — key and/or label.
 */
export interface ProducedItemLike {
  id: string;
  expected?: { key?: string | null; label?: string | null } | null;
}

// ─── The projection ────────────────────────────────────────────────────────

/** How an outcome gets checked — the trust ladder, cheapest first. */
export type OutcomeVerify = EvaluatorKind;

/**
 * WHICH door met an outcome: an approved proposal, the person's attestation,
 * the pod's evidence verdict, a criterion's `pass` verdict, the person's
 * answer to a confirm / choose whose decision the pod filed — or
 * `unverified`, a `done` with no receipt at all (the pre-A3 agent self-mark).
 */
export type OutcomeMetBy =
  "approval" | "attestation" | "evidence" | "verdict" | "answer" | "unverified";

function slotMetBy(slot: SlotFacts): OutcomeMetBy {
  if (text(slot.satisfiedByProposalId)) return "approval";
  if (text(slot.attestedBy)) return "attestation";
  if (slot.satisfiedByEvidence != null) return "evidence";
  if (isDecidedByAnswer(slot)) return "answer";
  return "unverified";
}

/** The CURRENT verdict behind a criterion outcome. */
export interface OutcomeVerdict {
  verdict: EvaluationVerdict;
  evaluatorKind: EvaluatorKind;
  at: string;
}

export interface SessionOutcome<P extends ProducedItemLike = ProducedItemLike> {
  /** Stable identity: the slot's key, or the criterion's key. */
  key: string;
  /** What it is, in words. */
  label: string;
  /** Slot kind (`report`, `document`, …), or `"fact"` for a criterion. */
  kind: string;
  /** Which store(s) declared it. */
  source: "slot" | "criterion" | "slot+criterion";
  /** Who yields it. */
  owner: "agent" | "human";
  verify: OutcomeVerify;
  /** Absent on the criterion = true; a declared slot unless `optional`. */
  required: boolean;
  /** Delivered (slot stamped done) or proven (current verdict `pass`). */
  met: boolean;
  /** Which door met it; `null` while not met. */
  metBy: OutcomeMetBy | null;
  /** Let go when its session was cancelled — neither met nor owed. */
  retired: boolean;
  /** THE mark (tone + glyph), from the one derivation. */
  state: UnitStateView;
  /** Criterion outcomes only: the current verdict, or null if never checked. */
  verdict: OutcomeVerdict | null;
  /** Produced items joined to it (key first, then label). */
  evidence: P[];
  stageKey?: string;
  /** The stored slot's label — what the label-matching slot doors address. */
  slotLabel?: string;
  /** Criterion check detail, when it names one. */
  capability?: string;
  evidenceKey?: string;
  /**
   * A slot's criteria: every criterion naming it by `outputKey` (rule 7), in
   * declared order. Absent on an outcome no criterion checks. `verify`,
   * `verdict`, `stageKey`, `capability` and `evidenceKey` above read the first
   * criterion (and the deciding verdict), as they did when one could.
   */
  criteria?: OutcomeCriterion[];
}

/** One criterion under the output it checks. */
export interface OutcomeCriterion {
  /** The criterion's key (its evaluations' `criterionKey`). */
  key: string;
  statement: string;
  verify: OutcomeVerify;
  required: boolean;
  /** Its current verdict is `pass`. */
  met: boolean;
  verdict: OutcomeVerdict | null;
  state: UnitStateView;
  stageKey?: string;
}

/** What an input asks the person for. */
export type SessionInputNeed =
  /** A playbook param value (`PARAM_SLOT_KIND`). */
  | "param"
  /** A pass/fail grade on a criterion (`CRITERION_SLOT_KIND`). */
  | "grade"
  /** A blocker class (`BLOCKED_REASONS`: decision, credential, …). */
  | (string & {});

export interface SessionInput {
  /** The slot's key. */
  key: string;
  label: string;
  need: SessionInputNeed;
  /** Still waiting on the person. */
  open: boolean;
  /** The person answered it (the agent has it now). */
  answered: boolean;
  state: UnitStateView;
  /** The outcome this blocks — null when it names none it can be traced to. */
  blocksOutcomeKey: string | null;
  blockedReason?: string;
  why?: string;
  owedSince?: string;
  /** Opaque: the typed ask, for the surface's ask renderer. */
  ask?: unknown;
  paramName?: string;
  criterionKey?: string;
  /** The stored slot's label — what the label-matching answer doors address. */
  slotLabel: string;
}

export interface SessionOutcomesView<
  P extends ProducedItemLike = ProducedItemLike,
> {
  outcomes: SessionOutcome<P>[];
  inputs: SessionInput[];
  /** Produced items that serve no outcome. */
  unattached: P[];
  /** Met / total over outcomes that were not retired. */
  counts: { met: number; total: number };
}

export interface OutcomeProjectionInput<
  P extends ProducedItemLike = ProducedItemLike,
> {
  /** `focus_sessions.expected_outputs`, raw. */
  expectedOutputs: unknown;
  /** `focus_sessions.criteria`, already read (`readCriteria`). */
  criteria?: readonly OutcomeCriterionLike[] | null;
  /** Every `session_evaluations` row of the session. */
  evaluations?: readonly EvaluationRowLike[] | null;
  /** The joined produced items (`listSessionOutputs().outputs`). */
  produced?: readonly P[] | null;
  /** The session is closed / cancelled / failed. Required: see deliverable.ts. */
  sessionTerminal: boolean;
}

function isoOf(v: Date | string): string {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
}

/**
 * Who yields the slot. A decision the person answered is THEIRS even though
 * the answer handed the slot back to the agent (the hand-back deletes
 * `owner`): the answer is what met it.
 */
function slotOwner(slot: SlotFacts): "agent" | "human" {
  return slot.owner === "human" || isDecidedByAnswer(slot) ? "human" : "agent";
}

function inputState(slot: SlotFacts): UnitStateInput {
  if (isOpenKeptCheck(slot)) return { unreadable: true };
  if (!isDeliverableOutstanding(slot)) return { terminal: true };
  if (deliverableOwedBy(slot) === "you") return { owedFromYou: 1 };
  if (slot.answer != null) return { terminal: true };
  return { running: true };
}

function criterionState(
  c: OutcomeCriterionLike,
  verdict: OutcomeVerdict | null,
  gradeOwed: boolean
): UnitStateInput {
  if (verdict?.verdict === "pass") return { terminal: true };
  if (verdict?.verdict === "fail") return { failed: true };
  if (gradeOwed || c.check.kind === "human") return { owedFromYou: 1 };
  // Ungraded (or graded "unmeasured"): "Not checked". Never `running` — no
  // signal here says an evaluation is in flight, and "working" on a check
  // tells the person the AI is checking when nobody is. Open or closed
  // session alike: an ungraded check is not checked.
  return { unreadable: true };
}

/** The one projection. See the header for the rules and their order. */
export function projectSessionOutcomes<P extends ProducedItemLike>(
  input: OutcomeProjectionInput<P>
): SessionOutcomesView<P> {
  const raw = Array.isArray(input.expectedOutputs) ? input.expectedOutputs : [];
  const keys = deriveSlotKeys(raw);
  const criteria = input.criteria ?? [];
  const criterionByKey = new Map(criteria.map((c) => [c.key, c]));
  const verdictByKey = new Map<string, OutcomeVerdict>();
  for (const row of latestEvaluationPerCriterion(input.evaluations ?? [])) {
    verdictByKey.set(row.criterionKey, {
      verdict: row.verdict,
      evaluatorKind: row.evaluatorKind,
      at: isoOf(row.createdAt),
    });
  }

  const outcomes: SessionOutcome<P>[] = [];
  const inputs: SessionInput[] = [];
  /** Criterion keys an OPEN grade input is waiting on. */
  const gradeOwed = new Set<string>();
  for (const entry of raw) {
    const slot = asSlot(entry);
    if (!slot || slotKindOf(slot) !== CRITERION_SLOT_KIND) continue;
    const criterionKey = text(slot.criterionKey);
    if (criterionKey && deliverableOwedBy(slot) === "you") {
      gradeOwed.add(criterionKey);
    }
  }
  // (7) Each slot's criteria; a criterion naming no slot stays its own outcome.
  const outcomeKeys = new Set(outcomeSlotKeys(raw).map((s) => s.key));
  const criteriaBySlot = new Map<string, OutcomeCriterionLike[]>();
  /** Criterion key → the slot key it checks. */
  const checkedSlotOf = new Map<string, string>();
  for (const [slotKey, list] of criteriaByOutput(criteria)) {
    if (!outcomeKeys.has(slotKey)) continue;
    criteriaBySlot.set(slotKey, list);
    for (const c of list) checkedSlotOf.set(c.key, slotKey);
  }
  const criterionView = (c: OutcomeCriterionLike): OutcomeCriterion => {
    const verdict = verdictByKey.get(c.key) ?? null;
    return {
      key: c.key,
      statement: c.statement,
      verify: c.check.kind,
      required: c.required !== false,
      met: verdict?.verdict === "pass",
      verdict,
      state: resolveUnitState(criterionState(c, verdict, gradeOwed.has(c.key))),
      ...(c.stageKey ? { stageKey: c.stageKey } : {}),
    };
  };

  raw.forEach((entry, i) => {
    const slot = asSlot(entry);
    const key = keys[i];
    if (!slot || !key) return;
    const kind = slotKindOf(slot);
    const label = slotLabelOf(slot);
    const slotLabel = typeof slot.label === "string" ? slot.label : label;
    const answered = slot.answer != null;
    const open = deliverableOwedBy(slot) === "you";
    const common = {
      key,
      label,
      open,
      answered,
      state: resolveUnitState(inputState(slot)),
      slotLabel,
      ...(text(slot.blockedReason)
        ? { blockedReason: text(slot.blockedReason)! }
        : {}),
      ...(text(slot.why) ? { why: text(slot.why)! } : {}),
      ...(text(slot.owedSince) ? { owedSince: text(slot.owedSince)! } : {}),
      ...(slot.ask != null ? { ask: slot.ask } : {}),
    };

    // (1) A param slot asks for a value; it yields nothing.
    if (kind === PARAM_SLOT_KIND) {
      inputs.push({
        ...common,
        need: "param",
        blocksOutcomeKey: null,
        ...(text(slot.paramName) ? { paramName: text(slot.paramName)! } : {}),
      });
      return;
    }
    // (2) A grade slot is its criterion's grade — never an outcome.
    if (kind === CRITERION_SLOT_KIND) {
      const criterionKey = text(slot.criterionKey);
      inputs.push({
        ...common,
        need: "grade",
        // The outcome its criterion is: the slot it checks, else its own.
        blocksOutcomeKey:
          criterionKey && criterionByKey.has(criterionKey)
            ? (checkedSlotOf.get(criterionKey) ?? criterionKey)
            : null,
        ...(criterionKey ? { criterionKey } : {}),
      });
      return;
    }

    // (3) Every other slot is an outcome; (7) its criteria fold into it.
    const checks = (criteriaBySlot.get(key) ?? []).map((c) => ({
      c,
      view: criterionView(c),
    }));
    const first = checks[0]?.c;
    const required = checks.filter((x) => x.view.required);
    // The criteria that decide: the required ones; with none required, all.
    const counted = required.length > 0 ? required : checks;
    const countedPass = counted.length > 0 && counted.every((x) => x.view.met);
    // The verdict that decides: a failing criterion, else (all passing) the
    // latest pass, else the first one still short of a pass.
    const deciding = countedPass
      ? [...counted].sort((a, b) =>
          (b.view.verdict?.at ?? "").localeCompare(a.view.verdict?.at ?? "")
        )[0]
      : (counted.find((x) => x.view.verdict?.verdict === "fail") ??
        counted.find((x) => !x.view.met));
    const verdict = deciding?.view.verdict ?? null;
    const retired = slot.retiredAt != null;
    const delivered = isDeliverableDelivered(slot);
    // A required criterion holds even a delivered slot (D4 a, the reading of
    // `computeSessionVerdict` and the close check); with none required,
    // delivery or every criterion passing meets it.
    const met =
      !retired &&
      (required.length > 0 ? countedPass : delivered || countedPass);
    // The criteria tell the state while they decide it: a verdict on them, or
    // a delivered slot still waiting on a required one. Otherwise the slot
    // answers by the deliverable rule.
    const byCriteria =
      !retired &&
      !!deciding &&
      !(delivered && met) &&
      (verdict !== null || (delivered && required.length > 0));
    const state = resolveUnitState(
      byCriteria
        ? criterionState(deciding!.c, verdict, gradeOwed.has(deciding!.c.key))
        : deliverableUnitInput(slot, {
            sessionTerminal: input.sessionTerminal,
            outputs: raw,
          })
    );
    outcomes.push({
      key,
      label,
      kind,
      source: first ? "slot+criterion" : "slot",
      owner: slotOwner(slot),
      verify: first
        ? first.check.kind
        : slotOwner(slot) === "human"
          ? "human"
          : "evidence",
      // An OPTIONAL slot holds no gate unless a required criterion checks it.
      required: slot.optional !== true || required.length > 0,
      met,
      metBy: !met
        ? null
        : required.length === 0 && delivered
          ? slotMetBy(slot)
          : "verdict",
      retired,
      state,
      verdict,
      evidence: [],
      slotLabel,
      ...(first?.stageKey ? { stageKey: first.stageKey } : {}),
      ...(first?.check.capability
        ? { capability: first.check.capability }
        : {}),
      ...(first?.check.evidenceKey
        ? { evidenceKey: first.check.evidenceKey }
        : {}),
      ...(first ? { criteria: checks.map((x) => x.view) } : {}),
    });

    // (4) Handed to the person on a blocker / with an ask, or asked and
    // answered: ALSO an input, pointing at the outcome it blocks (itself).
    if ((open && (text(slot.blockedReason) || slot.ask != null)) || answered) {
      inputs.push({
        ...common,
        need: text(slot.blockedReason) ?? "decision",
        blocksOutcomeKey: key,
      });
    }
  });

  // Criteria that check no slot, in declared order.
  for (const c of criteria) {
    if (checkedSlotOf.has(c.key)) continue;
    const verdict = verdictByKey.get(c.key) ?? null;
    outcomes.push({
      key: c.key,
      label: c.statement,
      kind: "fact",
      source: "criterion",
      owner: c.check.kind === "human" ? "human" : "agent",
      verify: c.check.kind,
      required: c.required !== false,
      met: verdict?.verdict === "pass",
      metBy: verdict?.verdict === "pass" ? "verdict" : null,
      retired: false,
      state: resolveUnitState(criterionState(c, verdict, gradeOwed.has(c.key))),
      verdict,
      evidence: [],
      ...(c.stageKey ? { stageKey: c.stageKey } : {}),
      ...(c.check.capability ? { capability: c.check.capability } : {}),
      ...(c.check.evidenceKey ? { evidenceKey: c.check.evidenceKey } : {}),
    });
  }

  // (8) Evidence: key first, then the normalised label (first slot wins, the
  // same tie-break every pod slot door uses).
  // First holder wins: a slot and an unpaired criterion may share a key, and
  // a produced item claims the slot.
  const outcomeByKey = new Map<string, SessionOutcome<P>>();
  for (const o of outcomes) {
    if (!outcomeByKey.has(o.key)) outcomeByKey.set(o.key, o);
  }
  const outcomeByLabel = new Map<string, SessionOutcome<P>>();
  for (const o of outcomes) {
    if (o.source === "criterion") continue;
    const n = normalizeSlotLabel(o.slotLabel);
    if (n && !outcomeByLabel.has(n)) outcomeByLabel.set(n, o);
  }
  const unattached: P[] = [];
  for (const item of input.produced ?? []) {
    const claimedKey = text(item.expected?.key);
    const target =
      (claimedKey ? outcomeByKey.get(claimedKey) : undefined) ??
      outcomeByLabel.get(normalizeSlotLabel(item.expected?.label) ?? "");
    if (target) target.evidence.push(item);
    else unattached.push(item);
  }

  let met = 0;
  let total = 0;
  for (const o of outcomes) {
    if (o.retired) continue;
    total += 1;
    if (o.met) met += 1;
  }
  return { outcomes, inputs, unattached, counts: { met, total } };
}

/** The outcome list alone. */
export function readOutcomes<P extends ProducedItemLike>(
  input: OutcomeProjectionInput<P>
): SessionOutcome<P>[] {
  return projectSessionOutcomes(input).outcomes;
}

/** The input list alone. */
export function readInputs(
  input: OutcomeProjectionInput<ProducedItemLike>
): SessionInput[] {
  return projectSessionOutcomes(input).inputs;
}

/**
 * The REQUIRED outcomes not met — the keys a stage's check gate holds on.
 * Retired outcomes are neither met nor owed (rule 5), so they never hold. An
 * outcome list with nothing required is met by construction (a session with
 * no outcomes passes on being closed).
 *
 * Over criterion-only outcomes this is exactly `computeSessionVerdict`'s
 * "every required criterion's current verdict is pass"; a slot a required
 * criterion checks is met by that rule too, delivered or not (rule 7).
 */
export function unmetRequiredOutcomes(
  outcomes: ReadonlyArray<
    Pick<SessionOutcome, "key" | "required" | "met" | "retired">
  >
): string[] {
  return outcomes
    .filter((o) => o.required && !o.retired && !o.met)
    .map((o) => o.key);
}

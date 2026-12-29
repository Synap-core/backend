/**
 * `outcomes[]` — the ONE external declaration of what a session must yield
 * (A4 of the outcome model). An ALIAS over today's storage, never a third
 * store: each outcome is written where the read-time projection
 * (`projectSessionOutcomes`, `@synap-core/types/units`) already reads it.
 *
 *   kind "fact"           → a CRITERION (`focus_sessions.criteria`) — an
 *                           outcome whose thing is a fact, checked by `verify`
 *                           (default `judge`).
 *   any other kind        → a deliverable SLOT (`expected_outputs`) under the
 *                           outcome's key. Checked by EVIDENCE by default (the
 *                           agent claims it, a produced object or its `ref`
 *                           proves it — `satisfyClaimsByEvidence`); by the
 *                           person when `owner: "human"`.
 *                           `outputKey` names the output it checks (work-model
 *                           W1: THE pairing of a criterion with an output),
 *                           the same field and alphabet as the criteria alias.
 *   + `verify` judge/capability/human, or evidence with an `evidenceKey`, on a
 *     deliverable → ALSO a criterion under the same key that NAMES the slot
 *     (`outputKey`). The projection folds a slot and the criteria naming it
 *     into ONE outcome (rule 7), and the evidence verdict then leaves the slot
 *     to that criterion's evaluator.
 *
 * `expectedOutputs` / `criteria` / `addOutput` / `completeOutput` stay as
 * DEPRECATED aliases over the same storage — every door keeps accepting them.
 * Inputs (what the work needs from the person) are not declared here: they are
 * derived — a param the playbook asks for, a slot handed over with
 * `owner: "human"` + `blockedReason`, a criterion the person grades.
 *
 * PURE except {@link resolveOutcomesUpdate}, which reads the stored row so an
 * update UPSERTS by key instead of replacing the lists wholesale.
 */

import { z } from "zod";
import { slotKeyBase } from "@synap-core/types/units";
import { deriveDecisionAsk } from "@synap-core/types/ask";
import { db, focusSessions, eq, and } from "@synap/database";
import {
  BLOCKED_REASONS,
  CRITERION_CHECK_KINDS,
  readCriteria,
  type CriterionCheckKind,
  type ExpectedOutput,
  type SessionCriterion,
} from "@synap/playbooks";
import { expectedOutputWireSchema } from "./update-session.js";
import {
  DECLARED_SLOT_KEY_RE,
  findSlotIndex,
  isRetiredSlot,
} from "./slot-keys.js";

/** The kind that makes an outcome a FACT (a criterion), not a deliverable. */
export const FACT_OUTCOME_KIND = "fact";

export const outcomeDeclarationSchema = z
  .object({
    key: z
      .string()
      .regex(DECLARED_SLOT_KEY_RE, "key must be a lowercase slug (a-z, 0-9, -)")
      .optional(),
    label: z.string().trim().min(1).max(500),
    kind: z.string().trim().min(1).max(80).optional(),
    icon: z.string().optional(),
    verify: z
      .object({
        kind: z.enum(
          CRITERION_CHECK_KINDS as readonly [
            CriterionCheckKind,
            ...CriterionCheckKind[],
          ]
        ),
        capability: z.string().min(1).max(200).optional(),
        evidenceKey: z.string().min(1).max(80).optional(),
        hint: z.string().max(1000).optional(),
        /**
         * kind=capability: the verb's arguments, carried onto the criterion's
         * `check.params` and validated there (`sessionCriterionSchema`).
         */
        params: z.record(z.string(), z.unknown()).optional(),
      })
      .optional(),
    /**
     * kind "fact" only: the key of the output this criterion checks — THE
     * pairing (`criteriaByOutput`, work-model W1/W4), stored on the criterion
     * as the criteria alias stores it (`sessionCriterionSchema.outputKey`, the
     * same alphabet). A deliverable's own criterion already names itself.
     */
    outputKey: z
      .string()
      .regex(DECLARED_SLOT_KEY_RE, {
        message:
          "outputKey must be an output key (a lowercase slug: a-z, 0-9, -)",
      })
      .optional(),
    required: z.boolean().optional(),
    owner: z.enum(["human", "agent"]).optional(),
    blockedReason: z.enum(BLOCKED_REASONS).optional(),
    why: z.string().max(500).optional(),
    // The same wire shapes the slot doors parse — one schema per field.
    unblocks: expectedOutputWireSchema.shape.unblocks,
    subjectKey: expectedOutputWireSchema.shape.subjectKey,
    ref: expectedOutputWireSchema.shape.ref,
    ask: expectedOutputWireSchema.shape.ask,
    // A question's `resolvesWhen` (A7), beside its `ask`: the current field
    // takes it as the deprecated `expectedOutputs` did (round 2). Vetted by
    // the update door like every slot list (`vetSlotListResolvesWhen`).
    resolvesWhen: expectedOutputWireSchema.shape.resolvesWhen,
    blocks: expectedOutputWireSchema.shape.blocks,
    blockerKey: expectedOutputWireSchema.shape.blockerKey,
    clearedBy: expectedOutputWireSchema.shape.clearedBy,
  })
  .strict()
  .superRefine((o, ctx) => {
    // A deliverable checked beyond its evidence gets a criterion naming
    // ITSELF; another output key there would pair it with something else.
    if (
      o.outputKey !== undefined &&
      (o.kind ?? "").toLowerCase() !== FACT_OUTCOME_KIND
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          'outputKey goes on a kind: "fact" outcome (the output a checked statement checks); a deliverable is checked as itself',
        path: ["outputKey"],
      });
    }
  });

export type OutcomeDeclaration = z.infer<typeof outcomeDeclarationSchema>;

export const outcomeDeclarationsSchema = z
  .array(outcomeDeclarationSchema)
  .max(40);

/** The key an outcome is stored under — its declared key, else its label's slug. */
export function outcomeKeyOf(o: OutcomeDeclaration): string {
  return o.key ?? slotKeyBase(o.label);
}

/**
 * Did the caller say how done is checked? Any outcome carrying a `verify` —
 * a deliverable checked by its evidence included — is the "outcome with
 * `verify`" that satisfies an agent's start (F11, `NO_CRITERIA`), whether or
 * not it also becomes a criterion ({@link needsCriterion}).
 */
export function declaresVerify(
  outcomes: readonly OutcomeDeclaration[] | undefined
): boolean {
  return (outcomes ?? []).some((o) => o.verify !== undefined);
}

/** Does a deliverable's `verify` name a check beyond its own evidence? */
function needsCriterion(o: OutcomeDeclaration): boolean {
  if (!o.verify) return false;
  return o.verify.kind !== "evidence" || !!o.verify.evidenceKey;
}

function criterionOf(
  o: OutcomeDeclaration,
  checks?: { outputKey: string }
): SessionCriterion {
  const verify = o.verify ?? { kind: "judge" as const };
  return {
    key: outcomeKeyOf(o),
    statement: o.label,
    ...(checks ? { outputKey: checks.outputKey } : {}),
    ...(o.required !== undefined ? { required: o.required } : {}),
    check: {
      kind: verify.kind,
      ...(verify.capability ? { capability: verify.capability } : {}),
      ...(verify.evidenceKey ? { evidenceKey: verify.evidenceKey } : {}),
      ...(verify.hint ? { hint: verify.hint } : {}),
      ...(verify.params ? { params: verify.params } : {}),
    },
  };
}

function slotOf(o: OutcomeDeclaration): ExpectedOutput {
  return {
    kind: o.kind ?? "output",
    label: o.label,
    key: outcomeKeyOf(o),
    ...(o.icon ? { icon: o.icon } : {}),
    ...(o.owner ? { owner: o.owner } : {}),
    ...(o.blockedReason ? { blockedReason: o.blockedReason } : {}),
    ...(o.why ? { why: o.why } : {}),
    ...(o.unblocks ? { unblocks: o.unblocks } : {}),
    ...(o.subjectKey ? { subjectKey: o.subjectKey } : {}),
    ...(o.ref ? { ref: o.ref } : {}),
    ...(o.ask ? { ask: o.ask } : {}),
    ...(o.resolvesWhen ? { resolvesWhen: o.resolvesWhen } : {}),
    ...(o.blocks ? { blocks: o.blocks } : {}),
    ...(o.blockerKey ? { blockerKey: o.blockerKey } : {}),
    ...(o.clearedBy ? { clearedBy: o.clearedBy } : {}),
  };
}

/**
 * A person-owed DECISION declared without an ask gets its derived `confirm`
 * (`deriveDecisionAsk`) stored on the slot, so the row itself says "answer
 * Yes / No" and is never attested bare. Applied to the slot as it will be
 * STORED (after an upsert's merge), so a stored ask is never overwritten.
 */
function withDecisionAsk(slot: ExpectedOutput): ExpectedOutput {
  const ask = deriveDecisionAsk(slot);
  return ask ? { ...slot, ask } : slot;
}

/** Fields a `kind: "fact"` outcome cannot keep: they belong to a slot. */
const SLOT_ONLY_FIELDS = [
  "owner",
  "blockedReason",
  "why",
  "unblocks",
  "ask",
  "resolvesWhen",
  "ref",
  "blocks",
  "blockerKey",
  "clearedBy",
] as const satisfies ReadonlyArray<keyof OutcomeDeclaration>;

/**
 * A `kind: "fact"` outcome is stored as a CRITERION (`criterionOf`), which has
 * no owner, ask or blocker: those fields are not kept. Said back to the
 * caller (the update door's `warnings[]`), never dropped in silence (ticket
 * c590b571). One sentence per outcome that sent any. Pure.
 */
export function factOutcomeWarnings(
  outcomes: readonly OutcomeDeclaration[] | undefined
): string[] {
  const warnings: string[] = [];
  for (const o of outcomes ?? []) {
    if ((o.kind ?? "").toLowerCase() !== FACT_OUTCOME_KIND) continue;
    const dropped = SLOT_ONLY_FIELDS.filter((f) => o[f] !== undefined);
    if (dropped.length === 0) continue;
    warnings.push(
      `"${o.label}": ${dropped.map((f) => `\`${f}\``).join(", ")} not kept — a kind: "fact" outcome is a checked statement, so it has no owner, ask or blocker. For the person to grade it, use verify: { kind: "human" }; to hand them something to do or answer, declare a deliverable (any other kind) with owner: "human" + blockedReason + ask.`
    );
  }
  return warnings;
}

/** Outcomes → the two stores they live in. Pure. */
export function splitOutcomes(outcomes: readonly OutcomeDeclaration[]): {
  expectedOutputs: ExpectedOutput[];
  criteria: SessionCriterion[];
} {
  const split = splitDeclared(outcomes);
  return {
    ...split,
    expectedOutputs: split.expectedOutputs.map(withDecisionAsk),
  };
}

/** {@link splitOutcomes} before the decision-ask default. */
function splitDeclared(outcomes: readonly OutcomeDeclaration[]): {
  expectedOutputs: ExpectedOutput[];
  criteria: SessionCriterion[];
} {
  const expectedOutputs: ExpectedOutput[] = [];
  const criteria: SessionCriterion[] = [];
  for (const o of outcomes) {
    if ((o.kind ?? "").toLowerCase() === FACT_OUTCOME_KIND) {
      criteria.push(
        criterionOf(o, o.outputKey ? { outputKey: o.outputKey } : undefined)
      );
      continue;
    }
    expectedOutputs.push(slotOf(o));
    if (needsCriterion(o)) {
      criteria.push(criterionOf(o, { outputKey: outcomeKeyOf(o) }));
    }
  }
  return { expectedOutputs, criteria };
}

/**
 * START: the outcomes APPENDED to whatever the caller also declared through
 * the deprecated fields (those first — they were said first). Pure.
 */
export function mergeOutcomesForStart(p: {
  outcomes: readonly OutcomeDeclaration[];
  expectedOutputs?: ExpectedOutput[];
  criteria?: SessionCriterion[];
}): { expectedOutputs?: ExpectedOutput[]; criteria?: SessionCriterion[] } {
  const split = splitOutcomes(p.outcomes);
  const expectedOutputs = [
    ...(p.expectedOutputs ?? []),
    ...split.expectedOutputs,
  ];
  const criteria = [...(p.criteria ?? []), ...split.criteria];
  return {
    ...(expectedOutputs.length > 0 ? { expectedOutputs } : {}),
    ...(criteria.length > 0 ? { criteria } : {}),
  };
}

/**
 * UPDATE: the outcomes UPSERTED by key onto the current lists. Pure.
 *
 * A deliverable matching a stored slot (by key, then label — `findSlotIndex`)
 * keeps the stored object and takes only what an outcome DECLARES (label,
 * kind, icon, owner, blocker, why, ref, ask): every receipt rides through
 * untouched, so the wholesale merge sees a round-trip, never a forgery. A
 * new one is appended. Criteria upsert by key the same way. Nothing the
 * outcomes do not name is removed — an upsert, not a replace.
 */
export function upsertOutcomes(
  current: { expectedOutputs: ExpectedOutput[]; criteria: SessionCriterion[] },
  outcomes: readonly OutcomeDeclaration[]
): { expectedOutputs: ExpectedOutput[]; criteria: SessionCriterion[] } {
  const split = splitDeclared(outcomes);
  const expectedOutputs = [...current.expectedOutputs];
  for (const slot of split.expectedOutputs) {
    // By key (a withdrawn slot included: a round-trip), else by label over
    // the slots still in play: an outcome under a NEW key is never folded into
    // a withdrawn slot of the same words, where it would stay withdrawn and
    // unfiled (finding 45163b76).
    const at = (() => {
      const byKey = findSlotIndex(expectedOutputs, { key: slot.key });
      return byKey !== -1
        ? byKey
        : findSlotIndex(
            expectedOutputs,
            { label: slot.label },
            (s) => !isRetiredSlot(s)
          );
    })();
    if (at === -1) {
      expectedOutputs.push(withDecisionAsk(slot));
      continue;
    }
    const { key: _declared, ...declared } = slot;
    expectedOutputs[at] = withDecisionAsk({
      ...expectedOutputs[at]!,
      ...declared,
    });
  }
  const criteria = [...current.criteria];
  for (const c of split.criteria) {
    const at = criteria.findIndex((x) => x.key === c.key);
    if (at === -1) criteria.push(c);
    else criteria[at] = { ...criteria[at]!, ...c };
  }
  return { expectedOutputs, criteria };
}

/**
 * The update patch an `outcomes` list stands for, against the STORED row
 * (owner-floored) — or the caller's own wholesale lists when the same call
 * sent them. `null` when the session is not the caller's.
 *
 * The read is unlocked; the write it feeds goes through the row-locked merge,
 * which carries every receipt and refuses a forged one — the same contract a
 * wholesale `expectedOutputs` patch already has.
 */
export async function resolveOutcomesUpdate(p: {
  sessionId: string;
  userId: string;
  outcomes: readonly OutcomeDeclaration[];
  expectedOutputs?: ExpectedOutput[];
  criteria?: SessionCriterion[];
}): Promise<{
  expectedOutputs: ExpectedOutput[];
  criteria: SessionCriterion[];
} | null> {
  const row = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, p.sessionId),
      eq(focusSessions.userId, p.userId)
    ),
    columns: { expectedOutputs: true, criteria: true },
  });
  if (!row) return null;
  const stored = Array.isArray(row.expectedOutputs)
    ? (row.expectedOutputs as ExpectedOutput[])
    : [];
  return upsertOutcomes(
    {
      expectedOutputs: p.expectedOutputs ?? stored,
      criteria: p.criteria ?? readCriteria(row.criteria),
    },
    p.outcomes
  );
}

/**
 * What became of each deliverable an `outcomes` call declared, said back when
 * it did NOT end as a live slot of this session. The door answers "updated"
 * for the write as a whole; without this a declared outcome that landed on a
 * WITHDRAWN slot (same key) or on a card already merged into another
 * session's reads as filed (finding 45163b76). One sentence per outcome:
 *  - not on the written list at all: not filed;
 *  - on a withdrawn slot: it stayed withdrawn (declare it under a new key);
 *  - on a slot merged BEFORE this call: the card it merged into.
 * A merge made by THIS call is said by `mergedIntoOpenAskMessage`. Facts (a
 * criterion, no slot) are not judged here. Pure.
 */
export function unfiledOutcomeWarnings(
  declared: readonly OutcomeDeclaration[] | undefined,
  written: readonly ExpectedOutput[],
  before: readonly ExpectedOutput[]
): string[] {
  const warnings: string[] = [];
  for (const o of declared ?? []) {
    if ((o.kind ?? "").toLowerCase() === FACT_OUTCOME_KIND) continue;
    const ref = { key: outcomeKeyOf(o), label: o.label };
    const at = findSlotIndex(written, ref);
    if (at === -1) {
      warnings.push(
        `"${o.label}": not filed — no slot of this session carries it after this call. Nothing was written for it.`
      );
      continue;
    }
    const slot = written[at]!;
    if (!isRetiredSlot(slot)) continue;
    if (slot.retiredReason === "merged") {
      const was = findSlotIndex(before, ref);
      if (was === -1 || before[was]!.retiredReason !== "merged") continue;
      const into = slot.mergedInto;
      warnings.push(
        `"${o.label}": not handed to the person again — it is merged into ${
          into ? `session ${into.sessionId}'s "${into.key}"` : "another card"
        }, which is their one card for it.`
      );
      continue;
    }
    warnings.push(
      `"${o.label}": not filed — key "${ref.key}" names a slot this session withdrew (${
        slot.retiredReason ?? "retired"
      }), and a withdrawn slot stays withdrawn. Declare it again under a NEW key and label.`
    );
  }
  return warnings;
}

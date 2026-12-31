/**
 * satisfyExpectedOutputs — the ONE door that stamps `status: "done"` onto a
 * focus session's `expectedOutputs`.
 *
 * WHY a door at all: `expectedOutputs[]` is untyped JSONB that, until now, the
 * AGENT marked done itself (`focusSessions.update`'s `completeOutput`, matched
 * by LABEL). An agent grading its own homework is not a signal — the session
 * then closed "clean" with warn-only noise and nobody could tell a delivered
 * deliverable from a claimed one.
 *
 * The honest signal is APPROVAL. A proposal carries `sessionId` (P1 attributes
 * both auto-approved and proposed agent writes to their session), so when such a
 * proposal is APPROVED and applied, a human (or an explicit governance rule) has
 * accepted the artefact. That — and only that — stamps `done`, together with
 * `satisfiedByProposalId` lineage so the stamp is falsifiable after the fact.
 *
 * The agent's own mark writes `claimedDone: true` instead (see
 * `update-session.ts`), which the session-completion warning reads to say
 * "claimed but not satisfied" rather than silently accepting the claim.
 *
 * Matching is by KIND, via the vocabulary's `normalizeObjectKind` — the SAME
 * targetType→object-kind normalization the render + governance layers use
 * (`@synap-core/types/vocabulary`). No second mapping table exists or should.
 * For an ENTITY change the kind is its PROFILE (`data.profileSlug`) when the
 * caller knows it — see `resolveChangeKind` — because `targetType` can only
 * ever say `entity` while slots are declared as `knowledge`, `task`, `person`.
 *
 * A proposal may additionally carry a SLOT CLAIM (`proposals.data.expectedLabel`,
 * written by `checkPermissionOrPropose` when the change's own name matches a
 * declared slot label exactly). It is the ONLY way an approval reaches a slot
 * (there is no first-of-kind guess any more — see `selectOutputToSatisfy`), and
 * it never outranks the kind itself: a claimed slot must still be of the kind
 * that was produced. It is a CLAIM about WHICH deliverable this is, never a
 * `done` stamp on its own: approval is still what stamps, and an unmatched
 * claim satisfies nothing.
 *
 * ── THE SECOND PATH: HUMAN ATTESTATION ──────────────────────────────────────
 * Everything above is about work an AGENT produced and a human accepted. A slot
 * the agent handed to the HUMAN (`owner: 'human'`, blockExpectedOutput) has no
 * artefact and no proposal — nobody can approve "I minted the Stripe key". Its
 * only honest close is the owner saying so, and `attestExpectedOutput` below is
 * that verb.
 *
 * It lives in THIS file, not a new one, because `status: "done"` has ONE write
 * door and that rule is pinned by a tripwire. A second stamper would be the
 * agent-grades-its-own-homework defect wearing a human's hat.
 *
 * ── THE THIRD PATH: EVIDENCE ────────────────────────────────────────────────
 * An agent's `completeOutput` is a CLAIM (`claimedDone`). When the claimed
 * slot also has evidence — a produced object the output join attributes to
 * it, or its declared `ref` — `satisfyClaimsByEvidence` (bottom of this file)
 * stamps `done` with `satisfiedByEvidence` lineage. Deterministic, no human
 * needed, and never for a person's slot or one a criterion checks.
 *
 * ── THE FOURTH PATH: A RECORDED MERGE ───────────────────────────────────────
 * A `dev.pr_merged` fact the pod recorded (into the default branch) closes the
 * slot that IS that pull request: `satisfyPullRequestByMerge` (bottom of this
 * file), plan d679e92c C11(a). It is the POD's act, run by the merge sweeper
 * outside the posting key's grant: the key that posts PR facts holds only
 * `event.create` (founder F1) and keeps it. What makes it safe: the fact is
 * checked against the slot's OWN `ref` (same repo, same number), the sweeper
 * calls it only for the session the PR body's `Pod session:` line names, and
 * it never closes a person's slot or one a criterion checks. It stamps the
 * same `satisfiedByEvidence: {kind:'ref'}` an agent's claim plus that ref
 * would have earned, and no `claimedDone`: nobody claimed it.
 *
 * Three floors make the attestation a different act from the approval path
 * rather than a bypass of it: only the slot's OWNER may attest, only on a slot whose `owner`
 * is `human`, and the stamp is `attestedBy`/`attestedAt` — never a fabricated
 * `satisfiedByProposalId`, which would make an attestation unfalsifiable by
 * dressing it as approval lineage.
 */

import {
  db,
  focusSessions,
  eq,
  and,
  oweSlotTransitions,
} from "@synap/database";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import { normalizeObjectKind } from "@synap-core/types/vocabulary";
import {
  askFingerprint,
  effectiveSlotAsk,
  isDeclinedValue,
  resolveAskResolution,
} from "@synap-core/types/ask";
import { CRITERION_SLOT_KIND } from "@synap-core/types/focus-sessions";
import {
  parsePullRequestRef,
  samePullRequest,
  type PullRequestRef,
} from "@synap-core/types";
import { checkedOutputKeys } from "@synap-core/types/units";
import {
  OUTPUT_REF_KINDS,
  readCriteria,
  type ExpectedOutput,
  type OutputRefKind,
  type SessionCriterion,
  type SlotAnswerValue,
} from "@synap/playbooks";
import type { TransitionCause } from "@synap-core/types/lifecycle";
import { normalizeExpectedLabel } from "./expected-label.js";
import { askRevised } from "./ask-version.js";
import {
  deriveSlotKeys,
  findClaimedSlotIndex,
  findSlotIndex,
  slotKeyAt,
} from "./slot-keys.js";
import { acceptDraftOnEngagement } from "./accept-on-engagement.js";
import { linkSatisfiedOutputsToSubject } from "./subject-edge.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_SLOT_ATTEST_ACTION,
} from "./lifecycle-events.js";

/** How long after close an approval still counts as satisfying this session. */
export const RECENTLY_CLOSED_MS = 24 * 60 * 60 * 1000;

export interface SatisfyExpectedOutputsParams {
  sessionId: string;
  /** The proposal's `targetType` (e.g. `entity`, `document`, `focus_session`). */
  targetType: string | null | undefined;
  /**
   * The PROFILE of the entity the change produced (`data.profileSlug`), when
   * the target is an entity. `targetType` alone can only ever say `entity`,
   * while a slot is declared in the vocabulary the agent thinks in — `task`,
   * `knowledge`, `person`. Absent ⇒ the generic `entity` kind, exactly as
   * before. See `resolveChangeKind`.
   */
  entityProfileSlug?: string | null;
  /** Lineage stamped onto every output this call satisfies. */
  proposalId: string;
  /**
   * The slot CLAIM carried by the proposal (`proposals.data.expectedLabel`).
   * Read with `readProposalExpectedLabel` at both approval call sites. Optional:
   * absent ⇒ today's kind-only behaviour, unchanged.
   */
  expectedLabel?: string | null;
  /**
   * The same claim by slot KEY (`proposals.data.expectedKey`, read with
   * `readProposalExpectedKey`). Tried BEFORE the label; a proposal filed
   * before keys existed carries only the label, which still resolves.
   */
  expectedKey?: string | null;
}

export interface SatisfyExpectedOutputsResult {
  /** Labels of the outputs newly stamped done (empty ⇒ nothing matched). */
  satisfied: string[];
}

/**
 * Stamp the ONE not-yet-done expected output this approval satisfies — the slot
 * the proposal CLAIMED by key or label, and nothing when it claimed none (see
 * `selectOutputToSatisfy`). One approval is evidence for exactly one deliverable.
 *
 * Best-effort by contract — the caller (proposal approval) must never fail
 * because a provenance stamp could not be written. Returns `satisfied: []` when
 * the session is gone, carries no outputs, or nothing matched.
 */
export async function satisfyExpectedOutputs(
  params: SatisfyExpectedOutputsParams
): Promise<SatisfyExpectedOutputsResult> {
  const {
    sessionId,
    targetType,
    proposalId,
    expectedLabel,
    expectedKey,
    entityProfileSlug,
  } = params;

  const result = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        expectedOutputs: focusSessions.expectedOutputs,
        status: focusSessions.status,
        closedAt: focusSessions.closedAt,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, sessionId))
      .for("update");
    if (!locked) return { satisfied: [] };

    // Open, or closed recently enough that this approval is plausibly the
    // review of work the session did. An approval landing days after the
    // session closed is not evidence about that session's deliverables.
    const closedAgeMs = locked.closedAt
      ? Date.now() - new Date(locked.closedAt).getTime()
      : 0;
    const inScope =
      locked.status !== "closed" || closedAgeMs <= RECENTLY_CLOSED_MS;
    if (!inScope) return { satisfied: [] };

    const current: ExpectedOutput[] = Array.isArray(locked?.expectedOutputs)
      ? (locked.expectedOutputs as ExpectedOutput[])
      : [];
    if (current.length === 0) return { satisfied: [] };

    const index = selectOutputToSatisfy(
      current,
      targetType,
      expectedLabel,
      entityProfileSlug,
      expectedKey
    );
    if (index === -1) return { satisfied: [] };

    const next = stampSatisfied(current, index, proposalId);

    await tx
      .update(focusSessions)
      .set({ expectedOutputs: next, updatedAt: new Date() })
      .where(eq(focusSessions.id, sessionId));
    await oweSlotTransitions(tx, {
      sessionId,
      before: current,
      after: next,
      actor: { kind: "system" },
      reason: "Its approved proposal delivered it.",
      proposalId,
    });

    return { satisfied: [current[index]!.label] };
  });
  // After commit: a slot declaring `relationToSubject` gets its output →
  // subject edge (subject-edge.ts — best-effort, never fails the satisfy).
  if (result.satisfied.length > 0) {
    await linkSatisfiedOutputsToSubject({ sessionId });
  }
  return result;
}

/**
 * Which output this approval satisfies, or `-1`. Pure, so the matching rule is
 * testable without a database (the transaction around it is not the logic).
 *
 * ONE rung (there were two until 2026-10-22):
 *
 *   1. SLOT CLAIM — the not-yet-done output whose KEY equals `expectedKey`
 *      (`slot-keys.ts`), else whose `label` equals `expectedLabel` exactly
 *      (trimmed, case-insensitive), AND whose declared kind normalizes to
 *      the same object kind as the change. The claim names WHICH deliverable the
 *      change is for — the only thing that may name a slot — but it does not
 *      outrank the kind itself. A label match on a slot of a DIFFERENT kind is
 *      not evidence that this change is that deliverable: an entity titled the
 *      same as a declared document slot would otherwise stamp the document done,
 *      and the session would report a deliverable nobody produced. On a kind
 *      mismatch the claim is dropped and nothing is stamped.
 *
 * NO CLAIM ⇒ `-1`. The KIND GUESS that used to follow (the first not-yet-done
 * output of the change's kind) is GONE, and must not come back. Live defect,
 * 2026-10-22 (session 6fbc2b5c "CRM app: spec"): an agent created an input
 * brief with `synap_create_document` and no `expectedLabel`; its auto-approval
 * fell to the kind guess and stamped the session's FIRST document slot ("spec")
 * `done` with that brief as lineage. The real spec, written later, then sat
 * "unattached", and the session told the founder the spec was produced. An
 * approval says a person accepted an ARTEFACT; it says nothing about WHICH
 * deliverable the artefact is. Only an explicit naming does: the create door's
 * `expectedLabel` / key, a title equal to the slot label, a delegation
 * (`resolveSessionSlotClaim`), or the agent's own `completeOutput` claim, which
 * the evidence path (`satisfyClaimsByEvidence`) closes.
 *
 * A claim that matches nothing (unknown label, or a label whose slot is already
 * done) also stamps nothing: the approved object stays a produced output of
 * the session, unattached, until something names its slot.
 */
export function selectOutputToSatisfy(
  outputs: ExpectedOutput[],
  targetType: string | null | undefined,
  expectedLabel?: string | null,
  entityProfileSlug?: string | null,
  expectedKey?: string | null
): number {
  const matchesKind = (o: ExpectedOutput): boolean =>
    slotMatchesChangeKind(o.kind, targetType, entityProfileSlug);

  // The claim names the slot by KEY first, then by label, then a label that is
  // a slot's key (`findClaimedSlotIndex`). NO CLAIM, NO STAMP: there is no kind
  // guess after it (see the docblock).
  if (!expectedKey?.trim() && !normalizeExpectedLabel(expectedLabel)) {
    return -1;
  }
  return findClaimedSlotIndex(
    outputs,
    { key: expectedKey, label: expectedLabel },
    (o) => o.status !== "done" && matchesKind(o)
  );
}

/**
 * Whether a slot of kind `slotKind` may be filled by a change of `targetType`
 * (+ the entity's profile). THE kind floor, shared by the claim the gate writes
 * (`resolveSessionSlotClaimIndex`, permission-check.ts) and the stamp the
 * approval makes (`selectOutputToSatisfy`), so the gate can never write a claim
 * the stamper then refuses, nor refuse one it would honour. They used to
 * differ: the gate compared the bare `targetType` (`entity`) to the slot, so a
 * knowledge entity could never CLAIM a `kind: "knowledge"` slot, and only the
 * kind guess (removed 2026-10-22) ever filled one.
 *
 * A slot declared as the bare `entity` takes ANY entity, profile or not — that
 * is what it asks for. The profile only ever ADDS reach.
 */
export function slotMatchesChangeKind(
  slotKind: string | null | undefined,
  targetType: string | null | undefined,
  entityProfileSlug?: string | null
): boolean {
  const slot = normalizeObjectKind(slotKind);
  if (slot === resolveChangeKind(targetType, entityProfileSlug)) return true;
  return normalizeObjectKind(targetType) === "entity" && slot === "entity";
}

/**
 * The object kind a CHANGE presents to the slot matcher.
 *
 * `targetType` is the row-level noun — `document`, `focus_session`, and for
 * every entity in the pod the single word `entity`. A declared slot, though, is
 * written in the vocabulary the agent and the profile registry share:
 * `kind: "knowledge"`, `kind: "task"`. So an entity change presents its PROFILE
 * when it has one, and the generic `entity` when it does not.
 *
 * This is the whole of the fix for the live defect where a `kind: "knowledge"`
 * slot could never be satisfied: three applied knowledge captures left it
 * pending, because `normalizeObjectKind("knowledge")` and
 * `normalizeObjectKind("entity")` are — correctly — different kinds.
 *
 * BOTH sides go through `normalizeObjectKind` (@synap-core/types/vocabulary),
 * the same door the render and governance layers use. There is deliberately no
 * alias table here: a profile slug IS an object kind in that vocabulary, so
 * teaching it a new profile is a row in `OBJECT_KIND_ALIASES`, never a second
 * map in this file.
 *
 * Pure, and exported so the rule is testable without a database.
 */
export function resolveChangeKind(
  targetType: string | null | undefined,
  entityProfileSlug?: string | null
): string {
  const kind = normalizeObjectKind(targetType);
  // The slug is read ONLY for an entity target: a document that happens to
  // carry a `profileSlug` in its payload is still a document.
  if (kind !== "entity") return kind;
  // `normalizeObjectKind(undefined)` is already `"entity"`, so an entity change
  // with no profile keeps exactly today's kind.
  return normalizeObjectKind(entityProfileSlug);
}

/**
 * Trim + casefold — the ONE comparison used on both sides of a label match.
 *
 * The implementation moved to the LEAF module `expected-label.ts` (see its
 * docblock) so the DB-free signal union can reuse the SAME rule; this file
 * stays the door every existing importer already names.
 */
export { normalizeExpectedLabel } from "./expected-label.js";

/**
 * Read the slot CLAIM off a proposal's stored `data`. The ONE reader, so the two
 * approval call sites cannot disagree about where the label lives.
 *
 * The claim sits at the TOP LEVEL of `proposals.data` — beside the
 * request-shaped envelope, never inside its nested `data`, which is the gate
 * payload the executors parse.
 */
export function readProposalExpectedLabel(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const value = (data as { expectedLabel?: unknown }).expectedLabel;
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * The PROFILE of the entity a stored proposal would produce — the ONE reader,
 * so the approval stamp cannot drift from where the executors look.
 *
 * NESTED FIRST, FLAT FALLBACK — the same posture as the `entity/create`
 * executor (`routers/proposals/executors/entity.ts`): the canonical envelope is
 * request-shaped (`proposals.data.data.profileSlug`); proposals pending before
 * that shape landed carry it flat. Reading only the flat key returns `undefined`
 * for every current proposal and leaves a `kind: "knowledge"` slot pending.
 *
 * Returns `undefined` when neither level names a profile (composite graphs have
 * no top-level slug; entity/update payloads carry none — the executor resolves
 * `targetEntity.profileId`). This reads the STORED envelope only: the gate
 * payload in `permission-check.ts` is already the inner object and is read
 * directly there.
 */
export function readProposalEntityProfileSlug(
  data: unknown
): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const outer = data as { profileSlug?: unknown; data?: unknown };
  const inner =
    outer.data && typeof outer.data === "object"
      ? (outer.data as { profileSlug?: unknown }).profileSlug
      : undefined;
  for (const value of [inner, outer.profileSlug]) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

/**
 * The stamp itself — status + lineage, every other output untouched. The ONLY
 * place in the codebase that may write `status: "done"` onto an expected output
 * (pinned by `expected-output-done-one-door.test.ts`).
 */
export function stampSatisfied(
  outputs: ExpectedOutput[],
  index: number,
  proposalId: string
): ExpectedOutput[] {
  return outputs.map((o, i) =>
    i === index
      ? { ...o, status: "done" as const, satisfiedByProposalId: proposalId }
      : o
  );
}

/**
 * ATTEST — the human owner of a blocked slot saying "I did this".
 *
 * The discharge verb for the other half of the board. Its counterpart is
 * "Not mine", which is `unblockExpectedOutput` (block-output.ts) and already
 * exists — there is deliberately no third verb, and above all no DISMISS: a row
 * may be closed or handed back, never merely hidden.
 *
 * OWNER-FLOORED like every other slot door: `focus_sessions` is owner-private
 * and carries no `VisibilityRule`, so the floor is an explicit `userId`
 * predicate and missing is indistinguishable from not-yours.
 *
 * THE 24h GUARD DOES NOT APPLY, and that is not an oversight. The window above
 * exists because an APPROVAL landing days after a session closed is not evidence
 * about that session's deliverables — the approver was reviewing an artefact,
 * not remembering the session. A human ticking a slot they personally owe IS
 * evidence about that slot whenever it arrives: "I minted the key" is true the
 * week after just as much as the hour after, and owed slots by their nature
 * accumulate on sessions that closed long ago. Gating attestation on the
 * proposal path's clock would make the oldest owed work — exactly the work most
 * in need of discharging — permanently undischargeable. The proposal path's
 * guard is untouched.
 */
export interface AttestExpectedOutputParams {
  sessionId: string;
  /** Owner floor AND the attesting identity — they are the same person. */
  userId: string;
  expectedLabel: string;
  /**
   * `true` ONLY from the grade door (`recordSessionEvaluation`, a human
   * verdict): the person's pass/fail IS the answer a criterion slot's
   * `choose` ask asked for, so discharging it is not "closing a question
   * unanswered". Honoured on a CRITERION slot only — any other slot with an
   * answer-shaped ask is still refused. Never set from a wire input.
   */
  criterionGraded?: boolean;
  /**
   * `askFingerprint(ask)` of the ask the person SAW (the lock-screen "I did
   * it"). Compared INSIDE the locked read, so an agent re-asking between the
   * check and the stamp cannot slip a different question under the attest.
   * Omit ⇒ unbound.
   */
  askFingerprint?: string;
  /** The version of the question the person saw (see `askRevised`). */
  askVersion?: number;
}

export type AttestExpectedOutputResult =
  | { status: "not_found" }
  | { status: "unknown_label" }
  | { status: "already_done" }
  /** The slot is not the human's to close — an agent still owes it. */
  | { status: "not_owed_by_you" }
  /**
   * The slot was RETIRED — its session was cancelled, so the obligation ended.
   * Nothing to discharge, and attesting one would mint a receipt saying a human
   * delivered work that was called off.
   */
  | { status: "retired" }
  /**
   * The slot's ask resolves through the ANSWER door (confirm / choose / form /
   * provide): the agent needs the person's input, not a "done". Attesting it
   * would close the slot with the question unanswered.
   */
  | { status: "answer_required" }
  /** `askFingerprint` given and the slot's ask is no longer that one. */
  | { status: "ask_changed" }
  /** The question was revised after the person saw it. */
  | { status: "ask_revised" }
  | {
      status: "attested";
      expectedLabel: string;
      kind: string;
      /** The slot as it stood BEFORE the stamp (delegatedTo, ask, …). */
      before: ExpectedOutput;
      attestedAt: string;
      /**
       * The criterion this deed MET ({@link criterionMetBy}), graded pass
       * after the commit; `null` when the slot stands for none.
       */
      criterionMet: string | null;
      /**
       * That grade, as the answer door reports it: present when
       * `criterionMet` is; `recorded` false ⇒ the stamp stands but the grade
       * did not land — said, never hidden.
       */
      graded?: { verdict: "pass"; recorded: boolean; resumed: boolean };
      session: {
        id: string;
        workspaceId: string | null;
        channelId: string | null;
        agentIds: string[];
      };
    };

export async function attestExpectedOutput(
  params: AttestExpectedOutputParams
): Promise<AttestExpectedOutputResult> {
  const { sessionId, userId, expectedLabel } = params;
  const wanted = normalizeExpectedLabel(expectedLabel);
  if (!wanted) return { status: "unknown_label" };

  let attestOwed: OwedEvent | undefined;
  const result = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        id: focusSessions.id,
        expectedOutputs: focusSessions.expectedOutputs,
        workspaceId: focusSessions.workspaceId,
        channelId: focusSessions.channelId,
        agentIds: focusSessions.agentIds,
        criteria: focusSessions.criteria,
      })
      .from(focusSessions)
      .where(
        and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
      )
      .for("update");
    if (!locked) return { status: "not_found" as const };

    const current: ExpectedOutput[] = Array.isArray(locked.expectedOutputs)
      ? (locked.expectedOutputs as ExpectedOutput[])
      : [];
    const chosen = selectSlotToAttest(current, expectedLabel, {
      criterionGraded: params.criterionGraded === true,
    });
    if ("refused" in chosen) return { status: chosen.refused };
    const { index } = chosen;
    const slot = current[index]!;
    if (askRevised(slot, params.askVersion)) {
      return { status: "ask_revised" as const };
    }
    if (
      params.askFingerprint !== undefined &&
      askFingerprint(slot.ask ?? null) !== params.askFingerprint
    ) {
      return { status: "ask_changed" as const };
    }

    const now = new Date();
    const next = stampAttested(current, index, userId, now);
    await tx
      .update(focusSessions)
      .set({ expectedOutputs: next, updatedAt: now })
      .where(eq(focusSessions.id, sessionId));
    await oweSlotTransitions(tx, {
      sessionId,
      before: current,
      after: next,
      actor: { kind: "human", userId },
      reason: "The person attested it.",
    });

    // The attestation's event is OWED in its transaction (durable-events
    // E2, FULL): it commits iff the attestation does, and its delivery after
    // commit writes the history row, then reaches every reactor.
    attestOwed = await oweEvent(tx, {
      subjectType: FOCUS_SESSION_SUBJECT_TYPE,
      action: FOCUS_SESSION_SLOT_ATTEST_ACTION,
      subjectId: locked.id,
      userId,
      workspaceId: locked.workspaceId ?? null,
      sessionId: locked.id,
      source: "api",
      data: slotAttestedEventData(locked.id, slot, userId, now.toISOString()),
      at: now,
      delivery: "full",
    });

    return {
      status: "attested" as const,
      expectedLabel: slot.label,
      kind: slot.kind,
      before: slot,
      attestedAt: now.toISOString(),
      criterionMet: criterionMetBy(
        current,
        index,
        readCriteria(locked.criteria)
      ),
      session: {
        id: locked.id,
        workspaceId: locked.workspaceId ?? null,
        channelId: locked.channelId ?? null,
        agentIds: Array.isArray(locked.agentIds) ? locked.agentIds : [],
      },
    };
  });

  if (result.status === "attested") {
    // The reactor hop — after commit, so a rule never fires on a rolled-back
    // attestation: the owed fact's delivery. Never throws; what fails stays
    // owed and the sweeper retries it.
    if (attestOwed) await dispatchOwed(attestOwed);
    // "I did this" on an undecided agent draft takes the draft on — the ONE
    // acceptance door, after commit, idempotent (accept-on-engagement.ts).
    await acceptDraftOnEngagement({ sessionId: result.session.id, userId });
    // The attested slot's declared output → subject edge, when its `ref`
    // names the entity (subject-edge.ts; best-effort).
    await linkSatisfiedOutputsToSubject({ sessionId: result.session.id });
    // The person DID what the criterion checks: their word is its grade,
    // through THE owner grade door (never throws: the stamp stands). Loaded
    // on use: the grade door imports this module (it discharges a criterion's
    // grade slot through `attestExpectedOutput`).
    if (result.criterionMet) {
      const { gradeCriterionAfterAct } =
        await import("./evaluations/evaluate.js");
      const { recorded, resumed } = await gradeCriterionAfterAct({
        sessionId: result.session.id,
        userId,
        criterionKey: result.criterionMet,
        verdict: "pass",
      });
      return { ...result, graded: { verdict: "pass", recorded, resumed } };
    }
  }
  return result;
}

/**
 * The criterion a PERSON's task stands for, when doing it IS meeting it (plan
 * aac47c4a, Q7.4): a human-owned slot whose ask is a deed — `act` ("I did
 * this") or `provide` (handed over) — checked by a criterion the PERSON
 * checks (`check.kind: "human"`, `outputKey` = the slot's key). That is how an
 * outcome declared `owner: "human"` with a `verify` is stored
 * (`outcome-declarations.ts`: one slot and one criterion naming it, folded
 * into one outcome by the projection). The first such criterion when several
 * check the slot.
 * `criterionKey` stays the grade slot's server stamp (`evaluations/record.ts`):
 * a criterion slot is graded by its own pass/fail answer, never
 * here. A confirm / choose / form is an answer, not a deed: `null`. A
 * machine-checked criterion (evidence / capability / judge) keeps its own
 * `verify`: the person saying "I did this" is not the measurement it
 * declared. A REFUSAL (`value.type === "declined"`) meets nothing: the
 * person said no to the deed, so the criterion is never graded pass on it.
 * Pure.
 */
export function criterionMetBy(
  outputs: readonly ExpectedOutput[],
  index: number,
  criteria: readonly Pick<SessionCriterion, "key" | "check" | "outputKey">[],
  /** The answer that would meet it; absent for an attest ("I did this"). */
  value?: SlotAnswerValue
): string | null {
  if (isDeclinedValue(value)) return null;
  const slot = outputs[index];
  if (!slot || slot.owner !== "human" || slot.kind === CRITERION_SLOT_KIND) {
    return null;
  }
  const mode = effectiveSlotAsk(slot)?.mode;
  if (mode !== "act" && mode !== "provide") return null;
  const key = slotKeyAt(outputs, index);
  if (!key) return null;
  return (
    criteria.find((c) => c.outputKey === key && c.check.kind === "human")
      ?.key ?? null
  );
}

function slotAttestedEventData(
  sessionId: string,
  slot: ExpectedOutput,
  attestedBy: string,
  attestedAt: string
): Record<string, unknown> {
  return {
    sessionId,
    expectedLabel: slot.label,
    kind: slot.kind,
    blockedReason: slot.blockedReason ?? null,
    askMode: slot.ask?.mode ?? null,
    attestedBy,
    attestedAt,
    // What the person's deed re-checks, as data (`SlotUnblocksTarget`), read
    // from the slot as it was: the attestation hands it on.
    ...(slot.unblocksTarget ? { unblocksTarget: slot.unblocksTarget } : {}),
    ...(slot.askedBy ? { askedBy: slot.askedBy } : {}),
  };
}

/**
 * WHICH slot an attestation may close, or WHY it may not. Pure, so all three
 * floors are testable without a database — the same split
 * `selectOutputToSatisfy` has from its own transaction.
 *
 * The floors, in the order a caller meets them:
 *   - the label must name a DECLARED slot (`unknown_label`);
 *   - the slot must not already be delivered (`already_done`) — re-stamping
 *     would overwrite approval lineage with an attestation and destroy the
 *     distinction between the two kinds of evidence;
 *   - the slot must be the HUMAN's (`not_owed_by_you`). This is the floor that
 *     matters: without it, "I did this" becomes a way for anyone holding a
 *     session to close work an agent still owes, with a receipt saying a human
 *     did it. Absent `owner` means AGENT (see `ExpectedOutput`), so the test is
 *     a positive `=== "human"` and an un-owned slot is correctly refused.
 *   - the slot must not be RETIRED (`retired`) — a cancelled session's slots are
 *     stamped, not deleted, so they stay readable and stay reachable BY LABEL
 *     long after the obligation ended.
 */
export function selectSlotToAttest(
  outputs: ExpectedOutput[],
  expectedLabel: string | null | undefined,
  opts: { criterionGraded?: boolean } = {}
):
  | { index: number }
  | {
      refused:
        | "unknown_label"
        | "already_done"
        | "not_owed_by_you"
        | "retired"
        | "answer_required";
    } {
  // KEY first, then the label (`findSlotIndex`) — `expectedLabel` may carry
  // either.
  if (!expectedLabel?.trim()) return { refused: "unknown_label" };
  const index = findSlotIndex(outputs, expectedLabel, (o) => !!o);
  if (index === -1) return { refused: "unknown_label" };
  const slot = outputs[index]!;
  if (slot.status === "done") return { refused: "already_done" };
  if (slot.owner !== "human") return { refused: "not_owed_by_you" };
  // A RETIRED slot is not owed and so is not dischargeable. The owed read
  // (`isOwedSlot`) already drops it on `retiredAt`, so it cannot reach a "needs
  // you" surface — but the attest door is reachable by label, and without this
  // it would stamp `attestedBy`/`attestedAt` onto a slot whose session was
  // CANCELLED. That is a receipt asserting a person delivered work that was
  // called off, and it is unfalsifiable afterwards: `retiredAt` and `attestedAt`
  // would both stand, with nothing to say which one is the truth.
  if (slot.retiredAt != null) return { refused: "retired" };
  // A slot whose ask wants INPUT (confirm / choose / form / provide) is
  // answered, never attested: "I did this" on "Which region?" would close the
  // slot with the agent's question unanswered. `act` and an absent ask (the
  // legacy verbs) attest as before — EXCEPT a decision: a person-owed
  // `decision` slot with no ask reads as a derived confirm
  // (`effectiveSlotAsk`), so it is answered Yes / No, never closed bare.
  // The ONE exception: a criterion slot discharged BY its grade — the
  // verdict is the answer its pass/fail ask wanted (see `criterionGraded`).
  const gradedCriterion =
    opts.criterionGraded === true && slot.kind === CRITERION_SLOT_KIND;
  if (
    resolveAskResolution(effectiveSlotAsk(slot)) === "answer" &&
    !gradedCriterion
  ) {
    return { refused: "answer_required" };
  }
  return { index };
}

/**
 * The attestation stamp — status + WHO said so and WHEN, every other slot
 * untouched. Pure.
 *
 * `owner` and `owedSince` are deliberately KEPT: they are the record of who owed
 * this and since when, which is the whole receipt. The slot leaves the owed read
 * on `status`, not by having its history erased.
 */
export function stampAttested(
  outputs: ExpectedOutput[],
  index: number,
  userId: string,
  now: Date = new Date()
): ExpectedOutput[] {
  return outputs.map((o, i) =>
    i === index
      ? {
          ...o,
          status: "done" as const,
          attestedBy: userId,
          attestedAt: now.toISOString(),
        }
      : o
  );
}

// ── THE THIRD PATH: EVIDENCE (A3, "done has one door") ─────────────────────

/** What an evidence verdict cites. See `ExpectedOutput.satisfiedByEvidence`. */
export interface SlotEvidence {
  kind: "output" | "ref";
  id: string;
}

/** The slot's own declared pointer, as evidence (`{kind,id}` or `{url}`). */
export function refEvidence(slot: ExpectedOutput): SlotEvidence | null {
  const ref = slot.ref;
  if (!ref) return null;
  if ("url" in ref) return { kind: "ref", id: ref.url };
  return { kind: "ref", id: `${ref.kind}:${ref.id}` };
}

/**
 * WHICH claims the evidence closes. Pure — every floor is testable without a
 * database, the `selectSlotToAttest` precedent.
 *
 * A slot is closed by evidence only when ALL hold:
 *   - the agent CLAIMED it (`claimedDone`) — evidence without a claim is a
 *     produced object, not a delivery; the agent still says when it is done;
 *   - it is not already done (any door) and not retired;
 *   - it is NOT the person's (`owner: 'human'`): a person's deliverable is
 *     checked by the person (attest / answer), never by what an agent made;
 *   - no REQUIRED criterion checks it (`outputKey`, `checkedOutputKeys`):
 *     such an outcome is checked by that criterion's evaluator (`judge` /
 *     `capability` / `human` — evaluate_session), and evidence alone would
 *     short-circuit the check it declared;
 *   - there IS evidence: a produced object the output join attributed to the
 *     slot (`evidenceByKey`, keyed by slot key), else the slot's own `ref`.
 */
export function selectClaimsWithEvidence(
  outputs: readonly ExpectedOutput[],
  evidenceByKey: ReadonlyMap<string, SlotEvidence>,
  checkedKeys: ReadonlySet<string>
): Array<{ index: number; evidence: SlotEvidence }> {
  const keys = deriveSlotKeys(outputs);
  const out: Array<{ index: number; evidence: SlotEvidence }> = [];
  outputs.forEach((slot, index) => {
    const key = keys[index];
    if (!slot || !key) return;
    if (slot.claimedDone !== true) return;
    if (slot.status === "done" || slot.retiredAt != null) return;
    if (slot.owner === "human") return;
    if (checkedKeys.has(key)) return;
    const evidence = evidenceByKey.get(key) ?? refEvidence(slot);
    if (evidence) out.push({ index, evidence });
  });
  return out;
}

/** A claimed slot WITH evidence that its required criteria still hold. */
export interface ClaimHeldByCriterion {
  key: string;
  label: string;
  /** The required criteria naming it (`outputKey`), in declared order. */
  criteria: Array<Pick<SessionCriterion, "key" | "statement" | "check">>;
}

/**
 * The claims {@link selectClaimsWithEvidence} leaves open ONLY because a
 * required criterion checks the slot: claimed, open, the agent's, evidence
 * in place. Their reply must name that criterion, never say the evidence is
 * missing (finding f301e997). Pure.
 */
export function selectClaimsHeldByCriterion(
  outputs: readonly ExpectedOutput[],
  evidenceByKey: ReadonlyMap<string, SlotEvidence>,
  criteria: readonly SessionCriterion[]
): ClaimHeldByCriterion[] {
  const keys = deriveSlotKeys(outputs);
  const out: ClaimHeldByCriterion[] = [];
  outputs.forEach((slot, index) => {
    const key = keys[index];
    if (!slot || !key) return;
    if (slot.claimedDone !== true) return;
    if (slot.status === "done" || slot.retiredAt != null) return;
    if (slot.owner === "human") return;
    if (!(evidenceByKey.get(key) ?? refEvidence(slot))) return;
    const holding = criteria.filter(
      (c) => c.required !== false && c.outputKey === key
    );
    if (holding.length === 0) return;
    out.push({
      key,
      label: slot.label,
      criteria: holding.map((c) => ({
        key: c.key,
        statement: c.statement,
        check: c.check,
      })),
    });
  });
  return out;
}

/**
 * The evidence stamp — status + the evidence it cites. Pure. Like
 * {@link stampSatisfied}, the `done` here always carries its lineage.
 */
export function stampEvidenced(
  outputs: ExpectedOutput[],
  picks: ReadonlyArray<{ index: number; evidence: SlotEvidence }>,
  now: Date = new Date()
): ExpectedOutput[] {
  const byIndex = new Map(picks.map((p) => [p.index, p.evidence]));
  return outputs.map((o, i) => {
    const evidence = byIndex.get(i);
    return evidence
      ? {
          ...o,
          status: "done" as const,
          satisfiedByEvidence: { ...evidence, at: now.toISOString() },
        }
      : o;
  });
}

export interface SatisfyClaimsByEvidenceResult {
  /** The slots this call closed (key + stored label). */
  satisfied: Array<{ key: string; label: string; evidence: SlotEvidence }>;
  /** The array as written, when anything was closed. */
  outputs?: ExpectedOutput[];
  /** Claims with evidence left open for their required criteria. */
  held?: ClaimHeldByCriterion[];
}

/**
 * THE EVIDENCE VERDICT — the agent brings evidence, the pod decides.
 *
 * Called after every write that can complete the picture: a claim
 * (`completeOutput`, update-session.ts), a slot patch that may add a `ref`,
 * and an artifact recorded against a slot (`record-session-artifact.ts`).
 * Idempotent: a slot already done is never re-stamped.
 *
 * The evidence is read through THE output join (`listOutputsForSessions`) —
 * the same attribution every surface shows under "what this produced" — so a
 * slot is never closed by an object the room would not show against it.
 * Owner-floored like every slot door. Best-effort for its callers: a failure
 * leaves the claim standing, which is the honest state.
 */
export async function satisfyClaimsByEvidence(params: {
  sessionId: string;
  userId: string;
  now?: Date;
}): Promise<SatisfyClaimsByEvidenceResult> {
  const { sessionId, userId } = params;
  const session = await db.query.focusSessions.findFirst({
    where: and(
      eq(focusSessions.id, sessionId),
      eq(focusSessions.userId, userId)
    ),
    columns: { id: true, expectedOutputs: true, criteria: true },
  });
  if (!session) return { satisfied: [] };
  const slots: ExpectedOutput[] = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  // Nothing claimed and still open ⇒ nothing to decide (and no join to run).
  if (!slots.some((s) => s?.claimedDone === true && s.status !== "done")) {
    return { satisfied: [] };
  }

  // The join runs only when a claimed slot has no `ref` to stand on — a
  // claim with its own pointer needs no ledger read. A FAILED join throws to
  // the caller (the claim then stands): it is never read as "no evidence".
  const keys = deriveSlotKeys(slots);
  const evidenceByKey = new Map<string, SlotEvidence>();
  const needsJoin = slots.some(
    (s) => s?.claimedDone === true && s.status !== "done" && !s.ref
  );
  const joined = needsJoin
    ? (
        await (
          await import("./session-outputs.js")
        ).listOutputsForSessions(
          db,
          [{ id: session.id, userId, expectedOutputs: slots }],
          [userId]
        )
      ).get(session.id)
    : undefined;
  for (const output of joined?.outputs ?? []) {
    if (!output.expected) continue;
    const index = findSlotIndex(slots, {
      key: output.expected.key ?? null,
      label: output.expected.label,
    });
    const key = index === -1 ? null : keys[index];
    if (key && !evidenceByKey.has(key)) {
      evidenceByKey.set(key, { kind: "output", id: output.id });
    }
  }
  const criteria = readCriteria(session.criteria);
  const checkedKeys = checkedOutputKeys(criteria);

  const now = params.now ?? new Date();
  return db
    .transaction(async (tx) => {
      const [locked] = await tx
        .select({ expectedOutputs: focusSessions.expectedOutputs })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
        )
        .for("update");
      const current: ExpectedOutput[] = Array.isArray(locked?.expectedOutputs)
        ? (locked.expectedOutputs as ExpectedOutput[])
        : [];
      // Re-selected on the LOCKED array: a slot reworded, retired or closed
      // since the read above is judged as it now stands. Evidence is by KEY,
      // so a reorder cannot move it onto another slot.
      const picks = selectClaimsWithEvidence(
        current,
        evidenceByKey,
        checkedKeys
      );
      const held = selectClaimsHeldByCriterion(
        current,
        evidenceByKey,
        criteria
      );
      if (picks.length === 0) {
        return { satisfied: [], ...(held.length > 0 ? { held } : {}) };
      }
      const next = stampEvidenced(current, picks, now);
      await tx
        .update(focusSessions)
        .set({ expectedOutputs: next, updatedAt: now })
        .where(eq(focusSessions.id, sessionId));
      await oweSlotTransitions(tx, {
        sessionId,
        before: current,
        after: next,
        actor: { kind: "system" },
        reason: "Its evidence delivered it.",
      });
      const currentKeys = deriveSlotKeys(current);
      return {
        satisfied: picks.map((p) => ({
          key: currentKeys[p.index]!,
          label: current[p.index]!.label,
          evidence: p.evidence,
        })),
        outputs: next,
        ...(held.length > 0 ? { held } : {}),
      };
    })
    .then(async (r) => {
      // After commit — the evidenced slots' declared output → subject edges.
      if (r.satisfied.length > 0) {
        await linkSatisfiedOutputsToSubject({ sessionId, now });
      }
      return r;
    });
}

// ── THE FOURTH PATH: A RECORDED MERGE (plan d679e92c C11(a)) ──────────────

/** The pull request a slot's own `ref.url` points at, or null. */
function slotPullRequest(slot: ExpectedOutput): PullRequestRef | null {
  const ref = slot.ref;
  if (!ref || !("url" in ref) || typeof ref.url !== "string") return null;
  return parsePullRequestRef(ref.url);
}

/**
 * WHICH slots a merge of `pr` closes. Pure. A slot is closed only when ALL
 * hold:
 *   - its key is `slotKey` (the one the sweeper resolved), when given;
 *   - it is not already done and not retired;
 *   - it is NOT the person's (`owner: 'human'`);
 *   - no REQUIRED criterion checks it (`outputKey`: its evaluator does);
 *   - its OWN `ref.url` is this pull request: same repo (any case), same
 *     number. A slot with no ref, a ref to another PR or another repo, or
 *     only a conventional key, is never closed here.
 * No claim is needed: the recorded merge is the fact, the ref is the check.
 */
export function selectMergedPullRequestSlots(
  outputs: readonly ExpectedOutput[],
  pr: PullRequestRef,
  checkedKeys: ReadonlySet<string>,
  slotKey?: string
): Array<{ index: number; evidence: SlotEvidence }> {
  const keys = deriveSlotKeys(outputs);
  const out: Array<{ index: number; evidence: SlotEvidence }> = [];
  outputs.forEach((slot, index) => {
    const key = keys[index];
    if (!slot || !key) return;
    if (slotKey !== undefined && key !== slotKey) return;
    if (slot.status === "done" || slot.retiredAt != null) return;
    if (slot.owner === "human") return;
    if (checkedKeys.has(key)) return;
    const points = slotPullRequest(slot);
    if (!points || !samePullRequest(points, pr)) return;
    const evidence = refEvidence(slot);
    if (evidence) out.push({ index, evidence });
  });
  return out;
}

/**
 * THE MERGE VERDICT — the pod closes the slot that IS a merged pull request.
 *
 * Called by the merge sweeper (`dev-loop/merge-sweeper.ts`) ONLY for the
 * session the PR body names (`Pod session:`) and only for a merge into the
 * default branch; this door re-checks the PR against the slot's own ref under
 * the row lock. Owner-floored like every slot door. Idempotent: a slot already
 * done is never re-stamped. It reads no grant and files no proposal: it is the
 * pod recording a verified fact, not a write the posting key makes.
 */
export async function satisfyPullRequestByMerge(params: {
  sessionId: string;
  userId: string;
  pr: PullRequestRef;
  slotKey?: string;
  now?: Date;
}): Promise<SatisfyClaimsByEvidenceResult> {
  const { sessionId, userId, pr, slotKey } = params;
  const now = params.now ?? new Date();
  return db
    .transaction(async (tx): Promise<SatisfyClaimsByEvidenceResult> => {
      const [locked] = await tx
        .select({
          expectedOutputs: focusSessions.expectedOutputs,
          criteria: focusSessions.criteria,
        })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
        )
        .for("update");
      if (!locked) return { satisfied: [] };
      const current: ExpectedOutput[] = Array.isArray(locked.expectedOutputs)
        ? (locked.expectedOutputs as ExpectedOutput[])
        : [];
      const checkedKeys = checkedOutputKeys(readCriteria(locked.criteria));
      const picks = selectMergedPullRequestSlots(
        current,
        pr,
        checkedKeys,
        slotKey
      );
      if (picks.length === 0) return { satisfied: [] };
      const next = stampEvidenced(current, picks, now);
      await tx
        .update(focusSessions)
        .set({ expectedOutputs: next, updatedAt: now })
        .where(eq(focusSessions.id, sessionId));
      await oweSlotTransitions(tx, {
        sessionId,
        before: current,
        after: next,
        actor: { kind: "system" },
        reason: "Its pull request merged.",
      });
      const currentKeys = deriveSlotKeys(current);
      return {
        satisfied: picks.map((p) => ({
          key: currentKeys[p.index]!,
          label: current[p.index]!.label,
          evidence: p.evidence,
        })),
        outputs: next,
      };
    })
    .then(async (r) => {
      // After commit — the closed slots' declared output → subject edges.
      if (r.satisfied.length > 0) {
        await linkSatisfiedOutputsToSubject({ sessionId, now });
      }
      return r;
    });
}

// ── THE FIFTH PATH: A CHILD RUN THAT DELIVERED (runner engine slice 4) ─────

/**
 * One parent slot a child is expected to deliver, and the child slot that
 * answers it. A step that `uses` a playbook names both by label (`uses.outputs`,
 * default the same label); a lane names both by key (`lane-rollup.ts`). A key,
 * when given, is tried first (`findSlotIndex`).
 */
export interface ChildSlotWanted {
  /** The parent's slot label (`stage.expectedOutputs[].label`). */
  parentLabel: string;
  /** The child's slot that answers it (`uses.outputs`, default the same label). */
  childLabel: string;
  /** The parent's slot key, when the pair was matched by key. */
  parentKey?: string;
  /** The child's slot key, when the pair was matched by key. */
  childKey?: string;
}

/**
 * WHICH parent slots a child run's delivered slots close. Pure. A parent slot
 * is closed only when ALL hold:
 *   - it is one the child is expected to deliver (`wanted`), found by key,
 *     else by label;
 *   - it is not already done, not retired, not the person's (`owner:
 *     'human'`), and no REQUIRED criterion checks it (`outputKey`: its
 *     evaluator does);
 *   - the child's slot of the mapped key or label is DONE (through one of the
 *     child's own doors) and not retired.
 * The evidence is the child slot's own pointer, else the child session. A
 * child in ANOTHER SPACE than the parent (`crossSpace`) is cited by its
 * session only: its slot's pointer may name what the parent's readers
 * cannot see (a link, an object of that space), so it is not copied up.
 */
export function selectSlotsDeliveredByChild(
  parent: readonly ExpectedOutput[],
  child: readonly ExpectedOutput[],
  wanted: readonly ChildSlotWanted[],
  checkedKeys: ReadonlySet<string>,
  childSessionId: string,
  opts: { crossSpace?: boolean } = {}
): Array<{ index: number; evidence: SlotEvidence; childSlot: ExpectedOutput }> {
  const keys = deriveSlotKeys(parent);
  const out: Array<{
    index: number;
    evidence: SlotEvidence;
    childSlot: ExpectedOutput;
  }> = [];
  for (const w of wanted) {
    const index = findSlotIndex(
      parent,
      { key: w.parentKey, label: w.parentLabel },
      (s) => !!s
    );
    const slot = parent[index];
    const key = keys[index];
    if (!slot || !key || out.some((o) => o.index === index)) continue;
    if (slot.status === "done" || slot.retiredAt != null) continue;
    if (slot.owner === "human") continue;
    if (checkedKeys.has(key)) continue;
    const childIndex = findSlotIndex(
      child,
      { key: w.childKey, label: w.childLabel },
      (s) => !!s && s.status === "done" && s.retiredAt == null
    );
    const childSlot = child[childIndex];
    if (!childSlot) continue;
    const childSession: SlotEvidence = {
      kind: "ref",
      id: `focus_session:${childSessionId}`,
    };
    out.push({
      index,
      evidence: opts.crossSpace
        ? childSession
        : (refEvidence(childSlot) ?? childSession),
      childSlot,
    });
  }
  return out;
}

/**
 * THE CHILD VERDICT — a child session delivered what its parent waits for.
 * Two callers, each only for a child that closed DELIVERED:
 *   - a step that IS a playbook got its outputs from the run that worked it
 *     (spec 7111934d §3.2): the child-close reactor (`playbooks/stage-child.ts`),
 *     for a child stamped `stageOf` this parent;
 *   - a lane rolls up into its parent (work model W7): the built-in rule
 *     `builtin:lane-delivers-to-parent` (`focus-sessions/lane-rollup.ts`), for
 *     any other `spawned_from` child.
 * The child's slots were made done by the child's own doors; this door carries
 * that verdict up, citing the child's pointer (copied onto the parent slot
 * when it has none), or only the child session for a child in another space
 * (`crossSpace`: refs only, nothing the parent's readers could not see).
 * Never closes the parent. Owner-floored on the parent and the child;
 * idempotent: a slot already done is never re-stamped.
 */
export async function satisfyStageSlotsFromChild(params: {
  sessionId: string;
  userId: string;
  childSessionId: string;
  wanted: readonly ChildSlotWanted[];
  /** The child sits in another space than the parent (see above). */
  crossSpace?: boolean;
  /** Why the slots moved, on their transitions. Default: a child run. */
  reason?: string;
  /**
   * The rule that met them (the lane's roll-up, R5b): recorded on each
   * slot's transition, so the rules that hear it count one link deeper.
   */
  cause?: TransitionCause | null;
  now?: Date;
}): Promise<SatisfyClaimsByEvidenceResult> {
  const { sessionId, userId, childSessionId, wanted } = params;
  const crossSpace = params.crossSpace === true;
  if (wanted.length === 0) return { satisfied: [] };
  const now = params.now ?? new Date();
  const [child] = await db
    .select({ expectedOutputs: focusSessions.expectedOutputs })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, childSessionId),
        eq(focusSessions.userId, userId)
      )
    )
    .limit(1);
  const childSlots: ExpectedOutput[] = Array.isArray(child?.expectedOutputs)
    ? (child.expectedOutputs as ExpectedOutput[])
    : [];
  if (childSlots.length === 0) return { satisfied: [] };
  return db
    .transaction(async (tx): Promise<SatisfyClaimsByEvidenceResult> => {
      const [locked] = await tx
        .select({
          expectedOutputs: focusSessions.expectedOutputs,
          criteria: focusSessions.criteria,
        })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
        )
        .for("update");
      if (!locked) return { satisfied: [] };
      const current: ExpectedOutput[] = Array.isArray(locked.expectedOutputs)
        ? (locked.expectedOutputs as ExpectedOutput[])
        : [];
      const picks = selectSlotsDeliveredByChild(
        current,
        childSlots,
        wanted,
        checkedOutputKeys(readCriteria(locked.criteria)),
        childSessionId,
        { crossSpace }
      );
      if (picks.length === 0) return { satisfied: [] };
      const byIndex = new Map(picks.map((p) => [p.index, p]));
      const next = current.map((o, i) => {
        const pick = byIndex.get(i);
        if (!pick) return o;
        return {
          ...o,
          status: "done" as const,
          satisfiedByEvidence: { ...pick.evidence, at: now.toISOString() },
          ...(!crossSpace && !o.ref && pick.childSlot.ref
            ? { ref: pick.childSlot.ref }
            : {}),
        };
      });
      await tx
        .update(focusSessions)
        .set({ expectedOutputs: next, updatedAt: now })
        .where(eq(focusSessions.id, sessionId));
      await oweSlotTransitions(tx, {
        sessionId,
        before: current,
        after: next,
        actor: { kind: "system" },
        reason: params.reason ?? "A child run delivered it.",
        cause: params.cause ?? null,
      });
      const currentKeys = deriveSlotKeys(current);
      return {
        satisfied: picks.map((p) => ({
          key: currentKeys[p.index]!,
          label: current[p.index]!.label,
          evidence: p.evidence,
        })),
        outputs: next,
      };
    })
    .then(async (r) => {
      if (r.satisfied.length > 0) {
        await linkSatisfiedOutputsToSubject({ sessionId, now });
      }
      return r;
    });
}

// ── THE SIXTH PATH: AN APPROVAL OF WHAT THE OUTCOME POINTS AT ──

/** The in-pod object an outcome points at (`ExpectedOutput.ref`, `{kind,id}`). */
export interface OutcomeRefTarget {
  kind: OutputRefKind;
  id: string;
}

/**
 * The object an approved proposal delivers, as an outcome `ref` names it: its
 * target, when the target is a kind a `ref` can name (`OUTPUT_REF_KINDS`:
 * a document, an entity, a playbook…). Null otherwise. Pure.
 */
export function outcomeRefOfProposal(p: {
  targetType: string | null | undefined;
  targetId: string | null | undefined;
}): OutcomeRefTarget | null {
  const kind = (OUTPUT_REF_KINDS as readonly string[]).includes(
    p.targetType ?? ""
  )
    ? (p.targetType as OutputRefKind)
    : null;
  return kind && p.targetId ? { kind, id: p.targetId } : null;
}

function slotRefIs(slot: ExpectedOutput, ref: OutcomeRefTarget): boolean {
  const own = slot.ref;
  return Boolean(
    own &&
    "kind" in own &&
    own.kind === ref.kind &&
    typeof own.id === "string" &&
    own.id.toLowerCase() === ref.id.toLowerCase()
  );
}

/**
 * WHICH outcomes an approval of `ref` meets. Pure. A slot is met only when
 * ALL hold:
 *   - its key is `slotKey`, when given;
 *   - its OWN `ref` is that object (`{kind, id}`, same kind, same id);
 *   - it is not already done and not retired;
 *   - it is NOT the person's (`owner: 'human'`): a person checks their own;
 *   - no REQUIRED criterion checks it (`outputKey`: its evaluator does).
 * No claim is needed: the approval is the person's acceptance of the object,
 * and the slot named that object as what it waits for.
 */
export function selectSlotsMetByRef(
  outputs: readonly ExpectedOutput[],
  ref: OutcomeRefTarget,
  checkedKeys: ReadonlySet<string>,
  slotKey?: string
): Array<{ index: number; key: string }> {
  const keys = deriveSlotKeys(outputs);
  const out: Array<{ index: number; key: string }> = [];
  outputs.forEach((slot, index) => {
    const key = keys[index];
    if (!slot || !key) return;
    if (slotKey !== undefined && key !== slotKey) return;
    if (slot.status === "done" || slot.retiredAt != null) return;
    if (slot.owner === "human") return;
    if (checkedKeys.has(key)) return;
    if (slotRefIs(slot, ref)) out.push({ index, key });
  });
  return out;
}

/**
 * A session whose outcomes an approval elsewhere may still meet: not ended
 * as cancelled or failed, and open, or closed within {@link RECENTLY_CLOSED_MS}
 * (an approval days after the close says nothing about that session). Pure.
 */
export function sessionMayBeMetByRef(
  s: { status: string; closedAt: Date | string | null },
  now: Date = new Date()
): boolean {
  if (s.status === "cancelled" || s.status === "failed") return false;
  if (s.status !== "closed") return true;
  const closedAgeMs = s.closedAt
    ? now.getTime() - new Date(s.closedAt).getTime()
    : 0;
  return closedAgeMs <= RECENTLY_CLOSED_MS;
}

/**
 * THE APPROVAL MET ANYWHERE — an outcome is met wherever it was filed (pod
 * default 3). An approved proposal used to meet only a slot of
 * the session it was FILED under, by claim (`satisfyExpectedOutputs`); four
 * approved recipe proposals filed under an ambient session left the work
 * session's outcomes — whose `ref` named those very playbooks — Pending for
 * 7 days (incident 4a741e36). Called by the `reactions` reactor
 * (`builtin:outcome-met-where-filed`) for every session of the proposal's
 * owner that declares an outcome pointing at what it approved.
 *
 * Owner-floored (`userId`). Open sessions, or closed within the approval
 * window ({@link RECENTLY_CLOSED_MS}), as the approval path. Stamps `done`
 * with the approval's lineage (`satisfiedByProposalId`, `stampSatisfied`) and
 * owes each slot's transition with the reaction's `cause`. Idempotent: a slot
 * already done is never re-stamped.
 */
export async function satisfyOutputsByRef(params: {
  sessionId: string;
  userId: string;
  ref: OutcomeRefTarget;
  proposalId: string;
  slotKey?: string;
  cause?: TransitionCause | null;
  now?: Date;
}): Promise<SatisfyClaimsByEvidenceResult> {
  const { sessionId, userId, ref, proposalId, slotKey } = params;
  const now = params.now ?? new Date();
  return db
    .transaction(async (tx): Promise<SatisfyClaimsByEvidenceResult> => {
      const [locked] = await tx
        .select({
          expectedOutputs: focusSessions.expectedOutputs,
          criteria: focusSessions.criteria,
          status: focusSessions.status,
          closedAt: focusSessions.closedAt,
        })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
        )
        .for("update");
      if (!locked || !sessionMayBeMetByRef(locked, now)) {
        return { satisfied: [] };
      }
      const current: ExpectedOutput[] = Array.isArray(locked.expectedOutputs)
        ? (locked.expectedOutputs as ExpectedOutput[])
        : [];
      const picks = selectSlotsMetByRef(
        current,
        ref,
        checkedOutputKeys(readCriteria(locked.criteria)),
        slotKey
      );
      if (picks.length === 0) return { satisfied: [] };
      let next = current;
      for (const p of picks) next = stampSatisfied(next, p.index, proposalId);
      await tx
        .update(focusSessions)
        .set({ expectedOutputs: next, updatedAt: now })
        .where(eq(focusSessions.id, sessionId));
      // The met slots' derived status moved: owed here, in the same
      // transaction, with the move that caused it.
      await oweSlotTransitions(tx, {
        sessionId,
        before: current,
        after: next,
        actor: { kind: "system" },
        reason: "What it points at was approved.",
        proposalId,
        cause: params.cause ?? null,
      });
      return {
        satisfied: picks.map((p) => ({
          key: p.key,
          label: current[p.index]!.label,
          evidence: { kind: "ref" as const, id: `${ref.kind}:${ref.id}` },
        })),
        outputs: next,
      };
    })
    .then(async (r) => {
      if (r.satisfied.length > 0) {
        await linkSatisfiedOutputsToSubject({ sessionId, now });
      }
      return r;
    });
}

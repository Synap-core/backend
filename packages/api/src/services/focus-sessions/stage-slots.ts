/**
 * Stage-level outputs → session slots, on stage ENTRY.
 *
 * A playbook stage may declare its own `expectedOutputs` (Content OS "Produce
 * Content" › Draft owes a `content-composition`, `made_for` its subject). A
 * track stage session receives them (`tracks-service.ts`), but a normal run of
 * the playbook only ever received the PLAYBOOK-level slots: the stage's slots
 * were never owed, so nothing produced them and their `relationToSubject` edge
 * (`subject-edge.ts`, written when a slot is satisfied) was never written.
 *
 * Entering a stage now MERGES that stage's declared outputs into the session's
 * slots — the same merge a followed playbook's slots take (`follow-playbook.ts`):
 * declarations sanitized through the ONE floor, added only when the session
 * does not already carry the slot (same key, or same label), every stored
 * slot echoed verbatim so its receipts survive. A slot is never removed on
 * leaving a stage: what a stage owed stays owed.
 *
 * Three entry points, one rule ({@link stageSlotsToAdd}): the run's birth seeds
 * its first stage (`playbook-lifecycle.ts`), every advance goes through
 * `advanceSessionStage`, which calls {@link mergeEnteredStageSlots}, and a
 * live session that FOLLOWS a playbook into a stage owes every stage up to it
 * ({@link stageSlotsThrough}, `follow-playbook.ts`), as if it had advanced there.
 */

import { db, focusSessions, eq } from "@synap/database";
import { dispatchOwed } from "@synap/events";
import type { ExpectedOutput } from "@synap/playbooks";
import { normalizeExpectedLabel } from "./expected-label.js";
import { dispatchNeedsYou, oweSessionNeedsYou } from "./needs-you-raised.js";
import { postRoomAskCards } from "./room-ask-card.js";
import {
  askerOnSlot,
  oweSlotsAsked,
  stampPlaybookAsks,
} from "./slot-asked-event.js";
import { deriveSlotKeys } from "./slot-keys.js";
import { declaredStageOutputs } from "./stage-outputs-approved.js";
import {
  mergeExpectedOutputs,
  sanitizeDeclaredOutputs,
} from "./update-session.js";

/**
 * The entered stage's slots the session does not carry yet — sanitized, ready
 * to append. Matched by declared `key` against the stored slots' keys, and by
 * label (trim + casefold), so entering a stage twice owes nothing twice.
 */
export function stageSlotsToAdd(
  stages: unknown,
  stageKey: string | null,
  current: readonly ExpectedOutput[]
): ExpectedOutput[] {
  const declared = declaredStageOutputs(stages, stageKey);
  if (declared.length === 0) return [];
  const keys = new Set(deriveSlotKeys(current).filter((k): k is string => !!k));
  const labels = new Set(
    current.map((o) => normalizeExpectedLabel(o?.label)).filter(Boolean)
  );
  const fresh: ExpectedOutput[] = [];
  for (const o of declared) {
    const label = normalizeExpectedLabel(o?.label);
    if (!label || labels.has(label)) continue;
    const key = (o as { key?: unknown }).key;
    if (typeof key === "string" && keys.has(key)) continue;
    labels.add(label);
    fresh.push(o);
  }
  return sanitizeDeclaredOutputs(fresh);
}

/**
 * What a session that walked from the first stage to `stageKey` would owe and
 * `current` does not carry yet: {@link stageSlotsToAdd} for each stage in
 * order, up to and including `stageKey` (a slot is never removed on leaving a
 * stage). [] when `stageKey` is null or not a stage of `stages`.
 */
export function stageSlotsThrough(
  stages: unknown,
  stageKey: string | null,
  current: readonly ExpectedOutput[]
): ExpectedOutput[] {
  if (!stageKey || !Array.isArray(stages)) return [];
  const keys = stages
    .map((s) => (s as { key?: unknown } | null)?.key)
    .filter((k): k is string => typeof k === "string");
  if (!keys.includes(stageKey)) return [];
  const added: ExpectedOutput[] = [];
  for (const key of keys) {
    added.push(...stageSlotsToAdd(stages, key, [...current, ...added]));
    if (key === stageKey) break;
  }
  return added;
}

/**
 * Merge the entered stage's declared outputs into the session's slots, under
 * the session row lock. `stages` is the run's own stage list (its definition
 * snapshot, as `loadSessionProcess` reads it). Returns the labels it added.
 * A stage may owe the PERSON a slot (`owner: 'human'`): when an agent drove the
 * advance the hand-off is owed with the write (`needs-you-raised.ts`)
 * — needs-you-every-handoff-door.
 */
export async function mergeEnteredStageSlots(input: {
  sessionId: string;
  stageKey: string;
  stages: unknown;
  /** An agent drove the advance — see `SessionNeedsYouInput.byAgent`. */
  byAgent: boolean;
}): Promise<{ added: string[] }> {
  if (declaredStageOutputs(input.stages, input.stageKey).length === 0) {
    return { added: [] };
  }
  const merged = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({
        userId: focusSessions.userId,
        expectedOutputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(eq(focusSessions.id, input.sessionId))
      .for("update");
    if (!locked) return null;
    const current: ExpectedOutput[] = Array.isArray(locked.expectedOutputs)
      ? (locked.expectedOutputs as ExpectedOutput[])
      : [];
    const added = stageSlotsToAdd(input.stages, input.stageKey, current);
    if (added.length === 0) return null;
    const next = stampPlaybookAsks(
      mergeExpectedOutputs(current, [...current, ...added]),
      added
    );
    await tx
      .update(focusSessions)
      .set({ expectedOutputs: next, updatedAt: new Date() })
      .where(eq(focusSessions.id, input.sessionId));
    const needsYou = await oweSessionNeedsYou(tx, {
      sessionId: input.sessionId,
      byAgent: input.byAgent,
      reason: { kind: "slots", before: current, after: next },
    });
    const asked = await oweSlotsAsked(tx, {
      userId: locked.userId,
      sessionId: input.sessionId,
      before: current,
      after: next,
      askerOf: askerOnSlot,
    });
    return {
      userId: locked.userId,
      asked,
      before: current,
      after: next,
      added: added.map((o) => o.label),
      needsYou,
    };
  });
  if (!merged) return { added: [] };
  // A question the stage declares is in the room, after commit.
  await postRoomAskCards({
    sessionId: input.sessionId,
    before: merged.before,
    after: merged.after,
    declaredByPlaybook: true,
  });
  // GRADES DECLARED UP FRONT (W5): the stage's outputs are in, so its grade
  // slots are kept in step with them (never throws).
  const { fileDeclaredGradeSlots } = await import("./evaluations/record.js");
  const grades = await fileDeclaredGradeSlots(input.sessionId, {
    handOff: { byAgent: input.byAgent },
    asked: { userId: merged.userId, agentUserId: null },
  });
  await dispatchOwed(merged.asked);
  await dispatchOwed(grades.askedOwed);
  await dispatchNeedsYou(merged.needsYou);
  await dispatchNeedsYou(grades.needsYou);
  return { added: merged.added };
}
